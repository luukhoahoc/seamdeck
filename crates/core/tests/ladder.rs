//! `ladder`: a commit is in a branch and in every release tag that contains it.

use std::fs;
use std::path::Path;
use std::process::Command;

use serde_json::json;

use seamdeck_core::ladder;

fn git(repo: &Path, args: &[&str]) {
    let status = Command::new("git")
        .current_dir(repo)
        .args(args)
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

#[test]
fn ladder_lists_tags_and_branches_containing_a_commit() {
    let d = tempfile::tempdir().unwrap();
    git(d.path(), &["init", "-q", "-b", "main"]);
    git(d.path(), &["config", "user.email", "t@example.com"]);
    git(d.path(), &["config", "user.name", "t"]);
    fs::write(d.path().join("a.txt"), "a").unwrap();
    git(d.path(), &["add", "."]);
    git(d.path(), &["commit", "-qm", "one"]);
    git(d.path(), &["tag", "v1.0.0"]);
    fs::write(d.path().join("b.txt"), "b").unwrap();
    git(d.path(), &["add", "."]);
    git(d.path(), &["commit", "-qm", "two"]);

    let v = ladder::report(d.path(), "HEAD~1").unwrap();
    assert_eq!(v["tags"], json!(["v1.0.0"]));
    assert_eq!(v["prod"], json!(["v1.0.0"]));
    assert!(v["uat"].is_null());
    let branches = v["branches"].as_array().unwrap();
    assert!(branches.iter().any(|b| b.as_str() == Some("main")));
    assert_eq!(v["sha"].as_str().unwrap().len(), 40);
}

#[test]
fn ladder_reports_an_unknown_commit_without_panicking() {
    let d = tempfile::tempdir().unwrap();
    git(d.path(), &["init", "-q", "-b", "main"]);
    let err = ladder::report(d.path(), "does-not-exist").unwrap_err();
    assert!(!err.message().is_empty());
}
