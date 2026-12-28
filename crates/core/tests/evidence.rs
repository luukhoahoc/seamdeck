//! Evidence receipts: one narrow import, dedupe by source/run/commit/scope, and a gate that
//! reads receipts instead of running commands.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use seamdeck_core::context::Selector;
use seamdeck_core::gate::{self, Mode, Request};
use seamdeck_core::verify;
use serde_json::{Value, json};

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

fn commit(root: &Path, msg: &str) -> String {
    git(root, &["add", "-A"]);
    git(root, &["commit", "-qm", msg]);
    git(root, &["rev-parse", "HEAD"])
}

fn check(id: &str, commit: &str, covers: &[&str]) -> Value {
    json!({
        "id": id,
        "text": "{id} text",
        "layer": "be",
        "how": "unit test",
        "status": "pass",
        "evidence": ["https://ci.example.com/1"],
        "commit": commit,
        "checked_at": "2026-12-21T00:00:00+07:00",
        "by": {"kind": "agent"},
        "covers": covers,
    })
}

fn topic(checks: Vec<Value>) -> Value {
    json!({
        "version": 1,
        "topic": "FX",
        "refs": ["app#1"],
        "brief": {"goal": "g"},
        "checks": checks,
        "open_items": [],
        "decisions": [],
    })
}

fn write_topic(root: &Path, checks: Vec<Value>) {
    write(
        root,
        "docs/insights/T/insight.json",
        &serde_json::to_string_pretty(&topic(checks)).unwrap(),
    );
}

fn repo() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("app");
    fs::create_dir_all(&root).unwrap();
    git(&root, &["init", "-q", "-b", "main"]);
    write(&root, "src/a.rs", "a\n");
    write(
        &root,
        "Cargo.toml",
        "[package]\nname = \"t\"\nversion = \"0.1.0\"\n",
    );
    write(&root, "docs/README.md", "readme\n");
    commit(&root, "base");
    git(&root, &["checkout", "-qb", "feat"]);
    write(&root, "src/a.rs", "a2\n");
    commit(&root, "work");
    (tmp, root)
}

fn gate_req() -> Request {
    Request {
        selector: Selector {
            topic: Some("T".into()),
            ..Selector::default()
        },
        base: Some("main".into()),
        mode: Mode::Full,
        ignore: Vec::new(),
        description: None,
        files: None,
    }
}

fn receipt_line(
    check: &str,
    commit: &str,
    result: &str,
    covers: &[&str],
    evidence: &[&str],
    run_id: &str,
) -> String {
    let rec = json!({
        "schema": "seamdeck.evidence/1",
        "source": "ci",
        "run_id": run_id,
        "check": check,
        "commit": commit,
        "result": result,
        "covers": covers,
        "evidence": evidence,
        "run": "cargo test -p seamdeck-core",
        "at": "2026-12-21T00:00:00+07:00",
        "mode": "full",
    });
    serde_json::to_string(&rec).unwrap()
}

fn import_text(root: &Path, text: &str) -> Result<Value, String> {
    let name = format!(
        "seamdeck-evidence-{}.jsonl",
        root.file_name().and_then(|s| s.to_str()).unwrap_or("repo")
    );
    let p = root.parent().unwrap().join(name);
    fs::write(&p, text).unwrap();
    verify::import(root, "FX", p.as_path()).map_err(|e| e.to_string())
}

#[test]
fn import_dedupes_the_same_source_run_and_commit() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let line = receipt_line(
        "CHK-FX-01",
        "abcdef1234567890",
        "pass",
        &["src/**"],
        &["https://ci.example.com/1"],
        "run-1",
    );
    let first = import_text(root, &format!("{line}\n")).unwrap();
    assert_eq!(first["added"], 1);
    assert_eq!(first["duplicates"], json!([]));

    let second = import_text(root, &format!("{line}\n")).unwrap();
    assert_eq!(second["added"], 0);
    assert_eq!(second["duplicates"].as_array().unwrap().len(), 1);
    assert_eq!(verify::receipts(root, "FX").unwrap().len(), 1);
}

