//! The repositories the user's coding harnesses already know about, so Insight can offer them to
//! pick instead of asking for a path. Read-only: three small files of the user's own harnesses are
//! read, only paths come out, and only Git work trees that exist are returned.
//!
//! - Claude Code: the keys of `projects` in `~/.claude.json`.
//! - Codex: the `[projects."<path>"]` tables of `~/.codex/config.toml`.
//! - Antigravity: the `file://` workspace URIs in `~/.gemini/antigravity/conversation_summaries.db`.
//!   That is a SQLite file and core has no SQLite reader, so its bytes are scanned for the URIs; a
//!   URI that is not a directory inside a Git work tree is dropped, so stray text cannot add a row.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Most rows returned; a harness that has seen hundreds of folders should not flood the picker.
const MAX_ROWS: usize = 60;
const MAX_CLAUDE_JSON: u64 = 32 << 20;
const MAX_CODEX_TOML: u64 = 2 << 20;
const MAX_CODEX_STATE: u64 = 32 << 20;
const MAX_ANTIGRAVITY_DB: u64 = 128 << 20;
const INSIGHTS: &str = "docs/insights";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Found {
    pub path: PathBuf,
    pub name: String,
    /// Which harnesses know it: `antigravity`, `claude-code`, `codex`.
    pub sources: Vec<&'static str>,
    /// Topics under `docs/insights/`; `None` when the repository has no such folder yet.
    pub topics: Option<usize>,
    /// A linked work tree of another checkout, not the checkout itself.
    pub worktree: bool,
}

const DISCOVER_TTL: Duration = Duration::from_secs(15);
type Discovered = HashMap<(PathBuf, bool), (Instant, Vec<Found>)>;
static DISCOVER_CACHE: LazyLock<Mutex<Discovered>> = LazyLock::new(Mutex::default);

/// Cached [`discover`] for UI pickers; refreshes after 15 s or when `refresh` is true.
pub fn discover_cached(home: &Path, refresh: bool) -> Vec<Found> {
    discover_cached_mode(home, refresh, crate::repo::legacy_insight_enabled())
}

fn discover_cached_mode(home: &Path, refresh: bool, legacy: bool) -> Vec<Found> {
    let key = (home.to_path_buf(), legacy);
    if !refresh
        && let Ok(cache) = DISCOVER_CACHE.lock()
        && let Some((at, rows)) = cache.get(&key)
        && at.elapsed() < DISCOVER_TTL
    {
        return rows.clone();
    }
    let rows = discover_mode(home, legacy);
    if let Ok(mut cache) = DISCOVER_CACHE.lock() {
        if cache.len() >= 8 && !cache.contains_key(&key) {
            cache.clear();
        }
        cache.insert(key, (Instant::now(), rows.clone()));
    }
    rows
}

/// Every Git repository the harnesses of `home` know, topics first, at most [`MAX_ROWS`].
pub fn discover(home: &Path) -> Vec<Found> {
    discover_mode(home, true)
}

fn discover_mode(home: &Path, legacy: bool) -> Vec<Found> {
    let mut seen: BTreeMap<PathBuf, Vec<&'static str>> = BTreeMap::new();
    let mut note = |source: &'static str, dir: PathBuf| {
        let Some(root) = repo_root(&dir) else { return };
        if root != home {
            merge(seen.entry(root).or_default(), &[source]);
        }
    };
    for d in claude_projects(home) {
        note("claude-code", d);
    }
    for d in codex_projects(home) {
        note("codex", d);
    }
    for d in antigravity_workspaces(home) {
        note("antigravity", d);
    }

    // A linked work tree is the same project as its checkout: it is listed on its own only when it
    // carries topics (insight written on a branch is not in the checkout yet) or its checkout is gone.
    let mut rows: BTreeMap<PathBuf, Found> = BTreeMap::new();
    for (root, sources) in seen {
        let main = main_checkout(&root);
        let own = !legacy || count_topics(&root).is_some_and(|n| n > 0);
        let (path, worktree) = match main {
            Some(m) if !own && m != home && m.join(".git").is_dir() => (m, false),
            Some(_) => (root, true),
            None => (root, false),
        };
        rows.entry(path.clone())
            .and_modify(|r| merge(&mut r.sources, &sources))
            .or_insert_with(|| Found {
                name: leaf(&path),
                topics: legacy.then(|| count_topics(&path)).flatten(),
                sources,
                worktree,
                path,
            });
    }
    let mut rows: Vec<Found> = rows.into_values().collect();
    rows.sort_by(|a, b| {
        let rank = |f: &Found| match f.topics {
            Some(n) if n > 0 => 0,
            Some(_) => 1,
            None => 2,
        };
        rank(a)
            .cmp(&rank(b))
            .then(b.topics.cmp(&a.topics))
            .then(b.sources.len().cmp(&a.sources.len()))
            .then(a.name.cmp(&b.name))
            .then(a.path.cmp(&b.path))
    });
    rows.truncate(MAX_ROWS);
    rows
}

