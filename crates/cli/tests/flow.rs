//! The project flow on a real repository, through the real binary: the gate names what is missing
//! at each step, and a commit after the review reopens it.

use std::fs;
use std::path::Path;
use std::process::Command;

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
    assert!(out.status.success(), "git {args:?}");
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

fn seamdeck(root: &Path, args: &[&str]) -> (i32, Value, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_seamdeck"))
        .env("SEAMDECK_LEGACY_INSIGHT", "1")
        .current_dir(root)
        .args(args)
        .output()
        .unwrap();
    (
        out.status.code().unwrap(),
        serde_json::from_slice(&out.stdout).unwrap_or(Value::Null),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

fn record(root: &Path, change: Value) {
    let (code, _, err) = seamdeck(
        root,
        &["flow", "--topic", "FX", "--record", &change.to_string()],
    );
    assert_eq!(code, 0, "{change}: {err}");
}

fn refused(root: &Path, change: Value, why: &str) {
    let before = fs::read(root.join(FX)).unwrap();
    let (code, _, err) = seamdeck(
        root,
        &["flow", "--topic", "FX", "--record", &change.to_string()],
    );
    assert_eq!(code, 2);
    assert!(err.contains(why), "{err}");
    assert_eq!(
        fs::read(root.join(FX)).unwrap(),
        before,
        "refused, so not written"
    );
}

fn step(root: &Path) -> String {
    let (code, v, err) = seamdeck(root, &["flow", "--topic", "FX"]);
    assert_eq!(code, 0, "{err}");
    v["step"].as_str().unwrap().to_owned()
}

/// Exit code and the flow rules the gate reports, each with a fix.
fn gate(root: &Path, mode: &str) -> (i32, Vec<String>) {
    let (code, v, _) = seamdeck(root, &["gate", "--topic", "FX", "--mode", mode, "--json"]);
    let rules = v["violations"].as_array().unwrap().iter().map(|r| {
        assert!(!r["fix"].as_str().unwrap().is_empty(), "no fix: {r}");
        r["rule"].as_str().unwrap().to_owned()
    });
    (code, rules.collect())
}

fn repo() -> (tempfile::TempDir, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("app");
    fs::create_dir_all(root.join("src")).unwrap();
    fs::create_dir_all(root.join(FX).parent().unwrap()).unwrap();
    git(&root, &["init", "-q", "-b", "main"]);
    fs::write(root.join("src/a.rs"), "fn a() {}\n").unwrap();
    let topic = json!({
        "version": 1, "topic": "FX", "refs": ["app#7"], "brief": {"goal": "g"},
        "checks": [{"id": "CHK-FX-01", "text": "a works", "layer": "be", "how": "unit test",
                    "status": "not_verified", "evidence": [], "covers": ["src/**"]}],
        "open_items": [], "decisions": []
    });
    fs::write(root.join(FX), topic.to_string()).unwrap();
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "base"]);
    git(&root, &["checkout", "-qb", "feat/7-x"]);
    (tmp, root)
}

/// The run behind the builder's `pass`, kept at HEAD.
fn receipt(root: &Path) {
    let url = "https://ci.example.com/1";
    let args = [
        "verify",
        "--topic",
        "FX",
        "--check",
        "CHK-FX-01",
        "--covers",
        "src/**",
    ];
    let (code, _, err) = seamdeck(root, &[&args[..], &["--evidence", url, "true"]].concat());
    assert_eq!(code, 0, "{err}");
}

fn verdict(root: &Path, session: &str, commit: &str) {
    let mut doc: Value = serde_json::from_str(&fs::read_to_string(root.join(FX)).unwrap()).unwrap();
    let c = &mut doc["checks"][0];
    c["status"] = json!("pass");
    c["evidence"] = json!(["https://ci.example.com/1"]);
    c["commit"] = json!(commit);
    c["checked_at"] = json!("2026-12-23");
    c["by"] = json!({"kind": "agent", "session": session});
    fs::write(root.join(FX), doc.to_string()).unwrap();
}

