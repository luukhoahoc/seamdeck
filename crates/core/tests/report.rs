//! Test reports (JUnit, CTRF) become verdicts on the checks whose `automated` they name.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use seamdeck_core::insight;
use seamdeck_core::report::{self, Format, Request};
use seamdeck_core::verify;
use serde_json::{Value, json};

const FILE: &str = "docs/insights/FX/insight.json";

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

fn check(id: &str, automated: &str) -> Value {
    json!({"id": id, "text": "t", "layer": "be", "how": "unit test", "status": "not_verified",
           "evidence": [], "automated": automated})
}

fn topic(checks: Vec<Value>) -> Value {
    json!({"version": 1, "topic": "FX", "refs": ["app#1"], "brief": {"goal": "g"},
           "checks": checks, "open_items": [], "decisions": []})
}

fn repo() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("app");
    fs::create_dir_all(&root).unwrap();
    git(&root, &["init", "-q", "-b", "main"]);
    for f in ["ui/test/settings.test.tsx", "tests/test_a.py", "src/a.rs"] {
        write(&root, f, "x\n");
    }
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "base"]);
    (tmp, root)
}

fn save(root: &Path, doc: &Value) {
    write(root, FILE, &serde_json::to_string_pretty(doc).unwrap());
}

fn load(root: &Path) -> Value {
    serde_json::from_str(&fs::read_to_string(root.join(FILE)).unwrap()).unwrap()
}

fn fixture(name: &str) -> (Format, PathBuf) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/reports")
        .join(name);
    let format = if name.ends_with(".json") {
        Format::Ctrf
    } else {
        Format::Junit
    };
    (format, path)
}

fn request(commit: &str, reports: Vec<(Format, PathBuf)>, root: Option<PathBuf>) -> Request {
    Request {
        topic: "FX".into(),
        reports,
        commit: commit.into(),
        evidence: vec!["https://ci.example.com/run/1".into()],
        root,
    }
}

/// A JUnit report with one case per `(suite, outcome)`.
fn junit(root: &Path, cases: &[(&str, &str)]) -> (Format, PathBuf) {
    let mut xml = String::from("<testsuites>");
    for (suite, outcome) in cases {
        let body = match *outcome {
            "fail" => "<failure message=\"no\"/>",
            "skip" => "<skipped/>",
            _ => "",
        };
        xml.push_str(&format!(
            "<testsuite name=\"{suite}\"><testcase classname=\"{suite}\" name=\"t\">{body}</testcase></testsuite>"
        ));
    }
    xml.push_str("</testsuites>");
    let path = root.parent().unwrap().join("report.xml");
    fs::write(&path, xml).unwrap();
    (Format::Junit, path)
}

fn statuses(root: &Path) -> Vec<String> {
    load(root)["checks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["status"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn real_reports_reach_the_checks_that_name_them() {
    for (name, automated, root_dir, want) in [
        // vitest names files from the package it ran in.
        ("vitest.xml", "ui/test/settings.test.tsx", "ui", "pass"),
        // pytest's default report has only the dotted module of each test.
        ("pytest.xml", "tests/test_a.py", "", "fail"),
        ("nextest.xml", "demo::lockout", "", "fail"),
        ("nextest.xml", "demo", "", "pass"),
        ("ctrf.json", "tests/test_a.py", "", "fail"),
    ] {
        let (_t, root) = repo();
        let head = git(&root, &["rev-parse", "HEAD"]);
        save(&root, &topic(vec![check("CHK-FX-01", automated)]));
        let from = (!root_dir.is_empty()).then(|| root.join(root_dir));
        let out = report::apply(&root, &request(&head, vec![fixture(name)], from)).unwrap();
        assert_eq!(
            out["checks"][0]["result"], want,
            "{name} {automated}: {out}"
        );
        let c = &load(&root)["checks"][0];
        assert_eq!(c["status"], want, "{name}");
        assert_eq!(c["commit"], head.as_str());
        assert_eq!(c["by"], json!({"kind": "agent", "harness": "ci"}));
        assert_eq!(c["evidence"], json!(["https://ci.example.com/run/1"]));
    }
}

#[test]
fn a_cargo_integration_test_file_is_its_nextest_suite() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    write(
        &root,
        "crates/x/Cargo.toml",
        "[dependencies]\nname = \"not-this\"\n\n[package]\nname = \"demo\" # the crate\n",
    );
    write(&root, "crates/x/tests/lockout.rs", "");
    write(&root, "crates/x/tests/other.rs", "");
    // TOML allows either quote.
    write(&root, "crates/y/Cargo.toml", "[package]\nname = 'demo'\n");
    write(&root, "crates/y/tests/lockout.rs", "");
    save(
        &root,
        &topic(vec![
            check("CHK-FX-01", "crates/x/tests/lockout.rs"),
            check("CHK-FX-02", "crates/x/tests/other.rs"),
            check("CHK-FX-03", "crates/y/tests/lockout.rs"),
        ]),
    );
    let out = report::apply(&root, &request(&head, vec![fixture("nextest.xml")], None)).unwrap();
    assert_eq!(statuses(&root), ["fail", "not_verified", "fail"], "{out}");
    assert_eq!(out["unmatched"], json!(["CHK-FX-02"]));
}

