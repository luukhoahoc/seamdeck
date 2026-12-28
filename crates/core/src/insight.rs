//! Insight commands of the host contract (spec 4.4): read the topics of a project, open one of
//! their files, tell which checks need a new look, find topics by tracker reference, delete a
//! topic file. Everything stays inside `<project>/docs/insights/` and never follows a symlink
//! (BR-I01, BR-I02).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
#[cfg(not(unix))]
use std::time::UNIX_EPOCH;

use globset::{Glob, GlobSetBuilder};
use serde_json::{Value, json};

use crate::diagnostic::{Diagnostic, Severity};
use crate::model::{Insight, Status};
use crate::scan::{self, DEFAULT_ROOT, INSIGHT_FILE};
use crate::verify;
use crate::work::WorkError;

/// At most this many diagrams per topic are listed (BR-I03).
pub const MAX_DIAGRAMS: usize = 60;
pub const DIAGRAM_EXTENSIONS: [&str; 6] = ["mmd", "mermaid", "svg", "png", "html", "excalidraw"];

fn invalid(m: impl Into<String>) -> WorkError {
    WorkError::Invalid(m.into())
}

/// The project a host names must be an absolute path to a directory.
pub fn project_dir(project: &str) -> Result<PathBuf, WorkError> {
    let p = PathBuf::from(project);
    if !p.is_absolute() {
        return Err(invalid("project must be an absolute path"));
    }
    if !p.is_dir() {
        return Err(invalid(format!("{project}: not a directory")));
    }
    Ok(p)
}

fn root(project: &Path) -> PathBuf {
    project.join(DEFAULT_ROOT)
}

fn rel(project: &Path, p: &Path) -> String {
    p.strip_prefix(root(project))
        .unwrap_or(p)
        .to_string_lossy()
        .replace('\\', "/")
}

fn diag_json(project: &Path, d: &Diagnostic) -> Value {
    json!({
        "severity": if d.severity == Severity::Error { "error" } else { "warning" },
        "file": rel(project, &d.file),
        "pointer": d.pointer,
        "rule": d.rule,
        "message": d.message,
    })
}

/// `<root>/*/insight.json`, lenient: a symlinked topic dir or file becomes its own error instead
/// of failing the whole read (BR-I04). The root itself must be real.
fn topic_files(project: &Path) -> Result<(Vec<PathBuf>, Vec<Value>), WorkError> {
    let root = root(project);
    let refused = |p: &Path| {
        json!({"file": rel(project, p), "diagnostics": [{"severity": "error", "file": rel(project, p),
            "pointer": "", "rule": "BR-I02", "message": "symlink: not read"}]})
    };
    match scan::real_dir_below(project, Path::new(DEFAULT_ROOT)) {
        Ok(true) => {}
        Ok(false) => return Ok((Vec::new(), Vec::new())),
        Err(_) => {
            return Err(WorkError::Permission(format!(
                "{DEFAULT_ROOT} is a symlink: not read (BR-I02)"
            )));
        }
    }
    let mut files = Vec::new();
    let mut errors = Vec::new();
    let entries = fs::read_dir(&root).map_err(|e| WorkError::Failed(e.to_string()))?;
    for e in entries.flatten() {
        let Ok(kind) = e.file_type() else { continue };
        let f = e.path().join(INSIGHT_FILE);
        if kind.is_symlink() {
            errors.push(refused(&e.path()));
        } else if kind.is_dir() {
            match fs::symlink_metadata(&f) {
                Ok(m) if m.file_type().is_symlink() => errors.push(refused(&f)),
                Ok(m) if m.is_file() => files.push(f),
                _ => {}
            }
        }
    }
    files.sort();
    errors.sort_by(|a, b| a["file"].as_str().cmp(&b["file"].as_str()));
    Ok((files, errors))
}

/// Monotonic counter bumped whenever Seamdeck itself mutates insight files.
static REVISION: AtomicU64 = AtomicU64::new(1);
/// A cached reply with the stamp it was built from.
type Stamped<K> = LazyLock<Mutex<HashMap<K, (String, Value)>>>;
static READ_CACHE: Stamped<PathBuf> = LazyLock::new(Mutex::default);
static STALE_CACHE: Stamped<(PathBuf, String)> = LazyLock::new(Mutex::default);
const MAX_CACHE_PROJECTS: usize = 32;
const MAX_STALE_ENTRIES: usize = 256;