#[test]
fn a_topic_goes_through_the_whole_flow_and_a_commit_reopens_the_review() {
    let (_t, root) = repo();
    let (_, none, _) = seamdeck(&root, &["flow", "--topic", "FX"]);
    assert_eq!(none, Value::Null, "no flow until a level is recorded");
    refused(
        &root,
        json!({"action": "release", "release": "abc1234"}),
        "level first",
    );

    record(
        &root,
        json!({"action": "level", "level": "full", "reason": "stored data"}),
    );
    assert_eq!(step(&root), "approve_direction");
    let approve = |gate: &str| json!({"action": "approve", "gate": gate, "quote": "ok"});
    refused(&root, approve("final"), "not waiting for the final");
    refused(
        &root,
        json!({"action": "approve", "gate": "direction"}),
        "exact words",
    );
    let mut old = approve("direction");
    old["subject"] = json!("sha256:0");
    refused(&root, old, "changed after it was shown");
    record(&root, approve("direction"));

    record(
        &root,
        json!({"action": "plan", "summary": "s", "riskiest": ["CHK-FX-01"],
               "tasks": [{"id": "T1", "text": "t", "checks": ["CHK-FX-01"]}]}),
    );
    let (code, rules) = gate(&root, "lite");
    let missing = ["approval", "proof", "approval"].map(|r| format!("delivery.{r}"));
    assert_eq!((code, rules), (1, missing.to_vec()));
    record(&root, approve("plan"));

    fs::write(root.join("src/a.rs"), "fn a() { b() }\n").unwrap();
    git(&root, &["commit", "-qam", "work"]);
    verdict(&root, "builder", &git(&root, &["rev-parse", "HEAD"]));
    record(&root, approve("proof"));
    assert_eq!(
        step(&root),
        "verify",
        "a pass with no recorded run is not verified"
    );
    receipt(&root);
    assert_eq!(step(&root), "review");
    let missing = ["delivery.review", "delivery.approval"].map(str::to_owned);
    assert_eq!(gate(&root, "full"), (1, missing.to_vec()));
    assert_eq!(
        gate(&root, "lite"),
        (0, vec![]),
        "review is not asked before the hand-off"
    );

    let review = |session: &str| {
        json!({"action": "review", "verdict": "pass", "session": session,
               "commit": git(&root, &["rev-parse", "HEAD"]),
               "evidence": ["https://ci.example.com/review"]})
    };
    refused(&root, review("builder"), "not independent");
    record(&root, review("reviewer"));
    record(&root, approve("final"));
    assert_eq!(gate(&root, "full"), (0, vec![]));
    assert_eq!(step(&root), "release");

    // A commit that touches nothing covered keeps it; one that does reopens it.
    fs::write(root.join("README.md"), "# app\n").unwrap();
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "docs"]);
    assert_eq!(gate(&root, "full"), (0, vec![]));
    fs::write(root.join("src/a.rs"), "fn a() { c() }\n").unwrap();
    let dirty = gate(&root, "full").1;
    assert!(
        dirty.contains(&"delivery.review_stale".to_owned()),
        "{dirty:?}"
    );
    git(&root, &["commit", "-qam", "more work"]);
    verdict(&root, "builder", &git(&root, &["rev-parse", "HEAD"]));
    receipt(&root);
    let stale = ["delivery.review_stale", "delivery.approval"].map(str::to_owned);
    assert_eq!(gate(&root, "full"), (1, stale.to_vec()));

    // Putting the reviewed text back on disk does not hide the unreviewed commit in HEAD.
    fs::write(root.join("src/a.rs"), "fn a() { b() }\n").unwrap();
    let hidden = gate(&root, "full").1;
    assert!(
        stale.iter().all(|r| hidden.contains(r)),
        "HEAD is not what was reviewed: {hidden:?}"
    );
    // Committed as well, HEAD holds exactly the reviewed code again.
    git(&root, &["commit", "-qam", "back to the reviewed code"]);
    let back = gate(&root, "full").1;
    assert!(!stale.iter().any(|r| back.contains(r)), "{back:?}");
    // A squash of the same code keeps the review; a new covered file reopens it.
    git(&root, &["reset", "-q", "--soft", "main"]);
    git(&root, &["commit", "-qm", "squashed"]);
    let squashed = gate(&root, "full").1;
    assert!(!stale.iter().any(|r| squashed.contains(r)), "{squashed:?}");
    fs::write(root.join("src/new.rs"), "fn n() {}\n").unwrap();
    let added = gate(&root, "full").1;
    assert!(stale.iter().all(|r| added.contains(r)), "{added:?}");
}

/// AC-9: the page approves exactly what it showed, and nothing is written when that changed.
#[test]
fn the_button_approves_only_what_was_shown() {
    let (_t, root) = repo();
    let call = |params: Value| {
        let body = json!({"project": root, "topic": "FX", "gate": "direction"});
        let mut body = body.as_object().unwrap().clone();
        body.extend(params.as_object().unwrap().clone());
        seamdeck(
            &root,
            &["call", "insight.approve", &Value::Object(body).to_string()],
        )
    };
    record(
        &root,
        json!({"action": "level", "level": "standard", "reason": "stored data"}),
    );
    let (_, v, _) = seamdeck(&root, &["flow", "--topic", "FX"]);
    assert_eq!(v["step"], "approve_direction");
    let shown = v["subject"].as_str().unwrap().to_owned();

    let before = fs::read(root.join(FX)).unwrap();
    let (code, _, err) = call(json!({"subject": format!("sha256:{}", "0".repeat(64))}));
    assert!(
        code != 0 && err.contains("changed after it was shown"),
        "{err}"
    );
    let (code, _, err) = call(json!({"subject": shown, "gate": "final"}));
    assert!(
        code != 0 && err.contains("not waiting for the final"),
        "{err}"
    );
    assert!(call(json!({})).0 != 0, "a subject is required");
    assert_eq!(fs::read(root.join(FX)).unwrap(), before);

    let (code, v, err) = call(json!({"subject": shown}));
    assert_eq!(code, 0, "{err}");
    assert_eq!(v["flow"]["step"], "build", "{v}");
    let doc: Value = serde_json::from_slice(&fs::read(root.join(FX)).unwrap()).unwrap();
    let saved = &doc["delivery"]["approvals"][0];
    assert_eq!(
        (&saved["via"], &saved["subject"]),
        (&json!("panel"), &json!(shown))
    );
    assert!(saved["quote"].is_null());
}
