//! Gate (spec 06 §2.3, P2i), export (BR-Q08, P2k) and the ship prompt (P2j).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use seamdeck_core::context::Selector;
use seamdeck_core::export::{self, Format};
use seamdeck_core::gate::{self, Facts, Mode, Request};
use seamdeck_core::language::Language;
use seamdeck_core::prompt::{self, ShipInput};
use seamdeck_core::verify;
use serde_json::{Value, json};

const FX: &str = "docs/insights/feat-x/insight.json";

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
        .args(["-c", "commit.gpgsign=false"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

fn write(root: &Path, rel: &str, text: &str) {
    let p = root.join(rel);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}

/// The recorded run behind a `pass` at `commit`.
fn receipt(root: &Path, check: &str, commit: &str) {
    let line = json!({"schema": "seamdeck.evidence/1", "source": "ci", "run_id": check,
        "check": check, "commit": commit, "result": "pass", "covers": ["src/**"],
        "evidence": ["https://ci.example.com/1"]});
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("receipts.jsonl");
    fs::write(&file, format!("{line}\n")).unwrap();
    verify::import(root, "FX", &file).unwrap();
}

fn topic(main: &str) -> Value {
    let pass = |id: &str, covers: &str, commit: &str| {
        json!({"id": id, "text": format!("{id} text"), "layer": "be", "how": "unit test",
               "status": "pass", "evidence": ["https://ci.example.com/1"], "commit": commit,
               "checked_at": "2026-12-10T10:00:00+07:00", "by": {"kind": "agent"}, "covers": [covers]})
    };
    json!({
        "version": 1, "topic": "FX", "refs": ["app#7"], "brief": {"goal": "g"},
        "checks": [
            pass("CHK-FX-01", "src/a.rs", main),
            pass("CHK-FX-02", "src/b.rs", main),
            {"id": "CHK-FX-03", "text": "QC looks at c", "layer": "qc", "how": "UI",
             "status": "not_verified", "evidence": [], "covers": ["src/c.rs"]},
            {"id": "CHK-FX-04", "text": "needs the store", "layer": "fe", "how": "UI",
             "status": "not_verified", "evidence": []}
        ],
        "open_items": [
            {"id": "OI-01", "kind": "blocker", "text": "No shared store yet", "owner": "BE",
             "status": "open", "blocks": ["CHK-FX-04"]}
        ],
        "decisions": []
    })
}

/// The spec 06 §4 P2i fixture: on `feat/7-x`, 5 changed files (3 covered, 2 not), CHK-FX-01
/// stale, CHK-FX-02 fresh, a QC check never verified, one open blocker; plus ignored noise.
fn repo() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("app");
    fs::create_dir_all(&root).unwrap();
    git(&root, &["init", "-q", "-b", "main"]);
    for f in ["a", "b", "c"] {
        write(&root, &format!("src/{f}.rs"), "fn x() {}\n");
    }
    write(&root, FX, "{}");
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "base"]);
    let main = git(&root, &["rev-parse", "HEAD"]);
    write(
        &root,
        FX,
        &serde_json::to_string_pretty(&topic(&main)).unwrap(),
    );
    git(&root, &["commit", "-qam", "topic"]);

    git(&root, &["checkout", "-qb", "feat/7-x"]);
    for f in ["a", "b", "c"] {
        write(&root, &format!("src/{f}.rs"), "fn y() {}\n");
    }
    write(&root, "src/d.rs", "fn d() {}\n");
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "work"]);
    // CHK-FX-02 checked again after the change: fresh.
    let work = git(&root, &["rev-parse", "HEAD"]);
    let mut doc = topic(&main);
    doc["checks"][1]["commit"] = json!(work);
    write(&root, FX, &serde_json::to_string_pretty(&doc).unwrap());
    git(&root, &["commit", "-qam", "recheck b"]);
    receipt(&root, "CHK-FX-02", &work);
    // Uncommitted: one more uncovered file (untracked) and noise the gate leaves out.
    write(&root, "src/e.rs", "fn e() {}\n");
    write(&root, "README.md", "# app\n");
    write(&root, "Cargo.lock", "# lock\n");
    (tmp, root)
}

