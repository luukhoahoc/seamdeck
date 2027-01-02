//! `seamdeck verify --junit/--ctrf`: exit codes, what is written, and what `gate` then says.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{Value, json};

const FILE: &str = "docs/insights/FX/insight.json";

fn run(dir: &Path, program: &str, args: &[&str]) -> (i32, String, String) {
    let out = Command::new(program)
        .current_dir(dir)
        .args(args)
        .env("HOME", dir)
        .env("SEAMDECK_LEGACY_INSIGHT", "1")
        .output()
        .unwrap();
    (
        out.status.code().unwrap(),
        String::from_utf8_lossy(&out.stdout).trim().to_owned(),
        String::from_utf8_lossy(&out.stderr).trim().to_owned(),
    )
}

fn seamdeck(dir: &Path, args: &[&str]) -> (i32, String, String) {
    run(dir, env!("CARGO_BIN_EXE_seamdeck"), args)
}

fn git(dir: &Path, args: &[&str]) -> String {
    let mut all = vec!["-c", "user.name=t", "-c", "user.email=t@example.com"];
    all.extend(["-c", "commit.gpgsign=false"]);
    all.extend(args);
    let (code, out, err) = run(dir, "git", &all);
    assert_eq!(code, 0, "git {args:?}: {err}");
    out
}

/// A repo on `feat` with one changed file that three checks cover.
fn repo() -> (tempfile::TempDir, PathBuf, String) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("app");
    fs::create_dir_all(root.join("src")).unwrap();
    git(&root, &["init", "-q", "-b", "main"]);
    fs::write(root.join("src/a.rs"), "a\n").unwrap();
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "base"]);
    git(&root, &["checkout", "-qb", "feat"]);
    fs::write(root.join("src/a.rs"), "b\n").unwrap();
    git(&root, &["commit", "-qam", "work"]);
    let head = git(&root, &["rev-parse", "HEAD"]);
    let checks: Vec<Value> = ["a", "b", "c"]
        .iter()
        .enumerate()
        .map(|(i, name)| {
            json!({"id": format!("CHK-FX-0{}", i + 1), "text": "t", "layer": "be", "how": "unit test",
                   "status": "not_verified", "evidence": [], "automated": format!("demo::{name}"),
                   "covers": ["src/**"]})
        })
        .collect();
    let topic = json!({"version": 1, "topic": "FX", "refs": ["app#1"], "brief": {"goal": "g"},
                       "checks": checks, "open_items": [], "decisions": []});
    fs::create_dir_all(root.join("docs/insights/FX")).unwrap();
    fs::write(root.join(FILE), topic.to_string()).unwrap();
    (tmp, root, head)
}

fn junit(root: &Path, outcomes: &[&str]) -> String {
    let mut xml = String::from("<testsuites>");
    for (name, outcome) in ["a", "b", "c"].iter().zip(outcomes) {
        let body = match *outcome {
            "fail" => "<failure message=\"no\"/>",
            "skip" => "<skipped/>",
            _ => "",
        };
        xml.push_str(&format!(
            "<testsuite name=\"demo::{name}\"><testcase classname=\"demo::{name}\" name=\"t\">{body}</testcase></testsuite>"
        ));
    }
    xml.push_str("</testsuites>");
    let path = root.parent().unwrap().join("report.xml");
    fs::write(&path, xml).unwrap();
    path.display().to_string()
}

fn verify(root: &Path, report: &str, commit: &str) -> (i32, String, String) {
    seamdeck(
        root,
        &[
            "verify",
            "--topic",
            "FX",
            "--junit",
            report,
            "--commit",
            commit,
            "--evidence",
            "https://ci.example.com/run/1",
        ],
    )
}

fn gate(root: &Path) -> Value {
    let (_, out, err) = seamdeck(root, &["gate", "--topic", "FX", "--mode", "full", "--json"]);
    serde_json::from_str(&out).unwrap_or_else(|_| panic!("{out}{err}"))
}

