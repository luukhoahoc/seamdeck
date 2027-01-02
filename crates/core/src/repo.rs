//! Shared local repository operations. Commands receive argv rather than a shell string.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::work::WorkError;

/// Host process opt-in for the old ledger during compatibility tests and upgrades.
pub fn legacy_insight_enabled() -> bool {
    std::env::var_os("SEAMDECK_LEGACY_INSIGHT").as_deref() == Some(std::ffi::OsStr::new("1"))
}

static REVISION: AtomicU64 = AtomicU64::new(1);

/// Process-local revision observable by an attached repository panel.
pub fn revision() -> u64 {
    REVISION.load(Ordering::Relaxed)
}

pub(crate) fn changed() {
    REVISION.fetch_add(1, Ordering::Relaxed);
}

fn git_command(project: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(project)
        .args(["-c", "core.fsmonitor=false", "--no-pager"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(std::process::Stdio::null());
    cmd
}

pub(crate) fn git_bytes(project: &Path, args: &[&str], limit: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    use std::process::Stdio;
    let mut child = git_command(project, args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut bytes = Vec::new();
    let read = child
        .stdout
        .take()
        .expect("piped stdout")
        .take(limit.saturating_add(1))
        .read_to_end(&mut bytes);
    if read.is_err() || bytes.len() as u64 > limit {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    }
    child.wait().ok()?.success().then_some(bytes)
}

pub(crate) fn git(project: &Path, args: &[&str]) -> Option<String> {
    let out = git_command(project, args).output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The project a host names must be an absolute path to a directory.
pub fn project_dir(project: &str) -> Result<PathBuf, WorkError> {
    let p = PathBuf::from(project);
    if !p.is_absolute() {
        return Err(WorkError::Invalid(
            "project must be an absolute path".into(),
        ));
    }
    if !p.is_dir() {
        return Err(WorkError::Invalid(format!("{project}: not a directory")));
    }
    Ok(p)
}

/// The git top level of `dir`, or `dir` itself when it is not in a git repository.
pub fn project_root(dir: &Path) -> PathBuf {
    git(dir, &["rev-parse", "--show-toplevel"])
        .map(|s| PathBuf::from(s.trim()))
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| dir.to_path_buf())
}

/// Directories a scan without git never enters.
const WALK_SKIP: [&str; 14] = [
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".venv",
    "venv",
    "vendor",
    ".next",
    "coverage",
    "__pycache__",
    ".turbo",
    ".cache",
    ".idea",
];

/// Repo-relative paths with `/`, sorted: what git knows (tracked + untracked, not ignored), or a
/// walk that skips symlinks and build folders when this is not a git repo.
pub(crate) fn list_files(root: &Path) -> Vec<String> {
    // Only the repo's own top level: a folder inside another repo (or under a home-dir repo)
    // is walked, not listed by the outer repo's index and ignore rules.
    let top = git(root, &["rev-parse", "--show-toplevel"]);
    let is_top =
        top.is_some_and(|t| fs::canonicalize(t.trim()).ok() == fs::canonicalize(root).ok());
    let listed = if is_top {
        git(
            root,
            &[
                "ls-files",
                "-z",
                "--cached",
                "--others",
                "--exclude-standard",
            ],
        )
    } else {
        None
    };
    let mut out: Vec<String> = match listed {
        Some(s) => {
            // Deleted but still tracked, a symlink, or reached through a symlinked folder: not
            // part of the tree to read (BR-I02).
            let mut real_dirs: BTreeMap<String, bool> = BTreeMap::new();
            let mut dir_ok = |dir: &str| -> bool {
                let mut at = String::new();
                for seg in dir.split('/') {
                    if !at.is_empty() {
                        at.push('/');
                    }
                    at.push_str(seg);
                    let ok = *real_dirs.entry(at.clone()).or_insert_with(|| {
                        fs::symlink_metadata(root.join(&at)).is_ok_and(|m| m.is_dir())
                    });
                    if !ok {
                        return false;
                    }
                }
                true
            };
            s.split('\0')
                .filter(|p| !p.is_empty())
                .filter(|p| p.rsplit_once('/').is_none_or(|(d, _)| dir_ok(d)))
                .filter(|p| fs::symlink_metadata(root.join(p)).is_ok_and(|m| m.is_file()))
                .map(str::to_owned)
                .collect()
        }
        None => {
            let mut v = Vec::new();
            walk(root, root, &mut v);
            v
        }
    };
    out.sort();
    out.dedup();
    out
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        let p = e.path();
        if ft.is_dir() {
            let name = e.file_name();
            if !WALK_SKIP.iter().any(|s| name == *s) {
                walk(root, &p, out);
            }
        } else if ft.is_file()
            && let Ok(rel) = p.strip_prefix(root)
        {
            out.push(rel.to_string_lossy().replace('\\', "/"));
        }
    }
}

/// Now, as an RFC 3339 UTC date-time without fractions.
pub fn now() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    chrono::DateTime::from_timestamp(i64::try_from(secs).unwrap_or(0), 0)
        .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_default()
}