/// Find nested Insight roots only on explicit request. Never descend through links or build trees.
pub fn nested(root: &Path) -> (Vec<PathBuf>, bool) {
    nested_mode(root, true)
}

pub(crate) fn nested_mode(root: &Path, legacy: bool) -> (Vec<PathBuf>, bool) {
    const LIMIT: usize = 12_000;
    let mut queue = std::collections::VecDeque::from([root.to_owned()]);
    let mut found = Vec::new();
    let mut partial = false;
    let mut budget = LIMIT;
    while let Some(path) = queue.pop_front() {
        let matches = if legacy {
            matches!(
                crate::scan::real_dir_below(&path, Path::new(INSIGHTS)),
                Ok(true)
            ) && count_topics(&path).is_some_and(|n| n > 0)
        } else {
            fs::symlink_metadata(path.join(".git")).is_ok_and(|m| m.is_dir() || m.is_file())
        };
        if matches {
            if found.len() == MAX_ROWS {
                return (found, true);
            }
            found.push(path.clone());
        }
        let Ok(entries) = fs::read_dir(&path) else {
            partial = true;
            continue;
        };
        let mut children = Vec::new();
        for entry in entries {
            let Ok(entry) = entry else {
                partial = true;
                continue;
            };
            let name = entry.file_name();
            let label = name.to_string_lossy();
            if label.starts_with('.')
                || matches!(
                    label.as_ref(),
                    "node_modules" | "target" | "dist" | "vendor" | "build"
                )
                || (label == "insights" && path.ends_with("docs"))
            {
                continue;
            }
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                if budget == 0 {
                    partial = true;
                    break;
                }
                budget -= 1;
                children.push(entry.path());
            }
        }
        children.sort();
        queue.extend(children);
    }
    (found, partial)
}

fn merge(into: &mut Vec<&'static str>, more: &[&'static str]) {
    for s in more {
        if !into.contains(s) {
            into.push(s);
        }
    }
    into.sort_unstable();
}

fn leaf(p: &Path) -> String {
    p.file_name().map_or_else(
        || p.display().to_string(),
        |n| n.to_string_lossy().into_owned(),
    )
}

/// The nearest ancestor (or `dir` itself) that holds a `.git`; `dir` must be a real directory.
fn repo_root(dir: &Path) -> Option<PathBuf> {
    let dir = dir.canonicalize().ok().filter(|d| d.is_dir())?;
    dir.ancestors()
        .find(|d| d.join(".git").symlink_metadata().is_ok())
        .map(Path::to_path_buf)
}

/// For a linked work tree (`.git` is a file `gitdir: <main>/.git/worktrees/<name>`), its checkout.
fn main_checkout(root: &Path) -> Option<PathBuf> {
    let meta = root.join(".git").symlink_metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    let text = read_capped(&root.join(".git"), 4096)?;
    let gitdir = String::from_utf8(text).ok()?;
    let gitdir = gitdir.trim().strip_prefix("gitdir:")?.trim();
    let main = Path::new(gitdir)
        .ancestors()
        .find(|a| a.file_name().is_some_and(|n| n == ".git"))?;
    main.parent().map(Path::to_path_buf)
}

fn count_topics(root: &Path) -> Option<usize> {
    let dir = root.join(INSIGHTS);
    if !dir.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let n = fs::read_dir(&dir)
        .ok()?
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter(|e| {
            e.path()
                .join("insight.json")
                .symlink_metadata()
                .is_ok_and(|m| m.is_file())
        })
        .count();
    Some(n)
}