#[test]
fn names_are_matched_whole_never_by_their_tail() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    save(
        &root,
        &topic(vec![
            check("CHK-FX-01", "ui/test/settings.test.tsx"),
            check("CHK-FX-02", "lockout"),
        ]),
    );
    let before = load(&root);
    // Run from `ui/` but read from the repo root: the report's paths mean nothing there.
    for name in ["vitest.xml", "nextest.xml"] {
        let err = report::apply(&root, &request(&head, vec![fixture(name)], None))
            .unwrap_err()
            .to_string();
        assert!(err.contains("no check got a result"), "{err}");
    }
    assert_eq!(load(&root), before);
    assert!(verify::receipts(&root, "FX").unwrap().is_empty());
}

#[test]
fn a_file_name_counts_only_where_the_file_is() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    // Two packages share a test file name, and `tests.py` sits next to the `tests/` folder.
    for f in ["a/test/index.test.ts", "b/test/index.test.ts", "tests.py"] {
        write(&root, f, "x\n");
    }
    save(
        &root,
        &topic(vec![
            check("CHK-FX-01", "test/index.test.ts"),
            check("CHK-FX-02", "tests.py"),
        ]),
    );
    let report = junit(
        &root,
        &[
            ("test/index.test.ts", "pass"),
            ("tests.unit.test_login", "pass"),
        ],
    );
    let err = report::apply(&root, &request(&head, vec![report], None))
        .unwrap_err()
        .to_string();
    assert!(err.contains("no check got a result"), "{err}");
    // The message still shows what the report calls its tests.
    assert!(err.contains("test/index.test.ts"), "{err}");
}

#[cfg(unix)]
#[test]
fn receipts_that_cannot_be_written_stop_the_verdicts() {
    use std::os::unix::fs::PermissionsExt;

    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    // A topic whose folder is not its id keeps receipts in a folder of their own.
    let file = "docs/insights/login/insight.json";
    write(
        &root,
        file,
        &topic(vec![check("CHK-FX-01", "demo")]).to_string(),
    );
    let before = fs::read(root.join(file)).unwrap();
    let receipts = root.join("docs/insights/FX");
    fs::create_dir_all(&receipts).unwrap();
    let mode = |m: u32| fs::set_permissions(&receipts, fs::Permissions::from_mode(m)).unwrap();
    mode(0o555);
    let report = junit(&root, &[("demo", "pass")]);
    let result = report::apply(&root, &request(&head, vec![report], None));
    mode(0o755);
    assert!(result.is_err(), "{result:?}");
    assert_eq!(fs::read(root.join(file)).unwrap(), before);
}

#[test]
fn a_report_pass_never_lifts_a_fail_and_nothing_beats_a_newer_verdict() {
    let (_t, root) = repo();
    let old = git(&root, &["rev-parse", "HEAD"]);
    write(&root, "src/a.rs", "y\n");
    git(&root, &["commit", "-qam", "work"]);
    let new = git(&root, &["rev-parse", "HEAD"]);
    let judged = |id: &str, status: &str, commit: &str, kind: &str| {
        let mut c = check(id, id);
        c["status"] = json!(status);
        c["evidence"] = json!(["https://ci.example.com/0"]);
        c["commit"] = json!(commit);
        c["checked_at"] = json!("2026-12-28");
        c["by"] = json!({ "kind": kind });
        c
    };
    save(
        &root,
        &topic(vec![
            judged("CHK-FX-01", "fail", &old, "human"),
            judged("CHK-FX-02", "fail", &new, "agent"),
            judged("CHK-FX-03", "fail", &old, "agent"),
            judged("CHK-FX-04", "pass", &new, "human"),
        ]),
    );
    let pass = junit(
        &root,
        &[
            ("CHK-FX-01", "pass"),
            ("CHK-FX-02", "pass"),
            ("CHK-FX-03", "pass"),
            ("CHK-FX-04", "pass"),
        ],
    );
    let out = report::apply(&root, &request(&new, vec![pass], None)).unwrap();
    // A person's fail and a fail at this commit stay; an agent's older fail is answered.
    assert_eq!(statuses(&root), ["fail", "fail", "pass", "pass"], "{out}");
    // A person's pass at this commit keeps its author and evidence; the receipt still counts.
    assert_eq!(load(&root)["checks"][3]["by"], json!({"kind": "human"}));
    assert_eq!(out["receipts_added"], 4);
    assert_eq!(out["checks"][0]["recorded"], false);
    assert_eq!(out["ok"], false);

    save(
        &root,
        &topic(vec![
            judged("CHK-FX-01", "pass", &new, "agent"),
            judged("CHK-FX-02", "fail", &new, "human"),
        ]),
    );
    let older = junit(&root, &[("CHK-FX-01", "fail"), ("CHK-FX-02", "pass")]);
    let out = report::apply(&root, &request(&old, vec![older], None)).unwrap();
    assert_eq!(statuses(&root), ["pass", "fail"], "{out}");
    assert_eq!(load(&root)["checks"][0]["commit"], new.as_str());
}

