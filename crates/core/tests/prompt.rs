//! Prompts for a topic: one step at a time, in English, and no file path as evidence.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use seamdeck_core::prompt::{self, Ask, Place};
use serde_json::{Value, json};

fn git(dir: &Path, args: &[&str]) {
    let st = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
        .args(["-c", "commit.gpgsign=false"])
        .args(args)
        .status()
        .unwrap();
    assert!(st.success(), "git {args:?}");
}

fn topic() -> Value {
    json!({
        "version": 1, "topic": "FX", "refs": ["app#7"], "brief": {"goal": "g"},
        "checks": [{"id": "CHK-FX-01", "text": "a works", "layer": "be", "how": "unit test",
                    "status": "not_verified", "evidence": [], "covers": ["src/**"]}],
        "open_items": [], "decisions": []
    })
}

fn repo(doc: &Value) -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("app");
    let dir = root.join("docs/insights/feat-x");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("insight.json"), doc.to_string()).unwrap();
    git(&root, &["init", "-q", "-b", "main"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "base"]);
    (tmp, root)
}

fn ask(root: &Path, ask: Ask) -> String {
    prompt::for_topic(root, "FX", ask, &[], &Place::default(), None).unwrap()
}

#[test]
fn a_step_prompt_talks_about_that_step_only() {
    let mut doc = topic();
    doc["delivery"] = json!({"level": "full", "reason": "stored data"});
    let (_t, root) = repo(&doc);
    let text = ask(&root, Ask::Step);
    assert!(text.contains("step `approve_direction`"), "{text}");
    assert!(text.contains("subject \"sha256:"), "{text}");
    assert!(text.contains("Never approve for me"), "{text}");
    for later in ["action plan", "action review", "seamdeck_record_check"] {
        assert!(
            !text.contains(later),
            "{later} belongs to another step:\n{text}"
        );
    }

    doc["checks"] = json!([]);
    let (_t, root) = repo(&doc);
    let text = ask(&root, Ask::Step);
    assert!(
        text.contains("step `spec`") && text.contains("No code yet"),
        "{text}"
    );
    assert!(
        text.contains("Still missing:\n- the topic has no check"),
        "{text}"
    );
    assert!(!text.contains("action approve"), "{text}");
}

#[test]
fn after_building_the_agent_goes_on_through_a_fresh_subagent() {
    let mut doc = topic();
    doc["delivery"] = json!({"level": "standard", "reason": "stored data"});
    let (_t, root) = repo(&doc);
    let text = ask(&root, Ask::Step);
    assert!(text.contains("start a fresh subagent"), "{text}");
    assert!(text.contains("after 3 reviews"), "{text}");
    assert!(!text.contains("otherwise stop"), "{text}");
}

#[test]
fn a_topic_without_a_flow_keeps_the_ship_prompt() {
    let (_t, root) = repo(&topic());
    let text = ask(&root, Ask::Step);
    assert!(text.starts_with("Ship app#7"), "{text}");
    assert!(text.contains("mode full"), "{text}");
}

#[test]
fn small_asks_name_their_rows_and_never_accept_a_path_as_evidence() {
    let mut doc = topic();
    doc["open_items"] = json!([
        {"id": "OI-01", "kind": "question", "text": "how long?", "owner": "PO", "status": "open"}
    ]);
    let (_t, root) = repo(&doc);
    let verify = ask(&root, Ask::Verify);
    assert!(
        verify.contains("- CHK-FX-01 · a works · unit test"),
        "{verify}"
    );
    assert!(verify.contains("A file path is not evidence"), "{verify}");
    let items = ask(&root, Ask::OpenItems);
    assert!(
        items.contains("- OI-01 · question · PO · how long?"),
        "{items}"
    );
    let write = ask(&root, Ask::WriteChecks);
    assert!(write.contains("need my approval again"), "{write}");
    for text in [&verify, &items, &write] {
        assert!(!text.contains("links or paths"), "{text}");
        assert!(
            text.contains("Do not push, merge, or post anything"),
            "{text}"
        );
    }
    let one = prompt::for_topic(
        &root,
        "FX",
        Ask::Verify,
        &["CHK-NOPE".into()],
        &Place::default(),
        None,
    );
    assert!(
        one.is_err(),
        "nothing to verify is an error, not an empty prompt"
    );
}

#[test]
fn the_verify_prompt_names_the_place_but_asks_for_no_password() {
    let (_t, root) = repo(&topic());
    let place: Place = serde_json::from_value(json!({
        "env": {"name": "Staging", "url": "https://staging.example.com", "account": "qa@example.com"},
        "mr": {"key": "!3", "branch": "feat/x", "sha": "abcdef1", "url": "https://example.com/3"}
    }))
    .unwrap();
    let text = prompt::for_topic(&root, "FX", Ask::Verify, &[], &place, None).unwrap();
    assert!(
        text.contains("Staging · https://staging.example.com · log in as qa@example.com"),
        "{text}"
    );
    assert!(text.contains("Never print, ask for or write down a password"));
    assert!(text.contains("merge request !3 (branch feat/x, commit abcdef1)"));
}
