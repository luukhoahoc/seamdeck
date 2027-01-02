//! Is a merged change really in a branch? Read-only: git objects in, counts out.
//!
//! A tracker says a change was merged; only the branch content says it shipped. A commit that is an
//! ancestor of the branch is in, unless a later commit there says it reverts it: then the content
//! decides, as it does for everything else. Otherwise (cherry-picks, squashes, hand-made release branches) the
//! change is compared line by line: a line it added must be in the branch, a line it removed must be
//! gone. Lines the source branch itself no longer agrees with were rewritten later and are not
//! counted, so a later rewrite does not read as a missing change. Files without comparable lines
//! (images, symlinks, short files) are compared whole. What cannot be compared is never called "in".

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde::Serialize;

use crate::repo::{git, git_bytes};

pub const MAX_COMMITS: usize = 200;
const MAX_DIFF_BYTES: u64 = 32 * 1024 * 1024;
/// Per change, and each worker holds one.
const MAX_BLOBS_BYTES: u64 = 128 * 1024 * 1024;
const WORKERS: usize = 4;
/// Files listed per change; the counts always cover all of them.
const MAX_FILES: usize = 20;
/// Shorter lines (`}`, `return x;`) appear everywhere and prove nothing.
const MIN_LINE: usize = 13;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// Every comparable line is in the branch, or the commit is part of its history and not reverted.
    In,
    Partial,
    Absent,
    /// Only tests, docs or generated files: nothing that changes behaviour.
    Skipped,
    /// Found, but rewritten later or with nothing to compare: the branch content cannot answer.
    Unclear,
    /// This checkout does not have the commit: fetch first.
    Unknown,
}

#[derive(Debug, Serialize)]
pub struct FileGap {
    pub path: String,
    pub checked: usize,
    pub missing: usize,
}

#[derive(Debug, Serialize)]
pub struct Change {
    pub commit: String,
    pub status: Status,
    /// The commit itself is in the branch's history.
    pub ancestor: bool,
    /// A later commit in the target undid this change, and some of it is still gone.
    pub reverted: bool,
    /// A commit only the target has names this change: someone meant to ship it.
    pub picked: bool,
    pub checked: usize,
    pub missing: usize,
    /// Files with something missing, worst first.
    pub files: Vec<FileGap>,
    pub more_files: usize,
}

#[derive(Debug, Serialize)]
pub struct Tip {
    pub name: String,
    pub sha: String,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub target: Tip,
    pub source: Tip,
    /// Unix seconds of the last `git fetch` in this checkout, if there was one.
    pub fetched_at: Option<u64>,
    pub changes: Vec<Change>,
}

/// One file of a change: significant lines it added and removed.
#[derive(Default)]
struct Patch {
    added: HashSet<String>,
    removed: HashSet<String>,
}

fn significant(line: &str) -> Option<&str> {
    let line = line.trim();
    (line.chars().count() >= MIN_LINE).then_some(line)
}

/// Tests, docs and generated files do not decide whether behaviour shipped.
fn counted(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let mut parts: Vec<&str> = lower.split('/').collect();
    let name = parts.pop().unwrap_or_default();
    if parts.iter().any(|p| {
        matches!(
            *p,
            "test" | "tests" | "__tests__" | "__snapshots__" | "docs" | "fixtures" | "e2e"
        )
    }) {
        return false;
    }
    let skip_name = [".test.", ".spec.", "_test.", ".snap", ".lock", "-lock."]
        .iter()
        .any(|s| name.contains(s));
    !skip_name && !name.ends_with(".md") && name != "go.sum"
}

fn valid_ref(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.starts_with(['-', '/', '.'])
        && !name.contains("..")
        && !name.contains("@{")
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || "/._-+#@".contains(c))
}

fn valid_commit(sha: &str) -> bool {
    (7..=64).contains(&sha.len()) && sha.bytes().all(|b| b.is_ascii_hexdigit())
}

fn commit_of(root: &Path, name: &str) -> Option<String> {
    git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            &format!("{name}^{{commit}}"),
        ],
    )
    .map(|s| s.trim().to_owned())
    .filter(|s| !s.is_empty())
}

/// A branch by its plain name means the remote's copy: that is what ships. Then local, then a tag.
fn tip(root: &Path, name: &str) -> Result<Tip, String> {
    if !valid_ref(name) {
        return Err(format!("{name:?} is not a branch or tag name"));
    }
    for full in [
        format!("refs/remotes/origin/{name}"),
        format!("refs/remotes/{name}"),
        format!("refs/heads/{name}"),
        format!("refs/tags/{name}"),
    ] {
        if let Some(sha) = commit_of(root, &full) {
            let name = full
                .trim_start_matches("refs/remotes/")
                .trim_start_matches("refs/heads/")
                .trim_start_matches("refs/tags/")
                .to_owned();
            return Ok(Tip { name, sha });
        }
    }
    if git(root, &["rev-parse", "--git-dir"]).is_none() {
        return Err("git is not available, or this folder is not a git checkout".into());
    }
    Err(format!("no branch or tag named {name:?} in this checkout"))
}

fn hunk_len(part: &str) -> Option<usize> {
    match part.get(1..)?.split_once(',') {
        Some((_, n)) => n.parse().ok(),
        None => Some(1),
    }
}

