//! Inventory the legacy format without opening or converting its records.

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::repo::{git, list_files};

const OLD_ROOT: &str = "docs/insights";
const COMMANDS: &[&str] = &[
    "gate", "flow", "verify", "guards", "evidence", "export", "init", "validate",
];
const TOOLS: &[&str] = &[
    "context",
    "gate",
    "record_decision",
    "record_affect",
    "record_check",
    "record_open_item",
    "record_flow",
];

#[derive(Serialize)]
pub struct Reference {
    pub file: String,
    pub line: usize,
}

#[derive(Serialize)]
pub struct Inventory {
    pub files: Vec<String>,
    pub references: Vec<Reference>,
    pub review_id: String,
}

fn checked_root(root: &Path) -> Result<PathBuf, String> {
    let top =
        git(root, &["rev-parse", "--show-toplevel"]).ok_or("migration needs a Git checkout")?;
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    if Path::new(top.trim()).canonicalize().ok().as_ref() != Some(&root) {
        return Err("run migration from the repository root".into());
    }
    let docs = root.join("docs");
    if fs::symlink_metadata(&docs).is_ok_and(|m| !m.is_dir()) {
        return Err("docs is not a real directory".into());
    }
    Ok(root)
}

fn legacy(root: &Path) -> Result<Vec<String>, String> {
    let start = root.join(OLD_ROOT);
    let mut entries = Vec::new();
    match fs::symlink_metadata(&start) {
        Ok(m) if m.is_dir() => (),
        Ok(_) => return Err("docs/insights is not a real directory".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(entries),
        Err(e) => return Err(e.to_string()),
    }
    let mut dirs = vec![start];
    while let Some(dir) = dirs.pop() {
        for e in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let e = e.map_err(|e| e.to_string())?;
            let p = e.path();
            let kind = e.file_type().map_err(|e| e.to_string())?;
            if kind.is_dir() {
                dirs.push(p);
            } else if kind.is_file() {
                let path = p
                    .strip_prefix(root)
                    .unwrap()
                    .to_str()
                    .ok_or("legacy path is not UTF-8")?;
                #[cfg(not(windows))]
                if path.contains('\\') {
                    return Err(
                        "legacy path contains a literal backslash and cannot be reviewed safely"
                            .into(),
                    );
                }
                entries.push(path.replace('\\', "/"));
            } else {
                return Err(format!(
                    "legacy data contains a symlink or special file: {}",
                    p.display()
                ));
            }
        }
    }
    entries.sort();
    Ok(entries)
}

fn old_reference(line: &str) -> bool {
    let words: Vec<_> = line
        .split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-')))
        .filter(|w| !w.is_empty())
        .collect();
    words
        .windows(2)
        .any(|w| w[0] == "seamdeck" && COMMANDS.contains(&w[1]))
        || words
            .iter()
            .filter_map(|w| w.strip_prefix("seamdeck_"))
            .any(|w| TOOLS.contains(&w))
}

pub fn preview(root: &Path) -> Result<Inventory, String> {
    let root = checked_root(root)?;
    let files = legacy(&root)?;
    let mut references = Vec::new();
    for file in list_files(&root) {
        if file.starts_with(&format!("{OLD_ROOT}/")) || file.starts_with("docs/why/") {
            continue;
        }
        let path = root.join(&file);
        if !fs::metadata(&path).is_ok_and(|m| m.len() <= 2 * 1024 * 1024) {
            continue;
        }
        if let Ok(content) = fs::read_to_string(path) {
            for (line, _) in content
                .lines()
                .enumerate()
                .filter(|(_, l)| old_reference(l))
            {
                references.push(Reference {
                    file: file.clone(),
                    line: line + 1,
                });
            }
        }
    }
    let mut key = Sha256::new();
    key.update(root.to_string_lossy().as_bytes());
    key.update(
        git(&root, &["rev-parse", "--verify", "HEAD"])
            .unwrap_or_default()
            .as_bytes(),
    );
    for f in &files {
        key.update([0]);
        key.update(f.as_bytes());
        let path = root.join(f);
        let meta = fs::symlink_metadata(&path).map_err(|e| format!("{f}: {e}"))?;
        if !meta.is_file() {
            return Err(format!("legacy file is not regular: {f}"));
        }
        let mut file = File::open(path).map_err(|e| format!("{f}: {e}"))?;
        let mut content = Sha256::new();
        io::copy(&mut file, &mut content).map_err(|e| format!("{f}: {e}"))?;
        key.update(content.finalize());
    }
    let review_id = format!("{:x}", key.finalize());
    Ok(Inventory {
        files,
        references,
        review_id,
    })
}