fn req(mode: Mode) -> Request {
    Request {
        selector: Selector::default(),
        base: None,
        mode,
        ignore: Vec::new(),
        description: None,
        files: None,
    }
}

fn rules(v: &Value, key: &str) -> Vec<String> {
    v[key]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            let ids: Vec<&str> = r["ids"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_str().unwrap())
                .collect();
            format!("{} {}", r["rule"].as_str().unwrap(), ids.join(","))
                .trim()
                .to_owned()
        })
        .collect()
}

fn status(root: &Path) -> String {
    git(root, &["status", "--porcelain"])
}

#[test]
fn full_gate_reports_uncovered_stale_and_blocker_but_never_the_qc_check() {
    let (_t, root) = repo();
    let before = (status(&root), fs::read_to_string(root.join(FX)).unwrap());
    let v = gate::gate(&root, &req(Mode::Full)).unwrap();
    assert_eq!(v["topic"], "FX");
    assert_eq!(v["match"], json!({"by": "branch", "value": "feat/7-x"}));
    assert_eq!(v["base"], "main");
    assert_eq!(
        v["changed"], 5,
        "a b c d e; README.md and Cargo.lock left out"
    );
    assert_eq!(v["ok"], false);
    assert_eq!(
        rules(&v, "violations"),
        [
            "open.blocker OI-01",
            "check.stale CHK-FX-01",
            "diff.uncovered"
        ]
    );
    let uncovered = v["violations"][2]["files"].clone();
    assert_eq!(uncovered, json!(["src/d.rs", "src/e.rs"]));
    assert_eq!(
        v["checks"]["touched"],
        json!(["CHK-FX-01", "CHK-FX-02", "CHK-FX-03"])
    );
    let all = [rules(&v, "violations"), rules(&v, "warnings")].concat();
    assert!(
        !all.iter().any(|r| r.contains("CHK-FX-03")),
        "the QC check is never asked for: {all:?}"
    );
    // Reads only.
    assert_eq!(
        (status(&root), fs::read_to_string(root.join(FX)).unwrap()),
        before
    );
}

#[test]
fn lite_gate_blocks_only_on_what_is_already_broken() {
    let (_t, root) = repo();
    let v = gate::gate(&root, &req(Mode::Lite)).unwrap();
    assert_eq!(rules(&v, "violations"), ["open.blocker OI-01"]);
    assert_eq!(
        rules(&v, "warnings"),
        ["check.stale CHK-FX-01", "diff.uncovered"]
    );
}

#[test]
fn gate_passes_once_the_work_is_covered_and_checked() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    let mut doc = topic(&head);
    doc["checks"][1]["commit"] = json!(head);
    doc["checks"][0]["covers"] = json!(["src/a.rs", "src/d.rs", "src/e.rs"]);
    doc["open_items"][0]["status"] = json!("resolved");
    doc["open_items"][0]["resolution"] = json!("Redis");
    write(&root, FX, &serde_json::to_string_pretty(&doc).unwrap());
    receipt(&root, "CHK-FX-01", &head);
    receipt(&root, "CHK-FX-02", &head);
    let v = gate::gate(&root, &req(Mode::Full)).unwrap();
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["violations"], json!([]));
}

#[test]
fn removing_a_check_id_or_breaking_the_file_is_a_violation() {
    let (_t, root) = repo();
    let mut doc: Value = serde_json::from_str(&fs::read_to_string(root.join(FX)).unwrap()).unwrap();
    doc["checks"].as_array_mut().unwrap().remove(1);
    write(&root, FX, &serde_json::to_string_pretty(&doc).unwrap());
    let v = gate::gate(&root, &req(Mode::Lite)).unwrap();
    assert!(
        rules(&v, "violations").contains(&"check.removed".to_owned()),
        "{v}"
    );

    write(
        &root,
        "docs/insights/other/insight.json",
        "{\"version\": 1}",
    );
    let v = gate::gate(&root, &req(Mode::Lite)).unwrap();
    assert!(
        rules(&v, "violations").contains(&"file.invalid".to_owned()),
        "{v}"
    );
}