/// A path as git prints it: quoted, with C escapes, when it holds a quote or a control character.
fn unquote(path: &str) -> String {
    let Some(inner) = path.strip_prefix('"').and_then(|p| p.strip_suffix('"')) else {
        return path.to_owned();
    };
    let mut out = Vec::new();
    let mut bytes = inner.bytes().peekable();
    while let Some(b) = bytes.next() {
        if b != b'\\' {
            out.push(b);
            continue;
        }
        match bytes.next() {
            Some(b'n') => out.push(b'\n'),
            Some(b't') => out.push(b'\t'),
            Some(b'r') => out.push(b'\r'),
            Some(b'a') => out.push(7),
            Some(b'b') => out.push(8),
            Some(b'v') => out.push(11),
            Some(b'f') => out.push(12),
            Some(d @ b'0'..=b'7') => {
                let mut n = u32::from(d - b'0');
                for _ in 0..2 {
                    if let Some(d) = bytes.next_if(|d| (b'0'..=b'7').contains(d)) {
                        n = n * 8 + u32::from(d - b'0');
                    }
                }
                out.push(n as u8);
            }
            Some(other) => out.push(other),
            None => {}
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// One file of a change as git lists it, whatever its content.
struct Entry {
    path: String,
    /// Blob before and after; `None` where the file does not exist.
    old: Option<String>,
    new: Option<String>,
    binary: bool,
}

/// Parse `git show --raw --numstat -z --no-abbrev`, keeping the files that count.
fn parse_entries(text: &str) -> Vec<Entry> {
    let id = |s: &str| (!s.bytes().all(|b| b == b'0')).then(|| s.to_owned());
    let mut out: Vec<Entry> = Vec::new();
    let mut fields = text.split('\0').map(|f| f.trim_start_matches('\n'));
    while let Some(field) = fields.next() {
        if let Some(raw) = field.strip_prefix(':') {
            let parts: Vec<&str> = raw.split(' ').collect();
            let (Some(path), [_, _, old, new, ..]) = (fields.next(), parts.as_slice()) else {
                break;
            };
            out.push(Entry {
                path: path.to_owned(),
                old: id(old),
                new: id(new),
                binary: false,
            });
        } else if let Some(path) = field.strip_prefix("-\t-\t")
            && let Some(e) = out.iter_mut().find(|e| e.path == path)
        {
            e.binary = true;
        }
    }
    out.retain(|e| counted(&e.path));
    out
}

/// Parse `git show -U0`. Hunk headers give the line counts, so content that looks like a header
/// (`+++ b/x` inside a patch file) is never mistaken for one.
fn parse_patch(text: &str) -> BTreeMap<String, Patch> {
    let mut out: BTreeMap<String, Patch> = BTreeMap::new();
    let (mut old, mut path) = (String::new(), String::new());
    let mut lines = text.split('\n');
    while let Some(line) = lines.next() {
        if line.starts_with("diff --git ") {
            path.clear();
            old.clear();
        } else if let Some(p) = line.strip_prefix("--- ") {
            old = unquote(p.trim_end())
                .strip_prefix("a/")
                .unwrap_or("")
                .to_owned();
        } else if let Some(p) = line.strip_prefix("+++ ") {
            path = unquote(p.trim_end())
                .strip_prefix("b/")
                .unwrap_or(&old)
                .to_owned();
        } else if line.starts_with("@@ ") {
            let mut parts = line.split(' ').skip(1);
            let mut left = parts.next().and_then(hunk_len).unwrap_or(0)
                + parts.next().and_then(hunk_len).unwrap_or(0);
            let keep = !path.is_empty() && counted(&path);
            while left > 0 {
                let Some(body) = lines.next() else { break };
                if body.starts_with('\\') {
                    continue;
                }
                left -= 1;
                if !keep {
                    continue;
                }
                if let Some(l) = body.strip_prefix('+').and_then(significant) {
                    let p = out.entry(path.clone()).or_default();
                    p.added.insert(l.to_owned());
                } else if let Some(l) = body.strip_prefix('-').and_then(significant) {
                    let p = out.entry(path.clone()).or_default();
                    p.removed.insert(l.to_owned());
                }
            }
        }
    }
    out
}

/// A change: every file that counts, and the significant lines of those that have any.
struct Diff {
    entries: Vec<Entry>,
    patch: BTreeMap<String, Patch>,
}

fn diff_of(root: &Path, sha: &str) -> Option<Diff> {
    let show = |format: &[&str]| {
        let mut args = vec![
            "-c",
            "core.quotePath=false",
            "show",
            "--first-parent",
            "-m",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--format=",
        ];
        args.extend(format);
        args.push(sha);
        git_bytes(root, &args, MAX_DIFF_BYTES).map(|b| String::from_utf8_lossy(&b).into_owned())
    };
    Some(Diff {
        entries: parse_entries(&show(&["--raw", "--numstat", "-z", "--no-abbrev"])?),
        patch: parse_patch(&show(&["-U0"])?),
    })
}

/// At the edge of a shallow clone git shows a commit as if it added every file. The raw object still
/// names the parent that is not here.
fn cut_off(root: &Path, sha: &str) -> bool {
    commit_of(root, &format!("{sha}^1")).is_none()
        && git(root, &["cat-file", "commit", sha]).is_some_and(|c| {
            c.lines()
                .take_while(|l| !l.is_empty())
                .any(|l| l.starts_with("parent "))
        })
}

/// Files of the change that the target keeps under another name: path in the change → path there.
fn moved_in(root: &Path, sha: &str, target: &str) -> HashMap<String, String> {
    let text = git_bytes(
        root,
        &[
            "diff",
            "--name-status",
            "-z",
            "-M",
            "--diff-filter=R",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            sha,
            target,
            "--",
        ],
        MAX_DIFF_BYTES,
    )
    .unwrap_or_default();
    let text = String::from_utf8_lossy(&text);
    let mut fields = text.split('\0');
    let mut out = HashMap::new();
    while let (Some(_), Some(from), Some(to)) = (fields.next(), fields.next(), fields.next()) {
        out.insert(from.to_owned(), to.to_owned());
    }
    out
}

type Specs = BTreeSet<(String, String)>;
struct Blob {
    id: String,
    lines: HashSet<String>,
}
type Lines = HashMap<(String, String), Blob>;

/// Significant lines of each `(revision, path)`, read by one `git cat-file`. A path that is not
/// there has no lines.
fn lines_at(root: &Path, specs: &Specs) -> Result<Lines, String> {
    if specs.is_empty() {
        return Ok(Lines::new());
    }
    let fail = || "could not read the branch content".to_owned();
    let mut child = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["--no-pager", "cat-file", "--batch"])
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| fail())?;
    let mut input = child.stdin.take().expect("piped stdin");
    let request: String = specs.iter().map(|(r, p)| format!("{r}:{p}\n")).collect();
    // Write from a thread: git answers while it reads, and both pipes are finite.
    let writer = std::thread::spawn(move || input.write_all(request.as_bytes()));
    let read = read_blobs(
        &mut BufReader::new(child.stdout.take().expect("piped stdout")),
        specs,
    );
    if read.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    let _ = writer.join();
    read
}

/// One blob at a time, so memory holds the lines of the changed files and not their history.
fn read_blobs(from: &mut impl BufRead, specs: &Specs) -> Result<Lines, String> {
    let fail = |_| "could not read the branch content".to_owned();
    let mut out = Lines::new();
    let mut total = 0;
    for spec in specs {
        let mut head = Vec::new();
        from.read_until(b'\n', &mut head).map_err(fail)?;
        let head = String::from_utf8_lossy(&head);
        let head = head.trim_end();
        if head.ends_with(" missing") || head.ends_with(" submodule") {
            continue;
        }
        let size: u64 = head
            .rsplit(' ')
            .next()
            .and_then(|n| n.parse().ok())
            .ok_or("could not read the branch content")?;
        total += size;
        if total > MAX_BLOBS_BYTES {
            return Err("the changed files are too large to compare".into());
        }
        let mut body = vec![0; size as usize + 1];
        from.read_exact(&mut body).map_err(fail)?;
        out.insert(
            spec.clone(),
            Blob {
                id: head.split(' ').next().unwrap_or_default().to_owned(),
                lines: String::from_utf8_lossy(&body)
                    .lines()
                    .filter_map(significant)
                    .map(str::to_owned)
                    .collect(),
            },
        );
    }
    Ok(out)
}

/// The revisions a change is read at. `base` is where target and source parted, if they share one.
struct Revs<'a> {
    before: &'a str,
    after: &'a str,
    target: &'a str,
    source: &'a str,
    base: &'a str,
    /// Names the target uses for files of this change, where they differ.
    moved: HashMap<String, String>,
}