pub fn revision() -> u64 {
    REVISION.load(Ordering::Relaxed)
}

/// Drop cached insight reads and staleness verdicts for `project` and bump the revision.
pub fn invalidate(project: &Path) {
    REVISION.fetch_add(1, Ordering::Relaxed);
    let key = project.to_path_buf();
    if let Ok(mut cache) = READ_CACHE.lock() {
        cache.remove(&key);
    }
    if let Ok(mut stale) = STALE_CACHE.lock() {
        stale.retain(|(p, _), _| p != &key);
    }
}

fn hash_meta(h: &mut impl Hasher, name: &str, m: &fs::Metadata) {
    name.hash(h);
    m.len().hash(h);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        m.ino().hash(h);
        m.mtime().hash(h);
        m.mtime_nsec().hash(h);
        m.ctime().hash(h);
        m.ctime_nsec().hash(h);
    }
    #[cfg(not(unix))]
    if let Ok(t) = m
        .modified()
        .and_then(|t| t.duration_since(UNIX_EPOCH).map_err(std::io::Error::other))
    {
        t.as_nanos().hash(h);
    }
}

fn hash_dir_entries(h: &mut impl Hasher, dir: &Path, label: &str) {
    let Ok(m) = fs::symlink_metadata(dir) else {
        return;
    };
    hash_meta(h, label, &m);
    if !m.is_dir() {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut names: Vec<_> = rd.flatten().map(|e| e.file_name()).collect();
    names.sort();
    for name in names {
        let s = name.to_string_lossy();
        s.hash(h);
        if let Ok(em) = fs::symlink_metadata(dir.join(&name)) {
            hash_meta(h, &s, &em);
        }
    }
}

/// Fast stat-only fingerprint of `docs/insights/` so polling skips JSON parsing when unchanged.
pub fn fingerprint(project: &Path) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    revision().hash(&mut h);
    let root = root(project);
    let Ok(rm) = fs::symlink_metadata(&root) else {
        return format!("{:016x}-none", h.finish());
    };
    hash_meta(&mut h, DEFAULT_ROOT, &rm);
    if !rm.is_dir() {
        return format!("{:016x}-nosub", h.finish());
    }
    let Ok(entries) = fs::read_dir(&root) else {
        return format!("{:016x}-err", h.finish());
    };
    let mut dirs: Vec<_> = entries.flatten().map(|e| e.file_name()).collect();
    dirs.sort();
    for name in dirs {
        let s = name.to_string_lossy();
        let p = root.join(&name);
        let Ok(dm) = fs::symlink_metadata(&p) else {
            continue;
        };
        hash_meta(&mut h, &s, &dm);
        if dm.is_dir() {
            if let Ok(fm) = fs::symlink_metadata(p.join(INSIGHT_FILE)) {
                hash_meta(&mut h, INSIGHT_FILE, &fm);
            }
            // Receipts change what `read` says about who proves a pass.
            if let Ok(gm) = fs::symlink_metadata(p.join("guard.json")) {
                hash_meta(&mut h, "guard.json", &gm);
            }
            hash_dir_entries(&mut h, &p.join("diagrams"), "diagrams");
            hash_dir_entries(&mut h, &p.join("charts"), "charts");
        }
    }
    format!("{:016x}", h.finish())
}

fn git_head_sig(project: &Path) -> String {
    let dot_git = project.join(".git");
    let git_dir = if dot_git.is_dir() {
        dot_git
    } else if dot_git.is_file() {
        let Ok(txt) = fs::read_to_string(&dot_git) else {
            return String::new();
        };
        let Some(rest) = txt.lines().find_map(|l| l.strip_prefix("gitdir:")) else {
            return String::new();
        };
        let p = PathBuf::from(rest.trim());
        if p.is_absolute() { p } else { project.join(p) }
    } else {
        return "nogit".to_owned();
    };
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let head_path = git_dir.join("HEAD");
    if let Ok(head_text) = fs::read_to_string(&head_path) {
        head_text.hash(&mut h);
        if let Some(r) = head_text.trim().strip_prefix("ref:") {
            let r = r.trim();
            let ref_path = git_dir.join(r);
            if let Ok(val) = fs::read_to_string(&ref_path) {
                val.hash(&mut h);
            } else {
                let packed = git_dir.join("packed-refs");
                if let Ok(pm) = fs::symlink_metadata(&packed) {
                    hash_meta(&mut h, "packed-refs", &pm);
                }
                if let Ok(common) = fs::read_to_string(git_dir.join("commondir")) {
                    let cp = git_dir.join(common.trim());
                    if let Ok(val) = fs::read_to_string(cp.join(r)) {
                        val.hash(&mut h);
                    } else if let Ok(pm) = fs::symlink_metadata(cp.join("packed-refs")) {
                        hash_meta(&mut h, "common-packed-refs", &pm);
                    }
                }
            }
        }
    }
    format!("{:016x}", h.finish())
}

