//! `seamdeck verify`: run one guard and keep a receipt for the commit it ran on.
//!
//! A receipt is not a verdict: it records the command, its exit code and the files it covers,
//! so a later `gate` can say whether the receipt is still current. `guard.json` is append-only.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use globset::{Glob, GlobSetBuilder};
use serde_json::{Value, json};

use crate::canonical;
use crate::validate::is_timestamp_or_date;
use crate::work::WorkError;

#[derive(Clone)]
pub struct Request {
    pub topic: String,
    pub run: String,
    pub covers: Vec<String>,
    pub mode: String,
    /// The check this receipt belongs to, when one is known. A receipt without it cannot
    /// be tied to a check and is kept only as a history entry.
    pub check: Option<String>,
    /// Stable source of the run: `cli`, `import`, or a CI source name.
    pub source: String,
    /// Stable id of one run/source. Re-importing the same run and commit must not duplicate.
    pub run_id: String,
    /// Evidence URLs. Missing is allowed and gate flags it; never store raw command output.
    pub evidence: Vec<String>,
}

pub(crate) fn git(repo: &Path, args: &[&str]) -> Result<String, WorkError> {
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

pub(crate) fn is_sha(s: &str) -> bool {
    (7..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_check_id(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("CHK-") else {
        return false;
    };
    let (topic, seq) = rest.split_once('-').unwrap_or((rest, ""));
    !topic.is_empty()
        && seq.len() >= 2
        && seq.bytes().all(|b| b.is_ascii_digit())
        && topic.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn is_http(s: &str) -> bool {
    s.starts_with("https://") || s.starts_with("http://")
}

fn short_hash(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn default_run_id(req: &Request, commit: &str) -> String {
    let raw = format!(
        "{}\u{1f}{}\u{1f}{}\u{1f}{}",
        req.run,
        req.covers.join("\u{1f}"),
        req.check.as_deref().unwrap_or(""),
        commit
    );
    format!("cli-{:016x}", short_hash(&raw))
}

fn receipt_key(r: &Value) -> String {
    let mut covers: Vec<&str> = r["covers"]
        .as_array()
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    covers.sort_unstable();
    covers.dedup();
    let mut evidence: Vec<&str> = r["evidence"]
        .as_array()
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    evidence.sort_unstable();
    evidence.dedup();
    format!(
        "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
        r["source"].as_str().unwrap_or(""),
        r["run_id"].as_str().unwrap_or(""),
        r["check"].as_str().unwrap_or(""),
        r["commit"].as_str().unwrap_or(""),
        covers.join("\u{1f}"),
        evidence.join("\u{1f}"),
        r["exit"].as_i64().unwrap_or(-1),
        r["run"].as_str().unwrap_or(""),
    )
}

fn req_str(o: &serde_json::Map<String, Value>, key: &str) -> Result<String, WorkError> {
    o.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| WorkError::Invalid(format!("missing or empty `{key}`")))
}

fn req_str_array(o: &serde_json::Map<String, Value>, key: &str) -> Result<Vec<String>, WorkError> {
    let arr = o
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| WorkError::Invalid(format!("missing array `{key}`")))?;
    arr.iter()
        .map(|v| {
            v.as_str()
                .map(str::to_owned)
                .ok_or_else(|| WorkError::Invalid(format!("`{key}` must be strings")))
        })
        .collect()
}

fn optional_string_array(
    o: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<Vec<String>, WorkError> {
    match o.get(key) {
        None => Ok(Vec::new()),
        Some(v) => {
            let arr = v
                .as_array()
                .ok_or_else(|| WorkError::Invalid(format!("`{key}` must be an array")))?;
            arr.iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .ok_or_else(|| WorkError::Invalid(format!("`{key}` must be strings")))
                })
                .collect()
        }
    }
}

fn guard_path(repo: &Path, topic: &str) -> Result<PathBuf, WorkError> {
    if topic.is_empty()
        || !topic
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(WorkError::Invalid("invalid topic directory".into()));
    }
    let dir = Path::new("docs/insights").join(topic);
    crate::scan::real_dir_below(repo, &dir).map_err(|e| WorkError::Invalid(e.to_string()))?;
    let path = repo.join(dir).join("guard.json");
    if path.symlink_metadata().is_ok_and(|m| !m.is_file()) {
        return Err(WorkError::Invalid(
            "guard.json must be a regular file".into(),
        ));
    }
    Ok(path)
}

/// One past the highest id on file, so ids stay unique even where older files skipped numbers.
fn next_id(entries: &[Value]) -> String {
    let last = entries
        .iter()
        .filter_map(|e| e["id"].as_str()?.strip_prefix("VRF-")?.parse::<u64>().ok())
        .max()
        .unwrap_or(0);
    format!("VRF-{}", last + 1)
}

/// `--topic` takes the topic id or its folder name. Receipts live under the id, which is where
/// the gate reads them, so a folder name is looked up in its `insight.json` first.
fn topic_id(repo: &Path, topic: &str) -> Result<String, WorkError> {
    let file = guard_path(repo, topic)?.with_file_name("insight.json");
    let id = file
        .symlink_metadata()
        .is_ok_and(|m| m.is_file())
        .then(|| std::fs::read_to_string(&file).ok())
        .flatten()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|doc| doc["topic"].as_str().map(str::to_owned));
    let Some(id) = id else {
        return Ok(topic.to_owned());
    };
    guard_path(repo, &id).map_err(|e| {
        WorkError::Invalid(format!(
            "docs/insights/{topic}/insight.json: topic `{id}`: {}",
            e.message()
        ))
    })?;
    Ok(id)
}

