//! `seamdeck verify` reports the guard's verdict in its exit code, and the command the gate
//! prints under `rerun` is one the CLI accepts.

use std::fs;
use std::path::Path;
use std::process::Command;

use serde_json::{Value, json};

fn run(dir: &Path, program: &str, args: &[&str]) -> (i32, String) {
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
    )
}

fn git(dir: &Path, args: &[&str]) -> String {
    let mut all = vec!["-c", "user.name=t", "-c", "user.email=t@example.com"];
    all.extend(["-c", "commit.gpgsign=false"]);
    all.extend(args);
    let (code, out) = run(dir, "git", &all);
    assert_eq!(code, 0, "git {args:?}");
    out
}

#[test]
fn verify_exits_with_the_verdict_and_the_rerun_command_runs() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let bin = env!("CARGO_BIN_EXE_seamdeck");
    git(root, &["init", "-q", "-b", "main"]);
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/a.rs"), "a\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "-qm", "base"]);
    git(root, &["checkout", "-qb", "feat"]);
    fs::write(root.join("src/a.rs"), "b\n").unwrap();
    git(root, &["commit", "-qam", "work"]);
    let head = git(root, &["rev-parse", "HEAD"]);
    // Globs are free text: braces hold a comma, and a quote or `$(..)` must stay inert.
    let covers = json!(["src/**/*.{rs,ts}", "it's $(touch PWNED)/**"]);
    let topic = json!({"version": 1, "topic": "FX", "refs": ["app#1"], "brief": {"goal": "g"},
        "checks": [{"id": "CHK-FX-01", "text": "t", "layer": "be", "how": "unit test",
            "status": "pass", "evidence": ["https://ci.example.com/1"], "commit": head,
            "checked_at": "2026-12-28", "by": {"kind": "agent"}, "covers": covers}],
        "open_items": [], "decisions": []});
    fs::create_dir_all(root.join("docs/insights/FX")).unwrap();
    fs::write(
        root.join("docs/insights/FX/insight.json"),
        topic.to_string(),
    )
    .unwrap();

    let gate = || {
        let args = ["gate", "--topic", "FX", "--base", "main", "--json"];
        let (code, out) = run(root, bin, &args);
        (code, serde_json::from_str::<Value>(&out).unwrap())
    };
    let (code, v) = gate();
    assert_eq!(code, 1, "{v}");
    let printed = v["rerun"][0]["command"].as_str().unwrap().to_owned();
    assert!(printed.starts_with("seamdeck verify "), "{printed}");

    let filled = printed
        .replace("<URL>", "https://ci.example.com/1")
        .replace("<command>", "true");
    let dir = Path::new(bin).parent().unwrap().display().to_string();
    let path = format!("{dir}:{}", std::env::var("PATH").unwrap());
    let status = Command::new("sh")
        .current_dir(root)
        .env("PATH", path)
        .env("HOME", root)
        .env("SEAMDECK_LEGACY_INSIGHT", "1")
        .args(["-c", &filled])
        .output()
        .unwrap();
    assert!(
        status.status.success(),
        "{filled}: {}",
        String::from_utf8_lossy(&status.stderr)
    );
    let (code, v) = gate();
    assert_eq!(code, 0, "{v}");
    let guard = fs::read_to_string(root.join("docs/insights/FX/guard.json")).unwrap();
    let kept: Value = serde_json::from_str(&guard).unwrap();
    assert_eq!(kept[0]["covers"], covers);
    assert!(!root.join("PWNED").exists());

    let args = [
        "verify",
        "--topic",
        "FX",
        "--check",
        "CHK-FX-01",
        "exit 101",
    ];
    let (code, out) = run(root, bin, &args);
    let receipt: Value = serde_json::from_str(&out).unwrap();
    assert_eq!((code, receipt["exit"].as_i64()), (1, Some(101)), "{out}");
    assert_eq!(gate().0, 1, "the failing receipt contradicts the pass");
}