fn read_capped(path: &Path, cap: u64) -> Option<Vec<u8>> {
    let f = fs::File::open(path).ok()?;
    if !f.metadata().ok()?.is_file() {
        return None;
    }
    let mut buf = Vec::new();
    f.take(cap + 1).read_to_end(&mut buf).ok()?;
    (buf.len() as u64 <= cap).then_some(buf)
}

fn claude_projects(home: &Path) -> Vec<PathBuf> {
    let Some(bytes) = read_capped(&home.join(".claude.json"), MAX_CLAUDE_JSON) else {
        return vec![];
    };
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return vec![];
    };
    v.get("projects")
        .and_then(|p| p.as_object())
        .map(|o| {
            o.keys()
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .collect()
        })
        .unwrap_or_default()
}

fn codex_projects(home: &Path) -> Vec<PathBuf> {
    let Some(bytes) = read_capped(&codex_dir(home).join("config.toml"), MAX_CODEX_TOML) else {
        return vec![];
    };
    String::from_utf8_lossy(&bytes)
        .lines()
        .filter_map(|l| {
            let rest = l.trim().strip_prefix("[projects.\"")?;
            let quoted = rest.strip_suffix("\"]")?;
            Some(quoted.replace("\\\"", "\"").replace("\\\\", "\\"))
        })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .collect()
}

fn antigravity_workspaces(home: &Path) -> Vec<PathBuf> {
    let db = home.join(".gemini/antigravity/conversation_summaries.db");
    let Some(bytes) = read_capped(&db, MAX_ANTIGRAVITY_DB) else {
        return vec![];
    };
    let mut out: Vec<PathBuf> = Vec::new();
    let needle = b"file:///";
    let mut at = 0;
    while let Some(i) = find(&bytes[at..], needle) {
        let start = at + i + needle.len() - 1; // keep the leading slash
        let end = bytes[start..]
            .iter()
            .position(|b| matches!(b, b'"' | b'\\' | b']' | b'\n' | b'\r' | b'\0') || *b < 0x20)
            .map_or(bytes.len(), |n| start + n)
            .min(start + 1024);
        if let Some(p) = decode_uri_path(&bytes[start..end])
            && !out.contains(&p)
        {
            out.push(p);
        }
        at = end.max(at + i + needle.len());
    }
    out
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// `%20` and friends; anything that is not valid UTF-8 afterwards is not a path we want.
fn decode_uri_path(raw: &[u8]) -> Option<PathBuf> {
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' {
            let hex = std::str::from_utf8(raw.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(raw[i]);
            i += 1;
        }
    }
    let s = String::from_utf8(out).ok()?;
    (s.len() > 1).then(|| PathBuf::from(s))
}

/// Codex's own directory: `CODEX_HOME`, else `~/.codex`.
pub fn codex_dir(home: &Path) -> PathBuf {
    std::env::var_os("CODEX_HOME").map_or_else(|| home.join(".codex"), PathBuf::from)
}

/// The directory a Codex thread runs in: its repository root when it is inside one. Read from the
/// `session_meta` line that opens the thread's rollout file. A thread has none before its first
/// message.
pub fn codex_thread_project(codex: &Path, thread: &str) -> Option<PathBuf> {
    if thread.is_empty() {
        return None;
    }
    let rollout = find_rollout(&codex.join("sessions"), &format!("-{thread}.jsonl"))?;
    let mut line = String::new();
    BufReader::new(fs::File::open(rollout).ok()?)
        .read_line(&mut line)
        .ok()?;
    let meta: serde_json::Value = serde_json::from_str(&line).ok()?;
    let cwd = PathBuf::from(meta["payload"]["cwd"].as_str()?);
    if !cwd.is_absolute() || !cwd.is_dir() {
        return None;
    }
    Some(repo_root(&cwd).unwrap_or(cwd))
}

/// Rollouts sit in `sessions/YYYY/MM/DD`; the newest folders are searched first.
fn find_rollout(dir: &Path, suffix: &str) -> Option<PathBuf> {
    let mut entries: Vec<fs::DirEntry> = fs::read_dir(dir).ok()?.flatten().collect();
    entries.sort_by_key(|e| std::cmp::Reverse(e.file_name()));
    entries.into_iter().find_map(|e| {
        if e.file_type().ok()?.is_dir() {
            find_rollout(&e.path(), suffix)
        } else {
            e.file_name().to_str()?.ends_with(suffix).then(|| e.path())
        }
    })
}