/// A file with no comparable lines, as a whole: `(checked, missing)`, or nothing when it cannot tell.
fn whole_file(e: &Entry, blob: impl Fn(&str) -> Option<String>, revs: &Revs) -> (usize, usize) {
    let (target, source) = (blob(revs.target), blob(revs.source));
    match &e.new {
        // Gone from both: shipped only if the target ever had it.
        None if target.is_none() => (usize::from(blob(revs.base).is_some()), 0),
        None => {
            let missing = usize::from(source.is_none());
            (missing, missing)
        }
        // Only the mode changed: content says nothing.
        new if *new == e.old => (0, 0),
        new if target == *new => (1, 0),
        new if source == *new && (e.binary || target.is_none()) => (1, 1),
        _ => (0, 0),
    }
}

/// Only what the change itself brought is evidence:
/// - a line the file already had, or one the change moved, was there without it;
/// - a removed line still in the target is missing work. One the target lacks may never have
///   reached it, so it speaks only for a change that adds nothing, and only if the target had it.
fn compare(commit: &str, diff: &Diff, lines: &Lines, revs: &Revs) -> Change {
    let none = HashSet::new();
    let blob = |rev: &str, path: &str| {
        let there = revs.moved.get(path).filter(|_| rev == revs.target);
        lines.get(&(rev.to_owned(), there.map_or(path, |p| p).to_owned()))
    };
    let at = |rev: &str, path: &str| blob(rev, path).map_or(&none, |b| &b.lines);
    // Per file: added lines, those missing, removed lines the target had, those still there.
    let mut rows: Vec<(&String, [usize; 4])> = Vec::new();
    for (path, p) in &diff.patch {
        let (b, t, s) = (
            at(revs.before, path),
            at(revs.target, path),
            at(revs.source, path),
        );
        let (base, after) = (at(revs.base, path), at(revs.after, path));
        let added = p.added.iter().filter(|l| s.contains(*l) && !b.contains(*l));
        let removed = p
            .removed
            .iter()
            // One copy went and another stayed: seeing the line later proves nothing.
            .filter(|l| !after.contains(*l) && !s.contains(*l))
            .filter(|l| t.contains(*l) || base.contains(*l));
        let mut n = [0; 4];
        for l in added {
            n[0] += 1;
            n[1] += usize::from(!t.contains(l));
        }
        for l in removed {
            n[2] += 1;
            n[3] += usize::from(t.contains(l));
        }
        rows.push((path, n));
    }
    let adds = rows.iter().any(|(_, n)| n[0] > 0);
    let by_line = rows
        .into_iter()
        .map(|(path, [added, lost, removed, kept])| {
            (path, added + if adds { kept } else { removed }, lost + kept)
        });
    let whole = diff
        .entries
        .iter()
        .filter(|e| !diff.patch.contains_key(&e.path))
        .map(|e| {
            let (c, m) = whole_file(e, |rev| blob(rev, &e.path).map(|b| b.id.clone()), revs);
            (&e.path, c, m)
        });
    let (mut checked, mut missing, mut files) = (0, 0, Vec::new());
    for (path, c, m) in by_line.chain(whole) {
        checked += c;
        missing += m;
        if m > 0 {
            files.push(FileGap {
                path: path.clone(),
                checked: c,
                missing: m,
            });
        }
    }
    files.sort_by(|a, b| b.missing.cmp(&a.missing).then_with(|| a.path.cmp(&b.path)));
    let more_files = files.len().saturating_sub(MAX_FILES);
    files.truncate(MAX_FILES);
    Change {
        commit: commit.to_owned(),
        status: match (checked, missing) {
            (0, _) if diff.entries.is_empty() => Status::Skipped,
            (0, _) => Status::Unclear,
            (_, 0) => Status::In,
            (c, m) if c == m => Status::Absent,
            _ => Status::Partial,
        },
        ancestor: false,
        reverted: false,
        picked: false,
        checked,
        missing,
        files,
        more_files,
    }
}

fn plain(commit: &str, status: Status, ancestor: bool) -> Change {
    Change {
        commit: commit.to_owned(),
        status,
        ancestor,
        reverted: false,
        picked: false,
        checked: 0,
        missing: 0,
        files: vec![],
        more_files: 0,
    }
}

/// Messages of the commits only the target has: picks, squashes and release notes name what they carry.
fn target_only_messages(root: &Path, target: &str, source: &str) -> String {
    let range = format!("{source}..{target}");
    git(
        root,
        &["log", "--max-count=2000", "--format=%B%x00", &range, "--"],
    )
    .unwrap_or_default()
}