#[test]
fn import_aborts_without_writing_when_one_line_has_unknown_scope() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let good = receipt_line(
        "CHK-FX-01",
        "abcdef1234567890",
        "pass",
        &["src/**"],
        &["https://ci.example.com/1"],
        "run-1",
    );
    let bad = receipt_line(
        "CHK-FX-02",
        "abcdef1234567890",
        "pass",
        &[],
        &["https://ci.example.com/2"],
        "run-2",
    );
    let err = import_text(root, &format!("{good}\n{bad}\n")).unwrap_err();
    assert!(err.contains("unknown scope"), "{err}");
    assert!(!root.join("docs/insights/FX/guard.json").exists());
}

#[test]
fn verify_dedupes_the_same_source_run_and_commit() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    let base = verify::Request {
        topic: "FX".into(),
        run: "true".into(),
        covers: vec!["src/**".into()],
        mode: "full".into(),
        check: Some("CHK-FX-01".into()),
        source: "ci".into(),
        run_id: "run-1".into(),
        evidence: vec!["https://ci.example.com/1".into()],
    };
    let first = verify::record(&root, &base).unwrap();
    assert_eq!(first["duplicate"], false);
    let second = verify::record(&root, &base).unwrap();
    assert_eq!(second["duplicate"], true);
    assert_eq!(second["id"], first["id"]);
    assert_eq!(verify::receipts(&root, "FX").unwrap().len(), 1);
    let _ = head;
}

#[test]
fn stale_uses_covered_files_and_includes_dependency_when_covered() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    let mut req = verify::Request {
        topic: "FX".into(),
        run: "true".into(),
        covers: vec!["src/**".into()],
        mode: "full".into(),
        check: Some("CHK-FX-01".into()),
        source: "ci".into(),
        run_id: "run-src".into(),
        evidence: vec!["https://ci.example.com/1".into()],
    };
    req.covers = vec!["src/**".into()];
    let first = verify::record(&root, &req).unwrap();
    assert_eq!(first["exit"], 0);

    // Outside the recorded scope: no stale.
    write(&root, "docs/README.md", "changed\n");
    commit(&root, "docs");
    assert!(!verify::stale(&root, &verify::receipts(&root, "FX").unwrap()[0]).unwrap());

    // A dependency explicitly in covers becomes stale.
    let req2 = verify::Request {
        topic: "FX".into(),
        run: "true".into(),
        covers: vec!["src/**".into(), "Cargo.toml".into()],
        mode: "full".into(),
        check: Some("CHK-FX-01".into()),
        source: "ci".into(),
        run_id: "run-all".into(),
        evidence: vec!["https://ci.example.com/2".into()],
    };
    let second = verify::record(&root, &req2).unwrap();
    assert_eq!(second["exit"], 0);
    write(
        &root,
        "Cargo.toml",
        "[package]\nname = \"t\"\nversion = \"0.2.0\"\n",
    );
    commit(&root, "dep");
    let receipts = verify::receipts(&root, "FX").unwrap();
    assert_eq!(receipts.len(), 2);
    assert!(verify::stale(&root, &receipts[1]).unwrap());
    assert!(!verify::stale(&root, &receipts[0]).unwrap());
    let _ = head;
}

#[test]
fn gate_passes_with_a_fresh_receipt_and_lists_no_rerun() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write_topic(&root, vec![check("CHK-FX-01", &head, &["src/**"])]);
    let line = receipt_line(
        "CHK-FX-01",
        &head,
        "pass",
        &["src/**"],
        &["https://ci.example.com/1"],
        "run-1",
    );
    assert_eq!(
        import_text(&root, &format!("{line}\n")).unwrap()["added"],
        1
    );
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["rerun"], json!([]));
    assert_eq!(v["evidence"]["receipts"], 1);
}

#[test]
fn gate_flags_a_pass_without_evidence_and_gives_the_rerun_command() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write_topic(&root, vec![check("CHK-FX-01", &head, &["src/**"])]);
    let line = receipt_line("CHK-FX-01", &head, "pass", &["src/**"], &[], "run-1");
    assert_eq!(
        import_text(&root, &format!("{line}\n")).unwrap()["added"],
        1
    );
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], false);
    let rules: Vec<&str> = v["violations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["rule"].as_str().unwrap())
        .collect();
    assert!(rules.contains(&"evidence.missing"), "{rules:?}");
    let rerun = v["rerun"].as_array().unwrap();
    assert_eq!(rerun.len(), 1);
    assert!(
        rerun[0]["command"]
            .as_str()
            .unwrap()
            .contains("--check CHK-FX-01")
    );
}