#[test]
fn a_person_fail_survives_a_failing_and_then_passing_report() {
    let (_t, root) = repo();
    let old = git(&root, &["rev-parse", "HEAD"]);
    let mut c = check("CHK-FX-01", "demo");
    c["status"] = json!("fail");
    c["evidence"] = json!(["https://ci.example.com/0"]);
    c["commit"] = json!(old);
    c["checked_at"] = json!("2026-12-28");
    c["by"] = json!({"kind": "human"});
    save(&root, &topic(vec![c]));
    let red = junit(&root, &[("demo", "fail")]);
    let out = report::apply(&root, &request(&old, vec![red], None)).unwrap();
    assert_eq!(out["ok"], false);
    assert_eq!(
        load(&root)["checks"][0]["by"],
        json!({"kind": "human"}),
        "{out}"
    );
    write(&root, "src/a.rs", "y\n");
    git(&root, &["commit", "-qam", "work"]);
    let new = git(&root, &["rev-parse", "HEAD"]);
    let green = junit(&root, &[("demo", "pass")]);
    let out = report::apply(&root, &request(&new, vec![green], None)).unwrap();
    assert_eq!(statuses(&root), ["fail"], "{out}");
}

#[test]
fn a_session_that_verified_a_check_stays_a_builder_after_ci_overwrites_it() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    let mut c = check("CHK-FX-01", "demo");
    c["status"] = json!("pass");
    c["evidence"] = json!(["https://ci.example.com/0"]);
    c["commit"] = json!(head);
    c["checked_at"] = json!("2026-12-28");
    c["by"] = json!({"kind": "agent", "session": "s-builder"});
    let mut doc = topic(vec![c]);
    doc["delivery"] = json!({"level": "standard", "reason": "two parts"});
    save(&root, &doc);
    let report = junit(&root, &[("demo", "pass")]);
    report::apply(&root, &request(&head, vec![report], None)).unwrap();
    let after = load(&root);
    assert_eq!(after["checks"][0]["by"]["harness"], "ci");
    assert_eq!(after["delivery"]["builders"], json!(["s-builder"]));
}

#[test]
fn a_new_receipt_changes_the_stamp_and_names_who_proves_each_pass() {
    let (_t, root) = repo();
    let head = git(&root, &["rev-parse", "HEAD"]);
    let passed = |id: &str, kind: &str| {
        let mut c = check(id, id);
        c["status"] = json!("pass");
        c["evidence"] = json!(["https://ci.example.com/0"]);
        c["commit"] = json!(head);
        c["checked_at"] = json!("2026-12-28");
        c["by"] = json!({ "kind": kind });
        c
    };
    save(
        &root,
        &topic(vec![
            passed("CHK-FX-01", "agent"),
            passed("CHK-FX-02", "agent"),
            passed("CHK-FX-03", "human"),
            passed("CHK-FX-04", "agent"),
        ]),
    );
    let proof = |root: &Path| insight::read(root).unwrap()["topics"][0]["proof"].clone();
    assert_eq!(
        proof(&root),
        json!({"CHK-FX-01": "claimed", "CHK-FX-02": "claimed",
               "CHK-FX-03": "person", "CHK-FX-04": "claimed"})
    );
    let record = |check: &str, run: &str| {
        verify::record(
            &root,
            &verify::Request {
                topic: "FX".into(),
                run: run.into(),
                covers: vec!["src/**".into()],
                mode: "lite".into(),
                check: Some(check.into()),
                source: "cli".into(),
                run_id: String::new(),
                evidence: Vec::new(),
            },
        )
        .unwrap();
    };
    // The first receipt creates the file (which also touches the folder); the second only
    // grows it, and the stamp still has to move.
    record("CHK-FX-02", "true");
    let stamp = insight::fingerprint(&root);
    record("CHK-FX-04", "false");
    assert_ne!(insight::fingerprint(&root), stamp);
    assert_eq!(
        proof(&root),
        json!({"CHK-FX-01": "claimed", "CHK-FX-02": "run",
               "CHK-FX-03": "person", "CHK-FX-04": "contradicted"})
    );
}