/// The editor's first existing selected root; the legacy mode may rank old topics first.
pub fn codex_selected_project(codex: &Path) -> Option<PathBuf> {
    codex_selected_project_mode(codex, crate::repo::legacy_insight_enabled())
}

fn codex_selected_project_mode(codex: &Path, legacy: bool) -> Option<PathBuf> {
    let st: serde_json::Value = serde_json::from_slice(&read_capped(
        &codex.join(".codex-global-state.json"),
        MAX_CODEX_STATE,
    )?)
    .ok()?;
    let projects = &st["local-projects"];
    let mut keys: Vec<&String> = st
        .as_object()?
        .keys()
        .filter(|k| k.starts_with("electron-owner-value:selected-project:"))
        .collect();
    keys.sort_by_key(|k| k.ends_with(":signed-out"));
    for k in keys {
        let Some(pid) = st[k.as_str()]["projectId"].as_str() else {
            continue;
        };
        let roots: Vec<PathBuf> = projects[pid]["rootPaths"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|r| r.as_str().map(PathBuf::from))
            .filter(|r| r.is_dir())
            .collect();
        let with_insights = legacy
            .then(|| roots.iter().find(|r| r.join(INSIGHTS).is_dir()))
            .flatten();
        if let Some(root) = with_insights.or_else(|| roots.first()) {
            return Some(root.clone());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(root: &Path, rel: &str, topics: &[&str]) -> PathBuf {
        let p = root.join(rel);
        fs::create_dir_all(p.join(".git")).unwrap();
        for t in topics {
            fs::create_dir_all(p.join(INSIGHTS).join(t)).unwrap();
            fs::write(p.join(INSIGHTS).join(t).join("insight.json"), "{}").unwrap();
        }
        p
    }

    #[test]
    fn nested_includes_parent_and_deep_children_without_following_links() {
        let (_temp, home) = fixture();
        let parent = repo(&home, "suite", &["one"]);
        let child = repo(&parent, "group/packages/child", &["one"]);
        repo(&parent, "node_modules/ignored", &["ignored"]);
        repo(&parent, "empty", &[]);
        #[cfg(unix)]
        std::os::unix::fs::symlink(&home, child.join("loop")).unwrap();
        assert_eq!(nested(&parent), (vec![parent, child], false));
    }

    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let d = tempfile::tempdir().unwrap();
        let home = d.path().canonicalize().unwrap().join("home");
        fs::create_dir_all(&home).unwrap();
        (d, home)
    }

    #[test]
    fn a_thread_project_is_the_repository_of_its_rollout_cwd() {
        let (_temp, home) = fixture();
        let root = repo(&home, "app", &[]);
        let sub = root.join("src");
        let loose = home.join("loose");
        fs::create_dir_all(&sub).unwrap();
        fs::create_dir_all(&loose).unwrap();
        let day = home.join("codex/sessions/2026/12/23");
        fs::create_dir_all(&day).unwrap();
        for (thread, cwd) in [("in-repo", &sub), ("no-repo", &loose)] {
            let meta = serde_json::json!({"type":"session_meta","payload":{"cwd":cwd}});
            fs::write(
                day.join(format!("rollout-t-{thread}.jsonl")),
                meta.to_string(),
            )
            .unwrap();
        }
        let codex = home.join("codex");
        assert_eq!(codex_thread_project(&codex, "in-repo"), Some(root));
        assert_eq!(codex_thread_project(&codex, "no-repo"), Some(loose));
        assert_eq!(codex_thread_project(&codex, "unknown"), None);
        assert_eq!(codex_thread_project(&codex, ""), None);
    }

    #[test]
    fn the_selected_codex_project_prefers_a_root_with_insights() {
        let (_temp, home) = fixture();
        let (a, b) = (home.join("a"), home.join("b"));
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(b.join(INSIGHTS)).unwrap();
        let st = serde_json::json!({
            "electron-owner-value:selected-project:signed-out": {"projectId": "p"},
            "local-projects": {"p": {"rootPaths": [a, home.join("gone"), b]}},
        });
        fs::write(home.join(".codex-global-state.json"), st.to_string()).unwrap();
        assert_eq!(codex_selected_project_mode(&home, true), Some(b.clone()));
        assert_eq!(codex_selected_project_mode(&home, false), Some(a.clone()));
        fs::remove_dir_all(b.join("docs")).unwrap();
        assert_eq!(codex_selected_project_mode(&home, true), Some(a));
    }

    #[test]
    fn collects_from_all_three_harnesses_and_ranks_topics_first() {
        let (d, home) = fixture();
        let code = d.path().canonicalize().unwrap().join("code");
        let a = repo(&code, "alpha", &["T1", "T2"]);
        let b = repo(&code, "beta", &[]);
        let c = repo(&code, "gamma", &[]);
        fs::create_dir_all(b.join(INSIGHTS)).unwrap();
        fs::write(
            home.join(".claude.json"),
            serde_json::json!({"projects": {a.to_str().unwrap(): {}, home.to_str().unwrap(): {}, "relative": {}}}).to_string(),
        )
        .unwrap();
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::write(
            home.join(".codex/config.toml"),
            format!(
                "model = \"x\"\n[projects.\"{}\"]\ntrust_level = \"trusted\"\n[projects.\"{}\"]\n",
                b.display(),
                a.display()
            ),
        )
        .unwrap();
        fs::create_dir_all(home.join(".gemini/antigravity")).unwrap();
        let mut db = b"SQLite format 3\0junk[\"file://".to_vec();
        db.extend_from_slice(c.to_str().unwrap().as_bytes());
        db.extend_from_slice(b"\",\"file:///nowhere/at/all\"] more file://");
        db.extend_from_slice(a.join("src/missing.rs").to_str().unwrap().as_bytes());
        fs::write(
            home.join(".gemini/antigravity/conversation_summaries.db"),
            db,
        )
        .unwrap();

        let v2 = discover_cached_mode(&home, true, false);
        assert_eq!(v2.len(), 3);
        assert!(v2.iter().all(|row| row.topics.is_none()));
        let rows = discover_cached_mode(&home, false, true);
        let got: Vec<_> = rows
            .iter()
            .map(|r| (r.name.as_str(), r.topics, r.sources.clone()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("alpha", Some(2), vec!["claude-code", "codex"]),
                ("beta", Some(0), vec!["codex"]),
                ("gamma", None, vec!["antigravity"]),
            ],
            "{rows:?}"
        );
    }

    #[test]
    fn a_linked_worktree_collapses_to_its_checkout_unless_it_has_topics_of_its_own() {
        let (d, home) = fixture();
        let code = d.path().canonicalize().unwrap().join("code");
        let main = repo(&code, "app", &["Main"]);
        let wt_plain = code.join("wt-plain");
        let wt_topics = code.join("wt-topics");
        for (wt, name) in [(&wt_plain, "plain"), (&wt_topics, "topics")] {
            fs::create_dir_all(wt).unwrap();
            let gitdir = main.join(".git/worktrees").join(name);
            fs::create_dir_all(&gitdir).unwrap();
            fs::write(wt.join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
        }
        fs::create_dir_all(wt_topics.join(INSIGHTS).join("Branch")).unwrap();
        fs::write(wt_topics.join(INSIGHTS).join("Branch/insight.json"), "{}").unwrap();
        fs::write(
            home.join(".claude.json"),
            serde_json::json!({"projects": {wt_plain.to_str().unwrap(): {}, wt_topics.to_str().unwrap(): {}}}).to_string(),
        )
        .unwrap();
        let rows = discover(&home);
        let got: Vec<_> = rows
            .iter()
            .map(|r| (r.name.as_str(), r.worktree, r.topics))
            .collect();
        assert_eq!(
            got,
            vec![("app", false, Some(1)), ("wt-topics", true, Some(1))],
            "{rows:?}"
        );
    }

    #[test]
    fn nothing_known_is_an_empty_list_not_an_error() {
        let (_d, home) = fixture();
        assert!(discover(&home).is_empty());
        fs::write(home.join(".claude.json"), "{ broken").unwrap();
        assert!(discover(&home).is_empty());
    }

    #[test]
    fn percent_escapes_in_a_workspace_uri_are_decoded() {
        assert_eq!(
            decode_uri_path(b"/a/b%20c").unwrap(),
            PathBuf::from("/a/b c")
        );
        assert!(decode_uri_path(b"/a/%ZZ").is_none());
        assert!(decode_uri_path(b"/a/%").is_none());
    }
}