#[test]
fn gate_flags_a_failing_receipt_that_contradicts_a_pass() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write_topic(&root, vec![check("CHK-FX-01", &head, &["src/**"])]);
    let line = receipt_line(
        "CHK-FX-01",
        &head,
        "fail",
        &["src/**"],
        &["https://ci.example.com/1"],
        "run-1",
    );
    assert_eq!(
        import_text(&root, &format!("{line}\n")).unwrap()["added"],
        1
    );
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], false);
    let rules: Vec<&str> = v["violations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["rule"].as_str().unwrap())
        .collect();
    assert!(rules.contains(&"evidence.fail"), "{rules:?}");
}

#[test]
fn gate_does_not_treat_a_new_commit_as_a_pass() {
    let (_t, root) = repo();
    let old = git(&root, &["rev-parse", "HEAD"]);
    write_topic(&root, vec![check("CHK-FX-01", &old, &["src/**"])]);
    write(&root, "src/a.rs", "a3\n");
    commit(&root, "new work");
    let line = receipt_line(
        "CHK-FX-01",
        &old,
        "pass",
        &["src/**"],
        &["https://ci.example.com/1"],
        "run-old",
    );
    assert_eq!(
        import_text(&root, &format!("{line}\n")).unwrap()["added"],
        1
    );
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], false);
    let rules: Vec<&str> = v["violations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["rule"].as_str().unwrap())
        .collect();
    assert!(rules.contains(&"check.stale"), "{rules:?}");
}

#[test]
fn gate_flags_a_pass_with_unknown_scope() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    let mut c = check("CHK-FX-01", &head, &["src/**"]);
    c["covers"] = json!([]);
    write_topic(&root, vec![c]);
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], false);
    let rules: Vec<&str> = v["violations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["rule"].as_str().unwrap())
        .collect();
    assert!(rules.contains(&"evidence.missing_scope"), "{rules:?}");
}

#[test]
fn gate_treats_a_blocked_receipt_as_unproven_not_fail() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write_topic(&root, vec![check("CHK-FX-01", &head, &["src/**"])]);
    let line = receipt_line(
        "CHK-FX-01",
        &head,
        "blocked",
        &["src/**"],
        &["https://ci.example.com/1"],
        "run-1",
    );
    assert_eq!(
        import_text(&root, &format!("{line}\n")).unwrap()["added"],
        1
    );
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], false);
    let rules: Vec<&str> = v["violations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["rule"].as_str().unwrap())
        .collect();
    assert!(rules.contains(&"evidence.blocked"), "{rules:?}");
}

#[test]
fn gate_reads_receipts_and_never_runs_their_command() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write_topic(&root, vec![check("CHK-FX-01", &head, &["src/**"])]);
    let mut line = receipt_line(
        "CHK-FX-01",
        &head,
        "pass",
        &["src/**"],
        &["https://ci.example.com/1"],
        "run-1",
    );
    // Swap the command for one that would leave a marker if the gate ran it.
    let mut v: Value = serde_json::from_str(&line).unwrap();
    v["run"] = json!("touch RAN");
    line = serde_json::to_string(&v).unwrap();
    assert_eq!(
        import_text(&root, &format!("{line}\n")).unwrap()["added"],
        1
    );
    let before = verify::receipts(&root, "FX").unwrap().len();
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(verify::receipts(&root, "FX").unwrap().len(), before);
    assert!(!root.join("RAN").exists());
}

fn named(v: &Value, key: &str) -> Vec<(String, String)> {
    v[key]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r["rule"].as_str().unwrap().to_owned(),
                r["ids"][0].as_str().unwrap_or("").to_owned(),
            )
        })
        .collect()
}

fn guard(root: &Path, run: &str, run_id: &str, evidence: &[&str]) {
    verify::record(
        root,
        &verify::Request {
            topic: "FX".into(),
            run: run.into(),
            covers: vec!["src/**".into()],
            mode: "full".into(),
            check: Some("CHK-FX-01".into()),
            source: "cli".into(),
            run_id: run_id.into(),
            evidence: evidence.iter().map(|e| (*e).to_owned()).collect(),
        },
    )
    .unwrap();
}

fn pair(rule: &str, id: &str) -> (String, String) {
    (rule.to_owned(), id.to_owned())
}