fn statuses(root: &Path) -> Vec<String> {
    let doc: Value = serde_json::from_str(&fs::read_to_string(root.join(FILE)).unwrap()).unwrap();
    doc["checks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["status"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn a_report_records_pass_and_fail_leaves_skip_and_exits_1() {
    let (_t, root, head) = repo();
    let report = junit(&root, &["pass", "fail", "skip"]);
    let (code, out, err) = verify(&root, &report, &head);
    assert_eq!(code, 1, "{out}{err}");
    assert_eq!(statuses(&root), ["pass", "fail", "not_verified"]);
    let gate = gate(&root);
    assert_eq!(gate["ok"], false, "{gate}");
    // The same report again changes nothing and adds no receipt.
    let receipts = fs::read_to_string(root.join("docs/insights/FX/guard.json")).unwrap();
    assert_eq!(verify(&root, &report, &head).0, 1);
    assert_eq!(
        fs::read_to_string(root.join("docs/insights/FX/guard.json")).unwrap(),
        receipts
    );
}

#[test]
fn a_bad_call_exits_2_and_writes_nothing() {
    let (_t, root, head) = repo();
    let good = junit(&root, &["pass", "pass", "pass"]);
    let before = fs::read(root.join(FILE)).unwrap();
    let file = |name: &str, text: &str| {
        let path = root.parent().unwrap().join(name);
        fs::write(&path, text).unwrap();
        path.display().to_string()
    };
    let broken = file("broken.xml", "<testsuites><testsuite>");
    let empty = file("empty.xml", "<testsuites/>");
    let dtd = file(
        "dtd.xml",
        "<?xml version=\"1.0\"?><!DOCTYPE t [<!ENTITY x \"y\">]><testsuites/>",
    );
    let other = file(
        "other.xml",
        "<testsuites><testsuite name=\"x\"><testcase name=\"t\"/></testsuite></testsuites>",
    );
    for (report, commit, why) in [
        (
            &good,
            "0000000000000000000000000000000000000000",
            "unknown commit",
        ),
        (&good, "HEAD", "not a commit id"),
        (&broken, head.as_str(), "broken"),
        (&empty, head.as_str(), "no test"),
        (&dtd, head.as_str(), "DTD"),
        (&other, head.as_str(), "no check got a result"),
    ] {
        let (code, out, err) = verify(&root, report, commit);
        assert_eq!(code, 2, "{why}: {out}{err}");
    }
    let base = ["verify", "--topic", "FX", "--junit", &good];
    for args in [
        vec!["--commit", head.as_str()],
        vec!["--evidence", "https://ci.example.com/1"],
        vec!["--commit", head.as_str(), "--evidence", "log.txt"],
        vec!["--commit", head.as_str(), "--evidence", "https://"],
        vec![
            "--commit",
            head.as_str(),
            "--evidence",
            "https://c.example.com/1",
            "true",
        ],
    ] {
        let all: Vec<&str> = base.iter().copied().chain(args.iter().copied()).collect();
        assert_eq!(seamdeck(&root, &all).0, 2, "{args:?}");
    }
    assert_eq!(fs::read(root.join(FILE)).unwrap(), before);
    assert!(!root.join("docs/insights/FX/guard.json").exists());
    // A receipt file that cannot take the receipts stops the verdicts too.
    fs::write(root.join("docs/insights/FX/guard.json"), "{broken").unwrap();
    assert_eq!(verify(&root, &good, &head).0, 2);
    assert_eq!(fs::read(root.join(FILE)).unwrap(), before);
}

#[test]
fn a_gate_accepts_the_report_pass_and_says_who_proves_each_one() {
    let (_t, root, head) = repo();
    let report = junit(&root, &["pass", "pass", "pass"]);
    let (code, out, err) = verify(&root, &report, &head);
    assert_eq!(code, 0, "{out}{err}");
    let verdict = gate(&root);
    assert_eq!(verdict["ok"], true, "{verdict}");
    assert_eq!(verdict["violations"], json!([]));
    assert_eq!(
        verdict["checks"]["proof"],
        json!({"ci": 3, "run": 0, "person": 0, "claimed": 0, "contradicted": 0})
    );
    let (_, plain, _) = seamdeck(&root, &["gate", "--topic", "FX"]);
    assert!(
        plain.contains("pass proven by: ci 3, run 0, person 0, claimed 0, contradicted 0"),
        "{plain}"
    );
}
