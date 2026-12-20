//! `verify`: a guard receipt is current only while its covered files are unchanged.

use std::fs;
use std::path::Path;
use std::process::Command;

use seamdeck_core::verify;

#[test]
fn receipt_paths_stay_inside_the_topic() {
    let repo = tempfile::tempdir().unwrap();
    assert!(verify::list(repo.path(), "../outside").is_err());
    #[cfg(unix)]
    {
        let dir = repo.path().join("docs/insights/T");
        fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(repo.path().join("outside"), dir.join("guard.json")).unwrap();
        assert!(verify::list(repo.path(), "T").is_err());
    }
}

fn git(repo: &Path, args: &[&str]) {
    let status = Command::new("git")
        .current_dir(repo)
        .args(args)
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

#[test]
fn verify_records_a_receipt_and_flags_covered_files_as_stale() {
    let d = tempfile::tempdir().unwrap();
    git(d.path(), &["init", "-q", "-b", "main"]);
    git(d.path(), &["config", "user.email", "t@example.com"]);
    git(d.path(), &["config", "user.name", "t"]);
    fs::create_dir_all(d.path().join("src")).unwrap();
    fs::write(d.path().join("src/a.ts"), "a").unwrap();
    git(d.path(), &["add", "."]);
    git(d.path(), &["commit", "-qm", "one"]);

    let req = verify::Request {
        topic: "T".into(),
        run: "true".into(),
        covers: vec!["src/**".into()],
        mode: "lite".into(),
        check: None,
        source: "cli".into(),
        run_id: String::new(),
        evidence: Vec::new(),
    };
    let out = verify::record(d.path(), &req).unwrap();
    assert_eq!(out["exit"], 0);
    assert!(out["commit"].as_str().unwrap().len() >= 7);

    let current = verify::list(d.path(), "T").unwrap();
    let receipt = &current["receipts"][0]["receipt"];
    assert!(!verify::stale(d.path(), receipt).unwrap());

    fs::write(d.path().join("src/a.ts"), "b").unwrap();
    git(d.path(), &["commit", "-qam", "two"]);
    assert!(verify::stale(d.path(), receipt).unwrap());

    fs::write(d.path().join("docs/README.md"), "x").unwrap();
    git(d.path(), &["add", "."]);
    git(d.path(), &["commit", "-qm", "three"]);
    // The old receipt is still stale; a receipt taken after the covered change is not.
    assert!(verify::stale(d.path(), receipt).unwrap());
    let _fresh = verify::record(
        d.path(),
        &verify::Request {
            topic: "T".into(),
            run: "true".into(),
            covers: vec!["src/**".into()],
            mode: "lite".into(),
            check: None,
            source: "cli".into(),
            run_id: String::new(),
            evidence: Vec::new(),
        },
    )
    .unwrap();
    let fresh_receipt = &verify::list(d.path(), "T").unwrap()["receipts"][1]["receipt"];
    assert!(!verify::stale(d.path(), fresh_receipt).unwrap());
    fs::write(d.path().join("docs/README.md"), "y").unwrap();
    git(d.path(), &["add", "."]);
    git(d.path(), &["commit", "-qm", "four"]);
    assert!(!verify::stale(d.path(), fresh_receipt).unwrap());
}

#[test]
fn verify_keeps_a_failing_exit_code_in_the_receipt() {
    let d = tempfile::tempdir().unwrap();
    git(d.path(), &["init", "-q", "-b", "main"]);
    git(d.path(), &["config", "user.email", "t@example.com"]);
    git(d.path(), &["config", "user.name", "t"]);
    fs::write(d.path().join("a.txt"), "a").unwrap();
    git(d.path(), &["add", "."]);
    git(d.path(), &["commit", "-qm", "one"]);

    let out = verify::record(
        d.path(),
        &verify::Request {
            topic: "T".into(),
            run: "exit 3".into(),
            covers: vec!["*".into()],
            mode: "full".into(),
            check: None,
            source: "cli".into(),
            run_id: String::new(),
            evidence: Vec::new(),
        },
    )
    .unwrap();
    assert_eq!(out["exit"], 3);
}