#[test]
fn a_pass_covering_the_diff_needs_a_recorded_run() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    let mut qc = check("CHK-FX-02", &head, &["src/**"]);
    qc["layer"] = json!("qc");
    write_topic(
        &root,
        vec![
            check("CHK-FX-01", &head, &["src/**"]),
            qc,
            check("CHK-FX-03", &head, &["other/**"]),
        ],
    );
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], false, "{v}");
    assert_eq!(
        named(&v, "violations"),
        vec![pair("evidence.unproven", "CHK-FX-01")]
    );
    let lite = gate::gate(
        &root,
        &Request {
            mode: Mode::Lite,
            ..gate_req()
        },
    )
    .unwrap();
    assert_eq!(lite["ok"], true, "{lite}");
    assert!(named(&lite, "warnings").contains(&pair("evidence.unproven", "CHK-FX-01")));
}

#[test]
fn any_failing_exit_code_contradicts_the_pass() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write_topic(&root, vec![check("CHK-FX-01", &head, &["src/**"])]);
    // What `cargo test` exits with.
    guard(&root, "exit 101", "run-1", &["https://ci.example.com/1"]);
    for mode in [Mode::Full, Mode::Lite] {
        let v = gate::gate(&root, &Request { mode, ..gate_req() }).unwrap();
        assert_eq!(v["ok"], false, "{v}");
        assert!(named(&v, "violations").contains(&pair("evidence.fail", "CHK-FX-01")));
    }
}

#[test]
fn a_rerun_with_the_evidence_url_clears_evidence_missing() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write_topic(&root, vec![check("CHK-FX-01", &head, &["src/**"])]);
    guard(&root, "true", "run-1", &[]);
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(
        named(&v, "violations"),
        vec![pair("evidence.missing", "CHK-FX-01")]
    );
    guard(&root, "true", "run-2", &["https://ci.example.com/1"]);
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], true, "{v}");
}

#[test]
fn a_short_commit_id_matches_the_full_one_on_the_receipt() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write_topic(&root, vec![check("CHK-FX-01", &head[..7], &["src/**"])]);
    guard(&root, "true", "run-1", &["https://ci.example.com/1"]);
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], true, "{v}");
}

#[test]
fn the_topic_folder_name_reaches_the_receipts_the_gate_reads() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    // The folder is `T`, the topic id is `FX`.
    write_topic(&root, vec![check("CHK-FX-01", &head, &["src/**"])]);
    verify::record(
        &root,
        &verify::Request {
            topic: "T".into(),
            run: "true".into(),
            covers: vec!["src/**".into()],
            mode: "full".into(),
            check: Some("CHK-FX-01".into()),
            source: "cli".into(),
            run_id: "run-1".into(),
            evidence: vec!["https://ci.example.com/1".into()],
        },
    )
    .unwrap();
    let v = gate::gate(&root, &gate_req()).unwrap();
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["evidence"]["receipts"], 1);
    let listed = verify::list(&root, "T").unwrap();
    assert_eq!(listed, verify::list(&root, "FX").unwrap());
}

#[test]
fn verify_names_the_file_whose_topic_id_is_unusable() {
    let (_t, root) = repo();
    let file = root.join("docs/insights/T/insight.json");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, r#"{"topic": "../outside"}"#).unwrap();
    let err = verify::list(&root, "T").unwrap_err();
    let said = err.message();
    assert!(said.contains("docs/insights/T/insight.json"), "{said}");
}

#[test]
fn receipt_ids_stay_unique_across_import_and_verify() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    let line = |run: &str| receipt_line("CHK-FX-01", &head, "pass", &["src/**"], &[], run);
    import_text(&root, &[line("a"), line("b"), line("c")].join("\n")).unwrap();
    for run in ["true", "true && true"] {
        verify::record(
            &root,
            &verify::Request {
                topic: "FX".into(),
                run: run.into(),
                covers: vec!["src/**".into()],
                mode: "lite".into(),
                check: Some("CHK-FX-01".into()),
                source: "cli".into(),
                run_id: String::new(),
                evidence: Vec::new(),
            },
        )
        .unwrap();
    }
    let ids: Vec<String> = verify::receipts(&root, "FX")
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids, ["VRF-1", "VRF-2", "VRF-3", "VRF-4", "VRF-5"]);
}