/// `group/app!12` → `!12`.
fn request_number(text: &str) -> Option<String> {
    let digits = text.rsplit_once('!')?.1.chars();
    let n: String = digits.take_while(char::is_ascii_digit).collect();
    (!n.is_empty()).then(|| format!("!{n}"))
}

/// The request a merge commit says it came from.
fn request_of(message: &str) -> Option<String> {
    let mut lines = message.lines().rev();
    lines.find_map(|l| request_number(l.strip_prefix("See merge request ")?))
}

/// Is a change named there: by its id (`cherry picked from commit`), its request number, or its title?
fn named_in(root: &Path, sha: &str, messages: &str) -> bool {
    if messages.contains(sha) {
        return true;
    }
    let own = git(root, &["log", "-1", "--format=%B", sha]).unwrap_or_default();
    if let Some(request) = request_of(&own) {
        return messages
            .match_indices(&request)
            .any(|(at, m)| !messages[at + m.len()..].starts_with(|c: char| c.is_ascii_digit()));
    }
    let title = own.lines().next().unwrap_or_default().trim();
    title.chars().count() >= MIN_LINE && messages.lines().any(|l| l.trim() == title)
}

/// A commit that says it undoes another, and what it names: whole commits (a merge with everything
/// it brought) or a request number.
struct Revert {
    sha: String,
    commits: HashSet<String>,
    request: Option<String>,
}

/// `sha` and, for a merge, every commit it brought in.
fn brought_by(root: &Path, sha: &str) -> HashSet<String> {
    git(root, &["rev-list", &format!("{sha}^1..{sha}"), "--"])
        .map(|s| s.lines().map(str::to_owned).collect())
        .filter(|s: &HashSet<String>| !s.is_empty())
        .unwrap_or_else(|| HashSet::from([sha.to_owned()]))
}

/// The reverts in the target's history that still stand: one that was itself reverted undoes nothing.
fn standing_reverts(root: &Path, target: &str) -> Vec<Revert> {
    let log = git(
        root,
        &[
            "log",
            "--topo-order",
            "--grep=^This reverts ",
            "--format=%H%n%B%x00",
            target,
            "--",
        ],
    )
    .unwrap_or_default();
    let mut standing: Vec<Revert> = Vec::new();
    // Newest first, so what undoes a revert is known before the revert itself.
    for entry in log.split('\0') {
        let mut lines = entry.trim_start().lines();
        let Some(sha) = lines.next() else { continue };
        if is_undone(root, sha, &standing) {
            continue;
        }
        for line in lines {
            let word = |prefix: &str| {
                let rest = line.trim().strip_prefix(prefix)?;
                rest.split_whitespace().next()
            };
            let commits = word("This reverts commit ")
                .map(|w| w.trim_end_matches(|c: char| !c.is_ascii_hexdigit()))
                .filter(|w| valid_commit(w))
                .and_then(|w| commit_of(root, w))
                .map(|undone| brought_by(root, &undone))
                .unwrap_or_default();
            let request = word("This reverts merge request ").and_then(request_number);
            if !commits.is_empty() || request.is_some() {
                standing.push(Revert {
                    sha: sha.to_owned(),
                    commits,
                    request,
                });
            }
        }
    }
    standing
}

fn is_undone(root: &Path, sha: &str, reverts: &[Revert]) -> bool {
    if reverts.is_empty() {
        return false;
    }
    let own = brought_by(root, sha);
    let request = request_of(&git(root, &["log", "-1", "--format=%B", sha]).unwrap_or_default());
    reverts.iter().any(|r| {
        // A revert the change itself carries is part of what it shipped.
        !own.contains(&r.sha)
            && (r.commits.contains(sha)
                || !own.is_disjoint(&r.commits)
                || (request.is_some() && r.request == request))
    })
}

/// When the remote branches were last read: a fetch here, a fetch in the main checkout of a linked
/// worktree (they share branches, not `FETCH_HEAD`), or the clone itself.
fn fetched_at(root: &Path) -> Option<u64> {
    let dir = |what: &str| {
        git(root, &["rev-parse", "--path-format=absolute", what])
            .map(|d| PathBuf::from(d.trim_end_matches('\n')))
    };
    let (own, shared) = (dir("--git-dir")?, dir("--git-common-dir")?);
    [
        own.join("FETCH_HEAD"),
        shared.join("FETCH_HEAD"),
        shared.join("logs/refs/remotes/origin/HEAD"),
    ]
    .iter()
    .filter_map(|p| {
        let at = std::fs::metadata(p).ok()?.modified().ok()?;
        Some(at.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs())
    })
    .max()
}

/// The files of one change at every revision it is compared at.
fn read_change<'a>(root: &Path, d: &Diff, mut revs: Revs<'a>) -> Result<(Lines, Revs<'a>), String> {
    let mut specs = Specs::new();
    // The reader takes one name per line, so a path with a line break stays unread: cannot tell.
    for e in d.entries.iter().filter(|e| !e.path.contains('\n')) {
        for rev in [revs.before, revs.after, revs.target, revs.source, revs.base] {
            if !rev.is_empty() {
                specs.insert((rev.to_owned(), e.path.clone()));
            }
        }
    }
    let mut lines = lines_at(root, &specs)?;
    // A file the change left in place but the target lacks may have another name there.
    let lost: HashSet<&str> = d
        .entries
        .iter()
        .filter(|e| e.new.is_some())
        .map(|e| &*e.path)
        .filter(|p| !lines.contains_key(&(revs.target.to_owned(), (*p).to_owned())))
        .collect();
    if !lost.is_empty() {
        revs.moved = moved_in(root, revs.after, revs.target);
        revs.moved
            .retain(|from, to| lost.contains(&**from) && !to.contains('\n'));
        let there = revs.moved.values();
        let there: Specs = there.map(|p| (revs.target.to_owned(), p.clone())).collect();
        lines.extend(lines_at(root, &there)?);
    }
    Ok((lines, revs))
}

