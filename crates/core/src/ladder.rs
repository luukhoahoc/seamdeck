//! `seamdeck ladder`: where a commit stands in its repo (branches and release tags that contain it).
//! UAT is not inferred: no UAT marker exists in the repo or the tooling, so it stays null.

use std::path::Path;
use std::process::Command;

use serde_json::{Value, json};

use crate::work::WorkError;

fn git(repo: &Path, args: &[&str]) -> Result<String, WorkError> {
    let out = Command::new("git")
        .current_dir(repo)
        .args(args)
        .output()
        .map_err(|e| WorkError::Failed(format!("git: {e}")))?;
    if !out.status.success() {
        return Err(WorkError::Failed(
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn lines(out: String) -> Vec<String> {
    out.lines()
        .filter(|l| !l.trim().is_empty())
        .map(str::to_owned)
        .collect()
}

/// The ladder a release is checked against. UAT stays null on purpose: guessing it from a
/// branch would report a deploy that never happened.
pub fn report(repo: &Path, rev: &str) -> Result<Value, WorkError> {
    let sha = git(
        repo,
        &["rev-parse", "--verify", &format!("{rev}^{{commit}}")],
    )?;
    let subject = git(repo, &["log", "-1", "--format=%s", &sha])?;
    let committed_at = git(repo, &["log", "-1", "--format=%cI", &sha])?;
    let branches = lines(git(
        repo,
        &["branch", "--format=%(refname:short)", "--contains", &sha],
    )?);
    let tags = lines(git(repo, &["tag", "--contains", &sha])?);
    let prod: Vec<&String> = tags.iter().filter(|t| t.starts_with('v')).collect();
    Ok(json!({
        "repo": repo.display().to_string(),
        "sha": sha,
        "subject": subject,
        "committed_at": committed_at,
        "branches": branches,
        "tags": tags,
        "prod": prod,
        "uat": null,
        "note": "UAT needs a marker the repo does not have.",
    }))
}