/// `insight.stamp {project}`: lightweight change stamp without reading or validating topic files.
pub fn stamp(project: &Path) -> Result<Value, WorkError> {
    Ok(json!({
        "root": DEFAULT_ROOT,
        "revision": revision(),
        "stamp": fingerprint(project),
    }))
}

/// `insight.read {project}`: every topic, each bad file as its own error card (BR-I04).
/// Cached in-process by the stat-only fingerprint of `docs/insights/`.
pub fn read(project: &Path) -> Result<Value, WorkError> {
    let fp = fingerprint(project);
    let key = project.to_path_buf();
    if let Ok(cache) = READ_CACHE.lock()
        && let Some((cached_fp, val)) = cache.get(&key)
        && cached_fp == &fp
    {
        return Ok(val.clone());
    }
    let (files, mut errors) = topic_files(project)?;
    let report = scan::validate_files(&files);
    let valid: HashSet<&PathBuf> = report.topics.iter().map(|(f, _)| f).collect();
    let mut topics = Vec::new();
    for (file, doc) in &report.topics {
        let warnings: Vec<Value> = report
            .diagnostics
            .iter()
            .filter(|d| &d.file == file)
            .map(|d| diag_json(project, d))
            .collect();
        let (diagrams, more) = list_diagrams(file.parent().unwrap_or(project));
        let (charts, more_charts) = list_charts(file.parent().unwrap_or(project));
        let value = serde_json::to_value(doc).unwrap_or_default();
        // An unreadable guard.json proves nothing; `gate` reports it.
        let receipts = verify::receipts(project, value["topic"].as_str().unwrap_or_default())
            .unwrap_or_default();
        topics.push(json!({
            "proof": verify::proofs(&value["checks"], &receipts),
            "file": rel(project, file),
            "dir": rel(project, file.parent().unwrap_or(project)),
            "insight": doc,
            "warnings": warnings,
            "diagrams": diagrams,
            "diagramsOmitted": more,
            "charts": charts,
            "chartsOmitted": more_charts,
        }));
    }
    for file in files.iter().filter(|f| !valid.contains(f)) {
        let diags: Vec<Value> = report
            .diagnostics
            .iter()
            .filter(|d| &d.file == file)
            .map(|d| diag_json(project, d))
            .collect();
        errors.push(json!({"file": rel(project, file), "diagnostics": diags}));
    }
    errors.sort_by(|a, b| a["file"].as_str().cmp(&b["file"].as_str()));
    let out = json!({"root": DEFAULT_ROOT, "topics": topics, "errors": errors});
    if let Ok(mut cache) = READ_CACHE.lock() {
        if cache.len() >= MAX_CACHE_PROJECTS && !cache.contains_key(&key) {
            cache.clear();
        }
        cache.insert(key, (fp, out.clone()));
    }
    Ok(out)
}

/// Chart file names of one topic dir, sorted; how many more were left out (BR-I03).
fn list_chart_dir(dir: &Path) -> (Vec<String>, usize) {
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
        return (Vec::new(), 0);
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return (Vec::new(), 0);
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| diagram_kind(n).is_some())
        .collect();
    names.sort();
    let more = names.len().saturating_sub(MAX_DIAGRAMS);
    names.truncate(MAX_DIAGRAMS);
    (names, more)
}

fn list_diagrams(topic_dir: &Path) -> (Vec<String>, usize) {
    list_chart_dir(&topic_dir.join("diagrams"))
}

/// Chart file names of one topic dir, sorted; how many more were left out.
fn list_charts(topic_dir: &Path) -> (Vec<String>, usize) {
    list_chart_dir(&topic_dir.join("charts"))
}

fn diagram_kind(name: &str) -> Option<&'static str> {
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    DIAGRAM_EXTENSIONS.iter().find(|e| **e == ext).copied()
}