#[test]
fn what_the_base_added_after_the_branch_point_is_not_a_removed_check() {
    let (_t, root) = repo();
    // The base moves on: a new topic, and one more check in this one.
    git(&root, &["checkout", "-q", "main"]);
    let later = "docs/insights/later/insight.json";
    write(
        &root,
        later,
        r#"{"checks":[{"id":"CHK-LATER-01","text":"t"}]}"#,
    );
    let mut on_base: Value =
        serde_json::from_str(&fs::read_to_string(root.join(FX)).unwrap()).unwrap();
    let mut extra = on_base["checks"][3].clone();
    extra["id"] = json!("CHK-FX-05");
    on_base["checks"].as_array_mut().unwrap().push(extra);
    write(&root, FX, &serde_json::to_string_pretty(&on_base).unwrap());
    git(&root, &["add", later, FX]);
    git(&root, &["commit", "-qm", "base moves on"]);
    git(&root, &["checkout", "-q", "feat/7-x"]);

    let v = gate::gate(&root, &req(Mode::Lite)).unwrap();
    assert_eq!(rules(&v, "violations"), ["open.blocker OI-01"], "{v}");

    // What the branch itself removes is still reported.
    let mut doc: Value = serde_json::from_str(&fs::read_to_string(root.join(FX)).unwrap()).unwrap();
    doc["checks"].as_array_mut().unwrap().remove(1);
    write(&root, FX, &serde_json::to_string_pretty(&doc).unwrap());
    let v = gate::gate(&root, &req(Mode::Lite)).unwrap();
    let gone: Vec<&str> = v["violations"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["rule"] == "check.removed")
        .map(|r| r["message"].as_str().unwrap())
        .collect();
    assert_eq!(gone.len(), 1, "{v}");
    assert!(
        gone[0].starts_with("CHK-FX-02 existed at the merge base with main"),
        "{}",
        gone[0]
    );
}

#[test]
fn files_from_the_mr_replace_the_local_diff() {
    let (_t, root) = repo();
    let mut r = req(Mode::Full);
    r.files = Some(vec!["src/b.rs".into(), "docs/x.md".into()]);
    let v = gate::gate(&root, &r).unwrap();
    assert_eq!(v["changed"], 1, "docs left out");
    assert_eq!(v["checks"]["touched"], json!(["CHK-FX-02"]));
    assert_eq!(rules(&v, "violations"), ["open.blocker OI-01"]);
}

#[test]
fn description_must_name_the_ref() {
    let (_t, root) = repo();
    let mut r = req(Mode::Lite);
    r.description = Some("Adds the lockout".into());
    let v = gate::gate(&root, &r).unwrap();
    assert!(rules(&v, "violations").contains(&"mr.ref".to_owned()));
    r.description = Some("Closes #7".into());
    let v = gate::gate(&root, &r).unwrap();
    assert!(!rules(&v, "violations").contains(&"mr.ref".to_owned()));
}

#[test]
fn no_topic_or_no_base_says_why() {
    let (_t, root) = repo();
    let mut r = req(Mode::Full);
    r.selector.topic = Some("NOPE".into());
    let v = gate::gate(&root, &r).unwrap();
    assert_eq!(v["topic"], Value::Null);
    assert_eq!(v["ok"], false);
    assert!(v["reason"].as_str().unwrap().contains("NOPE"));

    let mut r = req(Mode::Full);
    r.base = Some("no-such-branch".into());
    let e = gate::gate(&root, &r).unwrap_err().to_string();
    assert!(e.contains("no-such-branch"), "{e}");
    r.base = Some("--output=/tmp/x".into());
    assert!(gate::gate(&root, &r).is_err());
}