/// `a,b` is two globs; the comma in `*.{ts,tsx}` belongs to its glob.
pub fn split_globs(list: &str) -> Vec<String> {
    let (mut globs, mut glob, mut depth) = (Vec::new(), String::new(), 0usize);
    for c in list.chars() {
        match c {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                globs.push(std::mem::take(&mut glob));
                continue;
            }
            _ => {}
        }
        glob.push(c);
    }
    globs.push(glob);
    globs.retain(|g| !g.is_empty());
    globs
}

fn read_entries(path: &Path) -> Result<Vec<Value>, WorkError> {
    match std::fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => Ok(Vec::new()),
        Ok(text) => {
            serde_json::from_str(&text).map_err(|e| WorkError::Invalid(format!("guard.json: {e}")))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(WorkError::Failed(e.to_string())),
    }
}

fn write_entries(path: &Path, entries: &[Value]) -> Result<(), WorkError> {
    let value = serde_json::to_value(entries).map_err(|e| WorkError::Failed(e.to_string()))?;
    // Sorted keys, same shape as insight.json: diffs stay reviewable.
    let text = canonical::to_sorted_string(value);
    std::fs::write(path, text).map_err(|e| WorkError::Failed(e.to_string()))
}

/// Cover globs are matched against paths changed since the receipt's commit.
pub fn stale(repo: &Path, receipt: &Value) -> Result<bool, WorkError> {
    let commit = receipt["commit"]
        .as_str()
        .ok_or_else(|| WorkError::Invalid("receipt has no commit".into()))?;
    let covers: Vec<&str> = receipt["covers"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    let changed = git(repo, &["diff", "--name-only", commit, "HEAD"])?;
    if changed.trim().is_empty() {
        return Ok(false);
    }
    let mut builder = GlobSetBuilder::new();
    for g in &covers {
        builder.add(Glob::new(g).map_err(|e| WorkError::Invalid(format!("cover {g}: {e}")))?);
    }
    let set = builder
        .build()
        .map_err(|e| WorkError::Failed(e.to_string()))?;
    Ok(changed.lines().any(|p| set.is_match(p)))
}

pub fn record(repo: &Path, req: &Request) -> Result<Value, WorkError> {
    let path = guard_path(repo, &topic_id(repo, &req.topic)?)?;
    let commit = git(repo, &["rev-parse", "HEAD"])?;
    let at = git(repo, &["log", "-1", "--format=%cI"])?;
    let source = if req.source.trim().is_empty() {
        "cli"
    } else {
        req.source.trim()
    };
    let run_id = if req.run_id.trim().is_empty() {
        default_run_id(req, &commit)
    } else {
        req.run_id.trim().to_owned()
    };
    let check = req
        .check
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(str::trim)
        .map(str::to_owned);
    if let Some(c) = check.as_deref().filter(|c| !is_check_id(c)) {
        return Err(WorkError::Invalid(format!(
            "check `{c}` is not CHK-<TOPIC>-NN"
        )));
    }
    let covers = if req.covers.is_empty() {
        Vec::new()
    } else {
        req.covers.clone()
    };
    let out = Command::new("sh")
        .current_dir(repo)
        .arg("-c")
        .arg(&req.run)
        .output()
        .map_err(|e| WorkError::Failed(format!("run: {e}")))?;
    let exit = out.status.code().unwrap_or(-1);
    let mut entries = read_entries(&path)?;
    let receipt = json!({
        "run": req.run,
        "covers": covers,
        "exit": exit,
        "commit": commit,
        "at": at,
        "mode": req.mode,
        "check": check,
        "source": source,
        "run_id": run_id,
        "evidence": req.evidence,
        "scope_basis": if covers.is_empty() { "unknown" } else { "covers" },
    });
    let key = receipt_key(&receipt);
    if let Some(old) = entries.iter().find(|e| receipt_key(e) == key) {
        return Ok(json!({
            "id": old["id"],
            "duplicate": true,
            "exit": exit,
            "commit": commit,
            "path": path.display().to_string(),
        }));
    }
    let id = next_id(&entries);
    let mut receipt = receipt;
    receipt["id"] = json!(id);
    entries.push(receipt.clone());
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| WorkError::Failed(e.to_string()))?;
    }
    write_entries(&path, &entries)?;
    Ok(
        json!({"id": id, "duplicate": false, "exit": exit, "commit": commit, "path": path.display().to_string()}),
    )
}