/// Resolve `<topic-dir>/insight.json` or `<topic-dir>/diagrams/<file>` below the insights root.
/// Every component must be a plain name and every directory real (no symlink, no `..`).
pub(crate) fn topic_path(
    project: &Path,
    path: &str,
    diagrams_ok: bool,
    charts_ok: bool,
) -> Result<PathBuf, WorkError> {
    let parts: Vec<&str> = path.split('/').collect();
    let plain = Path::new(path)
        .components()
        .all(|c| matches!(c, Component::Normal(_)));
    let shape_ok = match parts.as_slice() {
        [_, f] => *f == INSIGHT_FILE,
        [_, "diagrams", f] => diagrams_ok && diagram_kind(f).is_some(),
        [_, "charts", f] => charts_ok && diagram_kind(f).is_some(),
        _ => false,
    };
    if !plain || path.contains('\\') || !shape_ok {
        let allowed = if diagrams_ok || charts_ok {
            "<topic>/insight.json, <topic>/diagrams/<file> or <topic>/charts/<file>"
        } else {
            "<topic>/insight.json"
        };
        return Err(invalid(format!(
            "path must be {allowed} inside {DEFAULT_ROOT}"
        )));
    }
    let mut cur = project.to_path_buf();
    for (i, part) in ["docs", "insights"].iter().chain(parts.iter()).enumerate() {
        cur.push(part);
        let last = i == parts.len() + 1;
        let m =
            fs::symlink_metadata(&cur).map_err(|e| WorkError::Failed(format!("{path}: {e}")))?;
        let ok = if last { m.is_file() } else { m.is_dir() };
        if !ok {
            return Err(WorkError::Permission(format!(
                "{path}: symlinks and special files are not read (BR-I02)"
            )));
        }
    }
    Ok(cur)
}

/// `insight.file {project, path}`: one topic file. Text as `text`, PNG as `base64`.
pub fn file(project: &Path, path: &str) -> Result<Value, WorkError> {
    let p = topic_path(project, path, true, true)?;
    let bytes = scan::read_limited(&p).map_err(|e| WorkError::Failed(format!("{path}: {e}")))?;
    let kind = if path.ends_with(INSIGHT_FILE) {
        "json"
    } else {
        diagram_kind(path).unwrap_or("")
    };
    if kind == "png" {
        use base64::Engine;
        let b = base64::engine::general_purpose::STANDARD.encode(&bytes);
        return Ok(json!({"path": path, "kind": kind, "base64": b}));
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| WorkError::Failed(format!("{path}: not UTF-8 text")))?;
    Ok(json!({"path": path, "kind": kind, "text": text}))
}

/// `insight.forRef {project, ref}`: topics whose `refs` name this issue/MR (BR-N09).
/// One key for a ref so an issue/MR URL and its `group/project#12` spelling compare equal.
/// Only the path after the host is normalised and the project path is kept, so two projects
/// with the same number do not collide. A bare `#12` or `proj!5` stays as it is: without the
/// project it cannot be told apart from another repo's number.
fn ref_key(r: &str) -> String {
    const MR: &str = "-/merge_requests/";
    const ISSUE: &str = "-/issues/";
    let s = r.trim();
    let path = match s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
    {
        Some(rest) => match rest.find('/') {
            Some(i) => &rest[i + 1..],
            None => return s.to_string(),
        },
        None => s,
    };
    let (kind, marker, rest, base) = if let Some(i) = path.find(MR) {
        ("mr", "!", &path[i + MR.len()..], &path[..i])
    } else if let Some(i) = path.find(ISSUE) {
        ("issue", "#", &path[i + ISSUE.len()..], &path[..i])
    } else {
        return s.to_string();
    };
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    let num = &rest[..end];
    if num.is_empty() {
        return s.to_string();
    }
    let base = base.trim_end_matches('/');
    if base.is_empty() {
        return format!("{kind}{marker}{num}");
    }
    format!("{base}{marker}{num}")
}

fn refs_equal(a: &str, b: &str) -> bool {
    a == b || ref_key(a) == ref_key(b)
}

pub fn for_ref(project: &Path, reference: &str) -> Result<Value, WorkError> {
    let all = read(project)?;
    let hits: Vec<Value> = all["topics"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|t| {
            t["insight"]["refs"].as_array().is_some_and(|r| {
                r.iter()
                    .any(|x| refs_equal(x.as_str().unwrap_or(""), reference))
            })
        })
        .cloned()
        .collect();
    Ok(json!({"ref": reference, "topics": hits}))
}