/// How much of each commit is in `target`. `source` is the branch the changes were merged into.
pub fn check(
    root: &Path,
    target: &str,
    source: &str,
    commits: &[String],
) -> Result<Report, String> {
    if commits.len() > MAX_COMMITS {
        return Err(format!("check at most {MAX_COMMITS} commits at a time"));
    }
    if let Some(bad) = commits.iter().find(|c| !valid_commit(c)) {
        return Err(format!("{bad:?} is not a commit id"));
    }
    let (target, source) = (tip(root, target)?, tip(root, source)?);
    let base = git(root, &["merge-base", &target.sha, &source.sha])
        .map(|b| b.trim().to_owned())
        .unwrap_or_default();
    let messages = target_only_messages(root, &target.sha, &source.sha);
    let reverts = standing_reverts(root, &target.sha);
    let one = |commit: &String| -> Change {
        let Some(sha) = commit_of(root, commit) else {
            return plain(commit, Status::Unknown, false);
        };
        let ancestor = git(root, &["merge-base", "--is-ancestor", &sha, &target.sha]).is_some();
        let undone = is_undone(root, &sha, &reverts);
        if ancestor && !undone {
            return plain(commit, Status::In, true);
        }
        let before = format!("{sha}^1");
        // The target had all of an undone change, so what the source says now does not matter.
        let (source, base) = if undone {
            (&*sha, &*before)
        } else {
            (&*source.sha, &*base)
        };
        let revs = Revs {
            before: &before,
            after: &sha,
            target: &target.sha,
            source,
            base,
            moved: HashMap::new(),
        };
        // One change too large to read leaves the others answered.
        let mut change = diff_of(root, &sha)
            .filter(|_| !cut_off(root, &sha))
            .and_then(|d| {
                let (lines, revs) = read_change(root, &d, revs).ok()?;
                Some(compare(commit, &d, &lines, &revs))
            })
            .unwrap_or_else(|| plain(commit, Status::Unclear, false));
        change.ancestor = ancestor;
        change.reverted = undone && !matches!(change.status, Status::In | Status::Skipped);
        change.picked = named_in(root, &sha, &messages);
        change
    };
    // Changes do not depend on each other. Few at a time: this runs beside the user's own work.
    let next = AtomicUsize::new(0);
    let mut changes: Vec<(usize, Change)> = std::thread::scope(|s| {
        let work = || {
            let mut mine = Vec::new();
            while let Some((i, c)) = {
                let i = next.fetch_add(1, Ordering::Relaxed);
                commits.get(i).map(|c| (i, c))
            } {
                mine.push((i, one(c)));
            }
            mine
        };
        let all: Vec<_> = (0..WORKERS.min(commits.len()))
            .map(|_| s.spawn(work))
            .collect();
        all.into_iter()
            .flat_map(|w| w.join().expect("a comparison does not panic"))
            .collect()
    });
    changes.sort_by_key(|(i, _)| *i);
    let changes = changes.into_iter().map(|(_, c)| c).collect();
    Ok(Report {
        target,
        source,
        fetched_at: fetched_at(root),
        changes,
    })
}

#[derive(Debug, Serialize)]
pub struct Tag {
    pub name: String,
    /// Unix seconds: when the tag was made (annotated) or its commit was.
    pub at: u64,
}

#[derive(Debug, Serialize)]
pub struct Repo {
    /// Tracker host and project path of `origin`, never its user or password.
    pub host: Option<String>,
    pub path: Option<String>,
    /// Remote branches, latest commit first.
    pub branches: Vec<String>,
    /// Tags, newest first.
    pub tags: Vec<Tag>,
    pub fetched_at: Option<u64>,
}

/// `git@host:group/app.git`, `ssh://git@host:22/group/app`, `https://user:token@host/group/app.git`.
fn remote_place(url: &str) -> Option<(String, String)> {
    let url = url.trim();
    let (authority, path) = match url.split_once("://") {
        Some(("https" | "http" | "ssh" | "git", rest)) => rest.split_once('/')?,
        Some(_) => return None,
        None => url.split_once(':')?,
    };
    let host = authority.rsplit('@').next()?;
    // An ssh port says nothing about the web host; a web port is part of it.
    let host = if url.starts_with("http") {
        host
    } else {
        host.split(':').next()?
    };
    let path = path.split(['?', '#']).next()?.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    (!host.is_empty() && path.contains('/')).then(|| (host.to_lowercase(), path.to_owned()))
}