/// Import evidence records from a JSONL file (`seamdeck.evidence/1`, one object per line).
///
/// Narrow and offline: no command is run, no branch changes, and a file with any invalid
/// line writes nothing. The same source/run/check/commit/covers/exit/command is a duplicate,
/// not a new receipt. Missing evidence or a failing exit is recorded as-is; the gate decides.
pub fn import(repo: &Path, topic: &str, path: &Path) -> Result<Value, WorkError> {
    let text = fs::read_to_string(path)
        .map_err(|e| WorkError::Failed(format!("{}: {e}", path.display())))?;
    let mut incoming: Vec<Value> = Vec::new();
    for (i, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let v: Value = serde_json::from_str(line)
            .map_err(|e| WorkError::Invalid(format!("{}: line {}: {e}", path.display(), i + 1)))?;
        let o = v.as_object().ok_or_else(|| {
            WorkError::Invalid(format!(
                "{}: line {} is not an object",
                path.display(),
                i + 1
            ))
        })?;
        if o.get("schema").and_then(Value::as_str) != Some("seamdeck.evidence/1") {
            return Err(WorkError::Invalid(format!(
                "{}: line {}: schema must be `seamdeck.evidence/1`",
                path.display(),
                i + 1
            )));
        }
        let source = req_str(o, "source")?;
        let run_id = req_str(o, "run_id")?;
        let check = req_str(o, "check")?;
        if !is_check_id(&check) {
            return Err(WorkError::Invalid(format!(
                "{}: line {}: check `{check}` is not CHK-<TOPIC>-NN",
                path.display(),
                i + 1
            )));
        }
        let commit = req_str(o, "commit")?;
        if !is_sha(&commit) {
            return Err(WorkError::Invalid(format!(
                "{}: line {}: commit `{commit}` is not a commit id",
                path.display(),
                i + 1
            )));
        }
        let result = req_str(o, "result")?;
        let exit = match result.as_str() {
            "pass" => 0,
            "fail" => 1,
            "blocked" => 2,
            _ => {
                return Err(WorkError::Invalid(format!(
                    "{}: line {}: result must be pass, fail or blocked",
                    path.display(),
                    i + 1
                )));
            }
        };
        let covers = req_str_array(o, "covers")?;
        if covers.is_empty() {
            return Err(WorkError::Invalid(format!(
                "{}: line {}: unknown scope; covers must list at least one glob",
                path.display(),
                i + 1
            )));
        }
        let evidence = optional_string_array(o, "evidence")?;
        for e in &evidence {
            if !is_http(e) {
                return Err(WorkError::Invalid(format!(
                    "{}: line {}: evidence `{e}` is not http(s)",
                    path.display(),
                    i + 1
                )));
            }
        }
        let run = o
            .get("run")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let at = o.get("at").and_then(Value::as_str).unwrap_or("").to_owned();
        if !at.is_empty() && !is_timestamp_or_date(&at) {
            return Err(WorkError::Invalid(format!(
                "{}: line {}: at `{at}` is not an RFC 3339 date-time or YYYY-MM-DD",
                path.display(),
                i + 1
            )));
        }
        let mode = o
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("import")
            .to_owned();
        incoming.push(json!({
            "run": run,
            "covers": covers,
            "exit": exit,
            "commit": commit,
            "at": at,
            "mode": mode,
            "check": check,
            "source": source,
            "run_id": run_id,
            "evidence": evidence,
            "scope_basis": "covers",
        }));
    }

    let topic = &topic_id(repo, topic)?;
    let (added, duplicates) = append(repo, topic, incoming)?;
    Ok(json!({
        "topic": topic,
        "added": added,
        "duplicates": duplicates,
        "path": guard_path(repo, topic)?.display().to_string(),
    }))
}