/// `insight.coverage {project, refs, files}`: which changed files of an MR no check covers
/// (spec 04 §3.2). Checks come from the topics whose `refs` name any of `refs`; retired checks
/// and checks without `covers` do not count. `known: false` when no such check has `covers`:
/// coverage is unknown, never "0 uncovered".
pub fn coverage(project: &Path, refs: &[String], files: &[String]) -> Result<Value, WorkError> {
    let all = read(project)?;
    let topics: Vec<&Value> = all["topics"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|t| {
            t["insight"]["refs"].as_array().is_some_and(|r| {
                r.iter().any(|x| {
                    refs.iter()
                        .any(|q| refs_equal(x.as_str().unwrap_or(""), q.as_str()))
                })
            })
        })
        .collect();
    let mut rules: Vec<(String, globset::GlobSet)> = Vec::new();
    for t in &topics {
        let Ok(doc) = serde_json::from_value::<Insight>(t["insight"].clone()) else {
            continue;
        };
        for c in doc.checks.iter().filter(|c| c.retired != Some(true)) {
            let mut b = GlobSetBuilder::new();
            let mut any = false;
            for g in c.covers.iter().flatten() {
                if let Ok(g) = Glob::new(g) {
                    b.add(g);
                    any = true;
                }
            }
            if let (true, Ok(set)) = (any, b.build()) {
                rules.push((c.id.clone(), set));
            }
        }
    }
    let mut uncovered = Vec::new();
    let mut covered = Vec::new();
    for f in files {
        let by: Vec<&str> = rules
            .iter()
            .filter(|(_, set)| set.is_match(f))
            .map(|(id, _)| id.as_str())
            .collect();
        if by.is_empty() {
            uncovered.push(json!(f));
        } else {
            covered.push(json!({"file": f, "checks": by}));
        }
    }
    let topic_ids: Vec<&Value> = topics.iter().map(|t| &t["insight"]["topic"]).collect();
    Ok(json!({
        "topics": topic_ids,
        "known": !rules.is_empty(),
        "files": files.len(),
        "uncovered": uncovered,
        "covered": covered,
    }))
}

/// `insight.delete {project, path}`: remove one `insight.json` (capability `insight.delete`).
pub fn delete(project: &Path, path: &str, allowed: bool) -> Result<Value, WorkError> {
    if !allowed {
        return Err(WorkError::Permission(
            "this host may not delete insight files; turn on insight delete for it in Settings"
                .into(),
        ));
    }
    let p = topic_path(project, path, false, false)?;
    fs::remove_file(&p).map_err(|e| WorkError::Failed(format!("{path}: {e}")))?;
    invalidate(project);
    Ok(json!({"deleted": path}))
}

// ---- stale (BR-N08) ----