/// What a page needs to offer a comparison: the tracker project behind this checkout and its names.
pub fn repo(root: &Path) -> Repo {
    let names = |sort: &str, format: &str, pattern: &str| -> Vec<String> {
        git(
            root,
            &["for-each-ref", "--count=200", sort, format, pattern],
        )
        .map(|s| {
            s.lines()
                .filter(|l| !l.is_empty() && *l != "HEAD")
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
    };
    let place = git(root, &["remote", "get-url", "origin"]).and_then(|u| remote_place(&u));
    let (host, path) = place.unzip();
    Repo {
        host,
        path,
        branches: names(
            "--sort=-committerdate",
            "--format=%(refname:lstrip=3)",
            "refs/remotes/origin",
        ),
        tags: names(
            "--sort=-creatordate",
            "--format=%(creatordate:unix) %(refname:lstrip=2)",
            "refs/tags",
        )
        .iter()
        .filter_map(|l| {
            let (at, name) = l.split_once(' ')?;
            Some(Tag {
                name: name.to_owned(),
                at: at.parse().ok()?,
            })
        })
        .collect(),
        fetched_at: fetched_at(root),
    }
}

/// The report as text, problems first.
pub fn summary(report: &Report) -> String {
    let mut rows: Vec<&Change> = report.changes.iter().collect();
    rows.sort_by_key(|c| match c.status {
        Status::Absent => 0,
        Status::Partial => 1,
        Status::Unknown => 2,
        Status::Unclear => 3,
        Status::Skipped => 4,
        Status::In => 5,
    });
    let mut out = format!(
        "{} at {}\n",
        report.target.name,
        &report.target.sha[..report.target.sha.len().min(9)]
    );
    for c in rows {
        let word = match c.status {
            Status::In => "in the branch",
            Status::Partial => "partly in the branch",
            Status::Absent => "not in the branch",
            Status::Skipped => "only tests or docs",
            Status::Unclear => "rewritten later or nothing to compare, cannot tell",
            Status::Unknown => "not in this checkout, run git fetch",
        };
        out += &format!("{}  {word}", &c.commit[..c.commit.len().min(9)]);
        if c.missing > 0 {
            out += &format!(", {} of {} lines missing", c.missing, c.checked);
        }
        if c.reverted {
            out += ", reverted there";
        }
        if c.picked {
            out += ", named in its history";
        }
        out.push('\n');
        for f in &c.files {
            out += &format!("    {}/{}  {}\n", f.missing, f.checked, f.path);
        }
        if c.more_files > 0 {
            out += &format!("    and {} more files\n", c.more_files);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn run(root: &Path, args: &[&str]) -> String {
        let mut all = vec!["-c", "user.name=t", "-c", "user.email=t@t"];
        all.extend_from_slice(args);
        git(root, &all).unwrap_or_else(|| panic!("git {args:?}"))
    }

    fn write(root: &Path, path: &str, text: &str) {
        let p = root.join(path);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    fn commit(root: &Path, message: &str) -> String {
        run(root, &["add", "-A"]);
        run(root, &["commit", "-qm", message]);
        run(root, &["rev-parse", "HEAD"]).trim().to_owned()
    }

    const BASE: &str = "fn first() -> usize { 1 }\nfn second() -> usize { 2 }\n";

    /// `main` is the release; the test leaves `develop` checked out.
    fn repo(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("sd-release-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        run(&root, &["init", "-q", "-b", "main"]);
        write(&root, "src/a.rs", BASE);
        commit(&root, "base");
        run(&root, &["checkout", "-qb", "develop"]);
        root
    }

    fn one(root: &Path, sha: &str) -> Change {
        check(root, "main", "develop", &[sha.to_owned()])
            .unwrap()
            .changes
            .remove(0)
    }

    #[test]
    fn merged_history_is_in() {
        let root = repo("ancestor");
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn third() -> usize {{ 3 }}\n"),
        );
        let sha = commit(&root, "feat");
        run(&root, &["checkout", "-q", "main"]);
        run(&root, &["merge", "-q", "--no-ff", "-m", "m", "develop"]);
        let c = one(&root, &sha);
        assert_eq!((c.status, c.ancestor), (Status::In, true));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_change_reverted_in_the_release_is_not_in() {
        let root = repo("reverted");
        let three = format!("{BASE}fn third() -> usize {{ 3 }}\n");
        write(&root, "src/a.rs", &three);
        let inner = commit(&root, "feat: third");
        run(&root, &["checkout", "-q", "main"]);
        run(
            &root,
            &[
                "merge",
                "-q",
                "--no-ff",
                "-m",
                "Merge third\n\nSee merge request group/app!12",
                "develop",
            ],
        );
        let merge = run(&root, &["rev-parse", "HEAD"]).trim().to_owned();
        let state = |sha: &str| {
            let c = one(&root, sha);
            (c.status, c.ancestor, c.reverted, c.missing)
        };
        assert_eq!(state(&merge), (Status::In, true, false, 0));

        // Another request's number starts the same way.
        write(&root, "src/b.rs", "fn unrelated() -> usize { 4 }\n");
        commit(&root, "Revert other\n\nThis reverts merge request !123");
        assert_eq!(state(&merge), (Status::In, true, false, 0));

        // Undone by the inner commit's id: the merge that brought it is undone as well.
        run(&root, &["revert", "--no-edit", &inner]);
        let revert = run(&root, &["rev-parse", "HEAD"]).trim().to_owned();
        assert_eq!(state(&inner), (Status::Absent, true, true, 1));
        assert_eq!(state(&merge), (Status::Absent, true, true, 1));

        // The source dropping it too does not turn the answer into "cannot tell".
        run(&root, &["checkout", "-q", "develop"]);
        run(&root, &["merge", "-q", "main"]);
        assert_eq!(state(&merge), (Status::Absent, true, true, 1));

        // Reverting the revert brings it back; a later rewrite does not undo it again.
        run(&root, &["checkout", "-q", "main"]);
        run(&root, &["revert", "--no-edit", &revert]);
        assert_eq!(state(&merge), (Status::In, true, false, 0));
        write(&root, "src/a.rs", &three.replace("{ 3 }", "{ 30 }"));
        commit(&root, "fix: third");
        assert_eq!(state(&merge), (Status::In, true, false, 0));

        // Undone by request number, then written again by hand: the content decides.
        write(&root, "src/a.rs", BASE);
        commit(&root, "Revert third\n\nThis reverts merge request !12");
        assert_eq!(state(&merge), (Status::Absent, true, true, 1));
        write(&root, "src/a.rs", &three);
        commit(&root, "third, again");
        assert_eq!(state(&merge), (Status::In, true, false, 0));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_revert_counts_when_the_target_had_only_a_copy_of_the_change() {
        let root = repo("reverted-copy");
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn third() -> usize {{ 3 }}\n"),
        );
        let sha = commit(&root, "feat: third");
        write(&root, "src/a.rs", BASE);
        commit(&root, "drop it here too");
        run(&root, &["checkout", "-q", "main"]);
        write(&root, "src/b.rs", "fn unrelated() -> usize { 4 }\n");
        commit(&root, "main moves");
        run(&root, &["cherry-pick", &sha]);
        write(&root, "src/a.rs", BASE);
        commit(
            &root,
            &format!("Revert third\n\nThis reverts commit {sha}."),
        );
        let c = one(&root, &sha);
        assert_eq!(
            (c.status, c.ancestor, c.reverted, c.missing),
            (Status::Absent, false, true, 1)
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_revert_inside_the_change_itself_undoes_nothing_there() {
        let root = repo("inner-revert");
        write(&root, "src/b.rs", "fn attempt() -> usize { 5 }\n");
        commit(&root, "feat: attempt");
        run(&root, &["revert", "--no-edit", "HEAD"]);
        write(&root, "src/c.rs", "fn shipped() -> usize { 6 }\n");
        commit(&root, "feat: shipped");
        run(&root, &["checkout", "-q", "main"]);
        run(&root, &["merge", "-q", "--no-ff", "-m", "m", "develop"]);
        let merge = run(&root, &["rev-parse", "HEAD"]).trim().to_owned();
        write(&root, "src/c.rs", "fn shipped() -> usize { 60 }\n");
        commit(&root, "fix: shipped");
        let c = one(&root, &merge);
        assert_eq!((c.status, c.reverted), (Status::In, false));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn cherry_picks_and_their_missing_half_are_told_apart() {
        let root = repo("pick");
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn third() -> usize {{ 3 }}\n"),
        );
        write(&root, "src/b.rs", "fn guard_holiday_conflict() {}\n");
        let sha = commit(&root, "feat");
        assert_eq!(one(&root, &sha).status, Status::Absent);

        run(&root, &["checkout", "-q", "main"]);
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn third() -> usize {{ 3 }}\n"),
        );
        commit(&root, "half of it, by hand");
        let half = one(&root, &sha);
        assert_eq!(
            (half.status, half.checked, half.missing),
            (Status::Partial, 2, 1)
        );
        assert_eq!(half.files[0].path, "src/b.rs");

        write(&root, "src/b.rs", "fn guard_holiday_conflict() {}\n");
        commit(&root, "the rest");
        let all = one(&root, &sha);
        assert_eq!((all.status, all.ancestor), (Status::In, false));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_removal_that_did_not_ship_is_missing() {
        let root = repo("removal");
        write(&root, "src/a.rs", "fn first() -> usize { 1 }\n");
        let sha = commit(&root, "drop second");
        let c = one(&root, &sha);
        assert_eq!((c.status, c.missing), (Status::Absent, 1));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_later_rewrite_is_not_a_missing_change() {
        let root = repo("rewrite");
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn third() -> usize {{ 3 }}\n"),
        );
        let old = commit(&root, "feat");
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn third() -> usize {{ 30 }}\n"),
        );
        let new = commit(&root, "fix");
        run(&root, &["checkout", "-q", "main"]);
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn third() -> usize {{ 30 }}\n"),
        );
        commit(&root, "squashed release");
        assert_eq!(one(&root, &old).status, Status::Unclear);
        assert_eq!(one(&root, &new).status, Status::In);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn lines_the_file_already_had_are_no_evidence() {
        let root = repo("evidence");
        // The change moves `first` and replaces a line that only ever lived on develop.
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn draft_only() -> usize {{ 9 }}\n"),
        );
        commit(&root, "draft");
        write(
            &root,
            "src/a.rs",
            "fn second() -> usize { 2 }\nfn first() -> usize { 1 }\nfn shipped() -> usize { 9 }\n",
        );
        let sha = commit(&root, "feat");
        let c = one(&root, &sha);
        assert_eq!((c.status, c.checked, c.missing), (Status::Absent, 1, 1));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_pick_is_known_by_id_request_number_or_title() {
        let root = repo("named");
        write(&root, "src/b.rs", "fn guard_holiday_conflict() {}\n");
        let titled = commit(&root, "fix: guard the holiday conflict");
        write(&root, "src/c.rs", "fn other_thing_entirely() {}\n");
        let numbered = commit(&root, "Merge branch 'x'\n\nSee merge request acme/app!12");
        assert!(!one(&root, &titled).picked);
        run(&root, &["checkout", "-q", "main"]);
        run(
            &root,
            &["commit", "-q", "--allow-empty", "-m", "release notes: !123"],
        );
        assert!(!one(&root, &numbered).picked);
        run(
            &root,
            &[
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "fix: guard the holiday conflict",
            ],
        );
        run(
            &root,
            &["commit", "-q", "--allow-empty", "-m", "pick (!12)"],
        );
        assert!(one(&root, &titled).picked);
        assert!(one(&root, &numbered).picked);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn files_without_comparable_lines_are_never_called_in() {
        let root = repo("whole");
        write(&root, "src/a \"b\".rs", "fn quoted_path_function() {}\n");
        let quoted = commit(&root, "quoted");
        std::fs::write(root.join("src/logo.png"), [0u8, 1, 2, 255, 0, 7]).unwrap();
        let binary = commit(&root, "binary");
        write(&root, "src/short.rs", "a\nb\n");
        let short = commit(&root, "short");
        write(&root, "src/gone.rs", "fn only_ever_on_develop() {}\n");
        commit(&root, "add gone");
        std::fs::remove_file(root.join("src/gone.rs")).unwrap();
        let deleted = commit(&root, "delete gone");
        for sha in [&quoted, &binary, &short] {
            assert_eq!(one(&root, sha).status, Status::Absent);
        }
        // The release never had the file, so its absence proves nothing.
        assert_eq!(one(&root, &deleted).status, Status::Unclear);

        run(&root, &["checkout", "-q", "main"]);
        write(&root, "src/main_only.rs", "fn only_on_main_branch() {}\n");
        commit(&root, "main only");
        run(&root, &["cherry-pick", &quoted, &binary, &short]);
        for sha in [&quoted, &binary, &short] {
            let c = one(&root, sha);
            assert_eq!((c.status, c.ancestor), (Status::In, false));
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn removing_one_of_two_equal_lines_is_not_missing_work() {
        let root = repo("twice");
        let twice = "fn outer() {\n    call_the_same_thing();\n    call_the_same_thing();\n}\n";
        write(&root, "src/b.rs", twice);
        commit(&root, "twice");
        run(&root, &["checkout", "-q", "main"]);
        run(&root, &["merge", "-q", "develop"]);
        run(&root, &["checkout", "-q", "develop"]);
        write(
            &root,
            "src/b.rs",
            "fn outer() {\n    call_the_same_thing();\n    and_something_new();\n}\n",
        );
        let sha = commit(&root, "once");
        run(&root, &["checkout", "-q", "main"]);
        write(&root, "src/other.rs", "fn only_on_main_branch() {}\n");
        commit(&root, "main only");
        run(&root, &["cherry-pick", &sha]);
        run(&root, &["checkout", "-q", "develop"]);
        write(
            &root,
            "src/b.rs",
            "fn outer() {\n    and_something_new();\n}\n",
        );
        commit(&root, "none");
        let c = one(&root, &sha);
        assert_eq!((c.status, c.ancestor), (Status::In, false));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_file_renamed_on_the_release_is_found_there() {
        let root = repo("moved");
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn added_signature() {{}}\n"),
        );
        let sha = commit(&root, "add signature");
        run(&root, &["checkout", "-q", "main"]);
        run(&root, &["mv", "src/a.rs", "src/z.rs"]);
        commit(&root, "rename");
        // Renamed but without the change: still missing.
        assert_eq!(one(&root, &sha).status, Status::Absent);
        write(
            &root,
            "src/z.rs",
            &format!("{BASE}fn added_signature() {{}}\n"),
        );
        commit(&root, "carry the change");
        assert_eq!(one(&root, &sha).status, Status::In);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_commit_at_the_edge_of_a_shallow_clone_cannot_be_told() {
        let root = repo("deep");
        write(&root, "src/b.rs", "fn only_on_develop() {}\n");
        let sha = commit(&root, "change");
        let shallow = root.with_extension("shallow");
        let _ = std::fs::remove_dir_all(&shallow);
        let url = format!("file://{}", root.display());
        let to = shallow.display().to_string();
        run(
            &root,
            &["clone", "-q", "--depth=1", "--no-single-branch", &url, &to],
        );
        let r = check(&shallow, "origin/main", "origin/develop", &[sha]).unwrap();
        assert_eq!(r.changes[0].status, Status::Unclear);
        let _ = std::fs::remove_dir_all(shallow);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_clone_counts_as_a_fetch_also_for_its_worktrees() {
        let root = repo("fetched");
        assert_eq!(fetched_at(&root), None);
        let (clone, tree) = (root.with_extension("clone"), root.with_extension("tree"));
        for d in [&clone, &tree] {
            let _ = std::fs::remove_dir_all(d);
        }
        let (from, to) = (root.display().to_string(), clone.display().to_string());
        run(&root, &["clone", "-q", &from, &to]);
        assert!(fetched_at(&clone).is_some());
        let to = tree.display().to_string();
        run(
            &clone,
            &["worktree", "add", "-q", "--detach", &to, "origin/main"],
        );
        assert!(fetched_at(&tree).is_some());
        for d in [&tree, &clone, &root] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[test]
    fn quoted_paths_are_read_as_written() {
        assert_eq!(unquote("b/plain.rs"), "b/plain.rs");
        assert_eq!(unquote(r#""b/a\"b\\c\n\303\251.rs""#), "b/a\"b\\c\né.rs");
    }

    #[test]
    fn tests_and_docs_alone_do_not_decide() {
        let root = repo("docs");
        write(
            &root,
            "docs/guide.txt",
            "a long enough documentation line\n",
        );
        write(&root, "src/a.test.ts", "expect(something).toBe(other)\n");
        let sha = commit(&root, "docs");
        assert_eq!(one(&root, &sha).status, Status::Skipped);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn unknown_commits_and_bad_input_are_named() {
        let root = repo("input");
        assert_eq!(
            one(&root, "0123456789abcdef0123456789abcdef01234567").status,
            Status::Unknown
        );
        let err = |t: &str, c: &str| check(&root, t, "develop", &[c.to_owned()]).unwrap_err();
        assert!(err("main", "--output=/tmp/x").contains("not a commit id"));
        assert!(err("--all", "0123456").contains("not a branch"));
        assert!(err("main..develop", "0123456").contains("not a branch"));
        assert!(err("nope", "0123456").contains("no branch or tag"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn patch_text_inside_a_change_is_content_not_a_header() {
        let got = parse_patch(
            "diff --git a/src/x.rs b/src/x.rs\n--- a/src/x.rs\n+++ b/src/x.rs\n@@ -0,0 +1,2 @@\n+++ b/src/evil_path.rs\n+let value = compute();\n",
        );
        assert_eq!(
            got.keys().map(String::as_str).collect::<Vec<_>>(),
            ["src/x.rs"]
        );
        assert_eq!(got["src/x.rs"].added.len(), 2);
    }

    #[test]
    fn a_remote_names_its_project_without_its_secret() {
        let place = |u: &str| remote_place(u).map(|(h, p)| format!("{h} {p}"));
        for url in [
            "git@git.example.com:acme/web/app.git",
            "ssh://git@git.example.com:2222/acme/web/app.git",
            "https://bot:s3cret@git.example.com/acme/web/app.git",
            "https://git.example.com/acme/web/app/",
        ] {
            assert_eq!(
                place(url).as_deref(),
                Some("git.example.com acme/web/app"),
                "{url}"
            );
        }
        assert_eq!(
            place("http://localhost:8080/acme/app").as_deref(),
            Some("localhost:8080 acme/app")
        );
        assert_eq!(place("/srv/git/app.git"), None);
        assert_eq!(place("file:///srv/git/app.git"), None);
    }

    #[test]
    fn a_checkout_lists_its_remote_branches_and_dated_tags() {
        let root = repo("names");
        run(&root, &["tag", "v1.0.0"]);
        run(&root, &["update-ref", "refs/remotes/origin/main", "main"]);
        let r = super::repo(&root);
        assert_eq!(r.branches, ["main"]);
        assert_eq!(r.tags[0].name, "v1.0.0");
        assert!(r.tags[0].at > 1_000_000_000);
        assert_eq!((r.host, r.path), (None, None));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn checking_changes_nothing_in_the_repository() {
        let root = repo("readonly");
        write(
            &root,
            "src/a.rs",
            &format!("{BASE}fn third() -> usize {{ 3 }}\n"),
        );
        let sha = commit(&root, "feat");
        write(&root, "src/a.rs", "uncommitted work stays\n");
        let state = || {
            (
                run(&root, &["status", "--porcelain=v2", "--branch"]),
                run(&root, &["for-each-ref"]),
                std::fs::read(root.join(".git/index")).unwrap(),
                run(&root, &["count-objects", "-v"]),
            )
        };
        let before = state();
        one(&root, &sha);
        assert_eq!(before, state());
        let _ = std::fs::remove_dir_all(root);
    }
}