/// Add receipts to the topic's `guard.json`, skipping the ones already on file. Returns how
/// many were added and the ids of the duplicates.
pub(crate) fn append(
    repo: &Path,
    topic: &str,
    incoming: Vec<Value>,
) -> Result<(usize, Vec<Value>), WorkError> {
    let path = guard_path(repo, topic)?;
    let mut entries = read_entries(&path)?;
    let mut added = 0;
    let mut duplicates: Vec<Value> = Vec::new();
    for mut rec in incoming {
        let key = receipt_key(&rec);
        if let Some(old) = entries.iter().find(|e| receipt_key(e) == key) {
            duplicates
                .push(json!({"id": old["id"], "check": rec["check"], "commit": rec["commit"]}));
            continue;
        }
        rec["id"] = json!(next_id(&entries));
        entries.push(rec);
        added += 1;
    }
    if added > 0 {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| WorkError::Failed(e.to_string()))?;
        }
        write_entries(&path, &entries)?;
    }
    Ok((added, duplicates))
}

/// The id of a report's receipt: the same report recorded twice is one run.
pub(crate) fn report_run_id(commit: &str, check: &str, evidence: &[String]) -> String {
    let raw = format!("{commit}\u{1f}{check}\u{1f}{}", evidence.join("\u{1f}"));
    format!("report-{:016x}", short_hash(&raw))
}

/// A short commit id and the full one name the same commit.
pub(crate) fn same_commit(a: &str, b: &str) -> bool {
    !a.is_empty() && !b.is_empty() && (a.starts_with(b) || b.starts_with(a))
}

/// [`proof`] of every live `pass` check, by check id.
pub(crate) fn proofs(checks: &Value, receipts: &[Value]) -> serde_json::Map<String, Value> {
    checks
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["status"] == "pass" && c["retired"] != true)
        .filter_map(|c| Some((c["id"].as_str()?.to_owned(), json!(proof(c, receipts)))))
        .collect()
}

/// Who stands behind a `pass`, from the receipts at its commit: `ci` (a report), `run` (a
/// recorded run), `person`, `claimed` (only the author's word) or `contradicted` (a run of
/// that commit failed). Every receipt is self-asserted, `ci` included.
pub fn proof<'a>(check: &Value, receipts: impl IntoIterator<Item = &'a Value>) -> &'static str {
    let here: Vec<&Value> = receipts
        .into_iter()
        .filter(|r| {
            r["check"] == check["id"]
                && same_commit(
                    r["commit"].as_str().unwrap_or(""),
                    check["commit"].as_str().unwrap_or(""),
                )
        })
        .collect();
    let exit = |r: &&Value| r["exit"].as_i64();
    if here.iter().any(|r| !matches!(exit(r), Some(0 | 2))) {
        return "contradicted";
    }
    // Exit 2 is `blocked`: it leaves the passing runs unproven.
    if !here.iter().any(|r| exit(r) == Some(2)) {
        if here.iter().any(|r| r["source"] == "ci") {
            return "ci";
        }
        if !here.is_empty() {
            return "run";
        }
    }
    if check["by"]["kind"] == "human" {
        "person"
    } else {
        "claimed"
    }
}

/// All receipts for a topic, in file order. Read-only; the caller decides what is fresh.
pub fn receipts(repo: &Path, topic: &str) -> Result<Vec<Value>, WorkError> {
    read_entries(&guard_path(repo, topic)?)
}

pub fn list(repo: &Path, topic: &str) -> Result<Value, WorkError> {
    let topic = &topic_id(repo, topic)?;
    let entries = read_entries(&guard_path(repo, topic)?)?;
    let stale_rows: Vec<Value> = entries
        .iter()
        .map(|r| json!({"receipt": r, "stale": stale(repo, r).unwrap_or(true)}))
        .collect();
    Ok(json!({"topic": topic, "receipts": stale_rows}))
}