pub(crate) fn git(project: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(project)
        .args(["-c", "core.fsmonitor=false", "--no-pager"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

pub(crate) fn is_sha(s: &str) -> bool {
    (7..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `insight.stale {project, topic}`: for every `pass`/`fail` check, whether it needs a new look.
///
/// - with `commit`: same as HEAD is fresh. With `covers`, stale only if a covered file changed
///   between that commit and HEAD; without `covers`, any other commit is stale (BR-N08).
/// - without `commit`: compare `checked_at` with the last change of covered files, or of the
///   repo when `covers` is missing.
/// - not a git repo: `stale: null` (unknown, not "fresh").
pub fn stale(project: &Path, topic: &str) -> Result<Value, WorkError> {
    let fp = fingerprint(project);
    let head_sig = git_head_sig(project);
    let cache_key = (project.to_path_buf(), topic.to_owned());
    let stamp = format!("{fp}:{head_sig}");
    if let Ok(cache) = STALE_CACHE.lock()
        && let Some((cached_stamp, val)) = cache.get(&cache_key)
        && cached_stamp == &stamp
    {
        return Ok(val.clone());
    }
    let all = read(project)?;
    let t = all["topics"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|t| t["insight"]["topic"] == topic)
        .ok_or_else(|| invalid(format!("no valid topic {topic} in {DEFAULT_ROOT}")))?;
    let doc: Insight = serde_json::from_value(t["insight"].clone())
        .map_err(|e| WorkError::Failed(e.to_string()))?;
    let head = git(project, &["rev-parse", "HEAD"]).map(|s| s.trim().to_owned());
    let mut rows = Vec::new();
    for c in doc.checks.iter().filter(|c| c.retired != Some(true)) {
        if c.status == Status::NotVerified {
            continue;
        }
        let covers = c.covers.clone().unwrap_or_default();
        let (stale, reason, changed) = match &head {
            None => (None, "not a git repository: cannot tell".to_owned(), vec![]),
            Some(head) => judge(
                project,
                head,
                c.commit.as_deref(),
                c.checked_at.as_deref(),
                &covers,
            ),
        };
        rows.push(json!({"id": c.id, "stale": stale, "reason": reason, "changed": changed}));
    }
    let out = json!({"topic": topic, "head": head, "checks": rows});
    if let Ok(mut cache) = STALE_CACHE.lock() {
        if cache.len() >= MAX_STALE_ENTRIES && !cache.contains_key(&cache_key) {
            cache.clear();
        }
        cache.insert(cache_key, (stamp, out.clone()));
    }
    Ok(out)
}

fn judge(
    project: &Path,
    head: &str,
    commit: Option<&str>,
    checked_at: Option<&str>,
    covers: &[String],
) -> (Option<bool>, String, Vec<String>) {
    let matcher = {
        let mut b = GlobSetBuilder::new();
        for g in covers {
            if let Ok(g) = Glob::new(g) {
                b.add(g);
            }
        }
        b.build().ok()
    };
    let covered = |files: &str| -> Vec<String> {
        let Some(m) = &matcher else { return vec![] };
        files
            .lines()
            .filter(|f| !f.is_empty() && m.is_match(f))
            .map(str::to_owned)
            .collect()
    };
    match commit {
        Some(c) if !is_sha(c) => (
            Some(true),
            format!("commit \"{c}\" is not a commit id"),
            vec![],
        ),
        Some(c) if head.starts_with(c) || c.starts_with(head) => {
            (Some(false), "checked at HEAD".into(), vec![])
        }
        Some(c) if covers.is_empty() => (
            Some(true),
            format!("checked at {c:.7}, HEAD is {head:.7}"),
            vec![],
        ),
        Some(c) => match git(project, &["diff", "--name-only", c, head, "--"]) {
            None => (
                Some(true),
                format!("commit {c:.7} is not in this repository"),
                vec![],
            ),
            Some(files) => {
                let hit = covered(&files);
                if hit.is_empty() {
                    (
                        Some(false),
                        format!("no covered file changed since {c:.7}"),
                        vec![],
                    )
                } else {
                    (
                        Some(true),
                        format!("{} covered file(s) changed since {c:.7}", hit.len()),
                        hit,
                    )
                }
            }
        },
        None => {
            let Some(at) = checked_at else {
                return (Some(true), "no commit and no checked_at".into(), vec![]);
            };
            let Some(since) = epoch(at) else {
                return (
                    Some(true),
                    format!("checked_at \"{at}\" is not a date"),
                    vec![],
                );
            };
            // %ct and our own comparison: git's --since parser guesses on odd dates.
            let log = git(project, &["log", "--format=%x00%ct", "--name-only"]).unwrap_or_default();
            let mut hit: Vec<String> = Vec::new();
            let mut any = false;
            for entry in log.split('\0').filter(|e| !e.trim().is_empty()) {
                let mut lines = entry.lines();
                let ct: i64 = lines
                    .next()
                    .and_then(|l| l.trim().parse().ok())
                    .unwrap_or(0);
                if ct <= since {
                    continue;
                }
                any = true;
                hit.extend(covered(&lines.collect::<Vec<_>>().join("\n")));
            }
            hit.sort();
            hit.dedup();
            match (covers.is_empty(), any, hit.is_empty()) {
                (true, false, _) => (Some(false), format!("no commit since {at}"), vec![]),
                (true, true, _) => (
                    Some(true),
                    format!("the repository changed since {at}"),
                    vec![],
                ),
                (false, _, true) => (
                    Some(false),
                    format!("no covered file changed since {at}"),
                    vec![],
                ),
                (false, _, false) => (
                    Some(true),
                    format!("{} covered file(s) changed since {at}", hit.len()),
                    hit,
                ),
            }
        }
    }
}

/// Seconds since the epoch of an RFC 3339 date-time or a `YYYY-MM-DD` date (taken as 00:00 UTC).
fn epoch(s: &str) -> Option<i64> {
    if let Ok(t) = chrono::DateTime::parse_from_rfc3339(s) {
        return Some(t.timestamp());
    }
    let d = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?;
    Some(d.and_hms_opt(0, 0, 0)?.and_utc().timestamp())
}
