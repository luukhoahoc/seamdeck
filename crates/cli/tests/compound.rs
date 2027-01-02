//! The full local loop, without a tracker or network.
use std::path::Path;
use std::process::Command;
use std::{fs, str};

fn cli(root: &Path, args: &[&str]) -> String {
    let out = Command::new(env!("CARGO_BIN_EXE_seamdeck"))
        .current_dir(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}

#[test]
fn help_lists_compound_navigation_and_the_old_ledger_commands_are_gone() {
    let dir = tempfile::tempdir().unwrap();
    let help = cli(dir.path(), &["--help"]);
    let listed = |name: &str| {
        help.lines()
            .any(|line| line.split_ascii_whitespace().next() == Some(name))
    };
    for name in ["why", "path", "arch", "record", "refresh", "migrate"] {
        assert!(listed(name), "{name}");
    }
    for name in [
        "validate", "gate", "init", "export", "flow", "verify", "guards", "evidence",
    ] {
        assert!(!listed(name), "{name}");
        let gone = Command::new(env!("CARGO_BIN_EXE_seamdeck"))
            .current_dir(dir.path())
            .env("SEAMDECK_LEGACY_INSIGHT", "1")
            .arg(name)
            .output()
            .unwrap();
        assert_eq!(gone.status.code(), Some(2), "{name}");
    }
}

#[test]
fn source_navigation_candidate_and_refresh_on_drift() {
    let fixture = tempfile::tempdir().unwrap();
    // macOS keeps temp dirs behind a symlink.
    let root = &fixture.path().canonicalize().unwrap();
    assert!(
        Command::new("git")
            .current_dir(root)
            .args(["init", "-q"])
            .status()
            .unwrap()
            .success()
    );
    fs::write(root.join("view.ts"), "import './quote';\n").unwrap();
    fs::write(root.join("quote.ts"), "export function quote() {}\n").unwrap();
    assert!(cli(root, &["why", "view.ts"]).contains("quote.ts  imports, view.ts:1"));
    assert!(cli(root, &["path", "view.ts", "quote.ts"]).contains("imports, view.ts:1"));
    assert!(cli(root, &["arch"]).contains("1 modules"));
    let draft = serde_json::json!({"kind":"lesson","title":"Preserve approved quote totals",
        "why":"A reopened approved quote can already have reached a customer.",
        "applies":"Reopening an approved quote","not_applies":"A new empty draft",
        "evidence":"Fixture recreates the reopen path","reference":"#1","by":"Fixture",
        "anchors":[{"path":"quote.ts","symbol":"quote"}]});
    fs::write(root.join("draft.json"), draft.to_string()).unwrap();
    let result = cli(root, &["record", "draft.json"]);
    let id = result.split_whitespace().next().unwrap();
    assert!(result.contains("candidate"));
    assert!(cli(root, &["show", id]).contains("Candidate"));
    let reading = cli(root, &["why", "quote.ts"]);
    assert!(reading.contains(&format!("{id} [candidate, unverified]")));
    assert!(!reading.contains("Preserve approved quote totals"));
    assert!(!reading.contains("A reopened approved quote"));
    assert!(cli(root, &["why", "#1"]).contains(id));
    fs::write(root.join("quote.ts"), "export function renamed() {}\n").unwrap();
    assert!(cli(root, &["refresh"]).contains(&format!("{id} [Broken]")));
    assert!(!cli(root, &["why", "quote.ts"]).contains(id));
    let reply = cli(
        root,
        &[
            "call",
            "compound.shipPrompt",
            &serde_json::json!({"project":root,"ref":"#1"}).to_string(),
        ],
    );
    let reply: serde_json::Value = serde_json::from_str(&reply).unwrap();
    let prompt = reply["text"].as_str().unwrap();
    assert_eq!(prompt, cli(root, &["prompt", "--ref", "#1"]));
    assert!(prompt.contains("Record zero or one"));
    assert!(prompt.contains("seamdeck refresh"));
    for hint in ["`arch`", "`why`", "`path`"] {
        assert!(!prompt.contains(hint), "unexpected {hint}: {prompt}");
    }
}