#[test]
fn coverage_unknown_blocks_full_only_when_something_changed() {
    let f = Facts {
        topic: "FX".into(),
        checks: vec![json!({"id": "CHK-FX-01", "status": "not_verified", "layer": "be"})],
        changed: vec!["src/a.rs".into()],
        ..Facts::default()
    };
    assert_eq!(
        rules(&gate::evaluate(&f, Mode::Full), "violations"),
        ["coverage.unknown"]
    );
    assert_eq!(
        rules(&gate::evaluate(&f, Mode::Lite), "warnings"),
        ["coverage.unknown"]
    );
    let none = Facts {
        changed: vec![],
        ..f
    };
    assert_eq!(gate::evaluate(&none, Mode::Full)["ok"], true);
}

#[test]
fn a_failing_qc_check_is_not_the_agents_violation() {
    let f = Facts {
        checks: vec![
            json!({"id": "CHK-FX-01", "status": "fail", "layer": "qc", "covers": ["src/**"]}),
            json!({"id": "CHK-FX-02", "status": "fail", "layer": "be", "covers": ["src/**"]}),
        ],
        changed: vec!["src/a.rs".into()],
        ..Facts::default()
    };
    assert_eq!(
        rules(&gate::evaluate(&f, Mode::Lite), "violations"),
        ["check.fail CHK-FX-02"]
    );
}

// ---- export (BR-Q08) ----

fn demo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/insight-demo")
}

fn rl() -> Selector {
    Selector {
        topic: Some("RL".into()),
        ..Selector::default()
    }
}

#[test]
fn export_mr_has_the_eight_columns_in_order_and_leaves_retired_checks_out() {
    let md = export::export(&demo(), &rl(), Format::Mr, None).unwrap();
    let lines: Vec<&str> = md.lines().collect();
    assert_eq!(lines[0], "**Checks · RL** (demo#12)");
    assert_eq!(
        lines[2],
        "| ID | Check | Layer | How | Dev | Dev evidence | QC | QC evidence |"
    );
    assert_eq!(lines[3], "|---|---|---|---|---|---|---|---|");
    assert_eq!(
        lines[4],
        "| CHK-RL-01 | The 5th failed login in 10 minutes locks the account for 15 minutes. | be | API | pass @3f2a9c1 | https://example.com/evidence/rl-01.png |  |  |"
    );
    let ids: Vec<&str> = lines[4..]
        .iter()
        .map(|l| l.split(" | ").next().unwrap().trim_start_matches("| "))
        .collect();
    assert_eq!(
        ids,
        [
            "CHK-RL-01",
            "CHK-RL-02",
            "CHK-RL-03",
            "CHK-RL-04",
            "CHK-RL-05",
            "CHK-RL-06"
        ],
        "CHK-RL-07 is retired"
    );
}

#[test]
fn export_csv_has_a_bom_crlf_and_quotes_what_needs_it() {
    let csv = export::export(&demo(), &rl(), Format::Csv, None).unwrap();
    assert!(csv.starts_with("\u{feff}ID,Check,Layer,How,Dev,Dev evidence,QC,QC evidence\r\n"));
    assert_eq!(csv.matches("\r\n").count(), 7, "header + 6 live checks");
    let doc = json!({"topic": "Q", "checks": [{"id": "CHK-Q-01", "text": "a, \"b\" | c\nd",
        "layer": "fe", "how": "UI", "status": "not_verified", "evidence": []}]});
    let csv = export::render(&doc, Format::Csv, None);
    assert!(
        csv.contains("CHK-Q-01,\"a, \"\"b\"\" | c\nd\",fe"),
        "{csv:?}"
    );
    let md = export::render(&doc, Format::Mr, None);
    assert!(md.contains("| CHK-Q-01 | a, \"b\" \\| c d | fe |"), "{md}");
}