/// Explicit CLI operation only. Reject a dirty tree or a preview from a different checkout.
pub fn apply(root: &Path, review_id: &str) -> Result<Inventory, String> {
    let root = checked_root(root)?;
    let check = preview(&root)?;
    if check.files.is_empty() {
        return Ok(check);
    }
    if review_id != check.review_id {
        return Err("preview changed or is from a different checkout; run migrate again".into());
    }
    let status = git(
        &root,
        &[
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
            "--ignored=matching",
            "--",
            OLD_ROOT,
        ],
    )
    .ok_or("could not read migration scope status")?;
    let whole = git(
        &root,
        &["status", "--porcelain=v1", "--untracked-files=all"],
    )
    .ok_or("could not check working tree")?;
    if !status.is_empty() || !whole.is_empty() {
        return Err(
            "migration needs a clean checkout; untracked or ignored legacy data is never deleted"
                .into(),
        );
    }
    let flags = git(&root, &["ls-files", "-v", "-z", "--", OLD_ROOT])
        .ok_or("could not check legacy index flags")?;
    if flags
        .split('\0')
        .filter(|row| !row.is_empty())
        .any(|row| !row.starts_with("H "))
    {
        return Err(
            "legacy files have hidden or unmerged index entries; review them separately".into(),
        );
    }
    if preview(&root)?.review_id != check.review_id {
        return Err("legacy files changed after preview; run migrate again".into());
    }
    for file in &check.files {
        fs::remove_file(root.join(file)).map_err(|e| {
            format!("{file}: {e}; some previous listed files may already have been removed")
        })?;
    }
    Ok(check)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_binds_scope_and_preserves_new_records() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert!(git(root, &["init", "-q"]).is_some());
        fs::create_dir_all(root.join("docs/insights/example")).unwrap();
        fs::create_dir(root.join("docs/why")).unwrap();
        fs::write(root.join("docs/insights/example/old.md"), "old").unwrap();
        fs::write(root.join("docs/why/new.md"), "new").unwrap();
        fs::write(
            root.join("AGENTS.md"),
            "Run seamdeck gate.\nCall seamdeck_context.\n",
        )
        .unwrap();
        let plan = preview(root).unwrap();
        assert_eq!(plan.files, ["docs/insights/example/old.md"]);
        assert_eq!(
            plan.references.iter().map(|r| r.line).collect::<Vec<_>>(),
            [1, 2]
        );
        assert!(apply(root, &plan.review_id).is_err());
        assert!(git(root, &["add", "."]).is_some());
        assert!(
            git(
                root,
                &[
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=fixture@example.invalid",
                    "commit",
                    "-qm",
                    "migration fixture"
                ]
            )
            .is_some()
        );
        assert!(apply(root, &plan.review_id).is_err());
        let plan = preview(root).unwrap();
        let victim = "docs/insights/example/old.md";
        assert!(git(root, &["update-index", "--assume-unchanged", victim]).is_some());
        fs::write(
            root.join(victim),
            "uncommitted edits hidden from normal status",
        )
        .unwrap();
        assert!(git(root, &["status", "--porcelain"]).unwrap().is_empty());
        assert_ne!(preview(root).unwrap().review_id, plan.review_id);
        assert!(apply(root, &plan.review_id).is_err());
        assert!(apply(root, &preview(root).unwrap().review_id).is_err());
        assert_eq!(
            fs::read_to_string(root.join(victim)).unwrap(),
            "uncommitted edits hidden from normal status"
        );
        assert!(git(root, &["update-index", "--no-assume-unchanged", victim]).is_some());
        fs::write(root.join(victim), "old").unwrap();
        assert_eq!(apply(root, &plan.review_id).unwrap().files.len(), 1);
        assert!(preview(root).unwrap().files.is_empty());
        assert!(root.join("docs/why/new.md").is_file());
    }
}