#[test]
fn export_needs_exactly_one_topic() {
    let unknown = Selector {
        topic: Some("ZZ".into()),
        ..Selector::default()
    };
    let e = export::export(&demo(), &unknown, Format::Mr, None)
        .unwrap_err()
        .to_string();
    assert!(e.contains("ZZ"), "{e}");
}

#[test]
fn affected_places_block_until_carried_through_and_related_decisions_warn() {
    let f = Facts {
        decisions: vec![
            json!({"id": "D-01", "decision": "a", "affects": [{"place": "Order report", "status": "todo"}]}),
            json!({"id": "D-02", "decision": "b"}),
        ],
        affects_required: true,
        related: vec![json!({"topic": "NW", "id": "D-03", "decision": "c"})],
        ..Facts::default()
    };
    let full = gate::evaluate(&f, Mode::Full);
    assert_eq!(
        rules(&full, "violations"),
        ["affects.todo D-01", "affects.undeclared D-02"]
    );
    assert_eq!(
        rules(&full, "warnings"),
        ["related.decision", "coverage.unknown"]
    );
    assert_eq!(gate::evaluate(&f, Mode::Lite)["ok"], true);

    // A topic written before the writing language existed need not declare anything.
    let old = Facts {
        decisions: vec![json!({"id": "D-02", "decision": "b"})],
        ..Facts::default()
    };
    assert_eq!(gate::evaluate(&old, Mode::Full)["ok"], true);
}

#[test]
fn export_speaks_the_language_of_the_reader() {
    let md = export::export(&demo(), &rl(), Format::Mr, Some(Language::Vi)).unwrap();
    assert!(md.starts_with("**Mục kiểm · RL**"), "{md}");
    assert!(md.contains("| ID | Cần đúng | Tầng | Cách kiểm |"), "{md}");
}

// ---- ship prompt (P2j) ----

fn ship(reference: &str) -> ShipInput {
    ShipInput {
        language: None,
        reference: reference.into(),
        url: Some("https://git.example.com/app/-/issues/12".into()),
        title: Some("Login rate limit".into()),
        branch: Some("feat/12-login".into()),
        mode: Mode::Full,
    }
}

#[test]
fn ship_prompt_names_the_topic_the_tools_and_the_gate() {
    let (text, topic) = prompt::ship(&demo(), &ship("demo#12")).unwrap();
    assert_eq!(topic.as_deref(), Some("RL"));
    for want in [
        "Ship demo#12: Login rate limit\nhttps://git.example.com/app/-/issues/12",
        "branch `feat/12-login`",
        "`seamdeck_context` with topic \"RL\"",
        "seamdeck_record_open_item",
        "seamdeck_record_check",
        "`seamdeck gate --ref demo#12 --mode full`",
        "seamdeck export --topic RL --format mr",
        "Do not push, merge, or post anything",
    ] {
        assert!(text.contains(want), "missing {want:?} in:\n{text}");
    }
}

#[test]
fn ship_prompt_without_a_topic_asks_to_create_one() {
    let (text, topic) = prompt::ship(&demo(), &ship("demo#999")).unwrap();
    assert_eq!(topic, None);
    assert!(text.contains("no topic for demo#999"), "{text}");
    assert!(text.contains("insight-files"), "{text}");
    // The level comes first, and Quick ends without a topic.
    let (level, topic) = (text.find("pick a level"), text.find("insight.json"));
    assert!(level.is_some() && level < topic, "{text}");
    assert!(text.contains("Quick: small, clear and easy to undo. Do not create a topic."));
    // Found with a real agent: a docstring typo in login.py was sized Standard.
    assert!(text.contains("A typo, a comment or a wording fix is Quick wherever the file is."));
    assert!(
        !text.contains("seamdeck_record_check"),
        "no later step: {text}"
    );
    assert!(prompt::ship(&demo(), &ship("  ")).is_err());
}
