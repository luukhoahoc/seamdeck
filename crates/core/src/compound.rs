//! Repository memory. Stored records are history; serving a claim requires current evidence.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::repo::{git, git_bytes};

const MAX_RECORD: u64 = 24 * 1024;
const MAX_ANCHOR: u64 = 2 * 1024 * 1024;
const MAX_OUTPUT: usize = 2048;
const MAX_ANCHORS: usize = 12;

type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Decision,
    Lesson,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Verified,
    Candidate,
    Suspect,
    Broken,
    Superseded,
    Conflict,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AnchorInput {
    pub path: String,
    #[serde(default)]
    pub symbol: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    pub kind: Kind,
    pub title: String,
    pub why: String,
    pub applies: String,
    pub not_applies: String,
    pub evidence: String,
    pub reference: String,
    pub by: String,
    pub anchors: Vec<AnchorInput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claim_key: Option<String>,
    #[serde(default)]
    pub supersedes: Option<String>,
}

/// A receipt supplied by an authorized caller. A model's `by` field or a passing claim never promotes a record.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attestation {
    pub reviewer: String,
    pub source: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Anchor {
    path: String,
    symbol: Option<String>,
    digest: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Record {
    pub id: String,
    pub at: String,
    pub observed_commit: Option<String>,
    pub draft: Draft,
    anchors: Vec<Anchor>,
    pub attestation: Option<Attestation>,
    /// Hash of everything above, as reviewed. It shows a later edit; it is not a signature.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    seal: Option<String>,
}

impl Record {
    fn sealed(&self) -> Result<String> {
        let open = Record {
            seal: None,
            ..self.clone()
        };
        let data = serde_json::to_vec(&open).map_err(|e| e.to_string())?;
        Ok(format!("{:x}", Sha256::digest(&data)))
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Entry {
    pub record: Record,
    pub status: Status,
    pub reason: Option<String>,
}

fn text(field: &str, value: &str, max: usize) -> Result<()> {
    if value.trim().is_empty() || value.len() > max || value.chars().any(char::is_control) {
        return Err(format!(
            "{field} must be nonempty single-line text (at most {max} bytes)"
        ));
    }
    Ok(())
}

fn id_valid(id: &str) -> bool {
    id.strip_prefix("D-")
        .or_else(|| id.strip_prefix("L-"))
        .is_some_and(|s| {
            s.len() == 6
                && s.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
}

fn plain_path(path: &str) -> Result<()> {
    if path.is_empty()
        || path.contains(['\\', ':'])
        || path.chars().any(char::is_control)
        || path
            .split('/')
            .any(|p| matches!(p, "" | "." | ".." | ".git"))
        || !Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
    {
        return Err(format!("not a repository-relative file: {path:?}"));
    }
    Ok(())
}

fn safe_path(root: &Path, relative: &str) -> Result<Option<PathBuf>> {
    plain_path(relative)?;
    let mut parts = relative.split('/').peekable();
    let mut path = root.to_owned();
    while let Some(part) = parts.next() {
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(m)
                if if parts.peek().is_some() {
                    m.is_dir()
                } else {
                    m.is_file()
                } => {}
            Ok(_) => return Err(format!("not a regular path: {}", path.display())),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(Some(path))
}

fn directory(root: &Path, create: bool) -> Result<Option<PathBuf>> {
    let mut path = root.to_owned();
    for name in ["docs", "why"] {
        path.push(name);
        match fs::symlink_metadata(&path) {
            Ok(m) if m.is_dir() => (),
            Ok(_) => return Err(format!("not a real directory: {}", path.display())),
            Err(e) if e.kind() == io::ErrorKind::NotFound && create => {
                if let Err(e) = fs::create_dir(&path)
                    && (e.kind() != io::ErrorKind::AlreadyExists
                        || !fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir()))
                {
                    return Err(e.to_string());
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(Some(path))
}

fn read(path: &Path, max: u64) -> Result<Vec<u8>> {
    let m = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !m.is_file() || m.len() > max {
        return Err(format!(
            "not a regular file within the size limit: {}",
            path.display()
        ));
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|f| f.take(max + 1).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    if (bytes.len() as u64) > max {
        return Err("file exceeds the size limit".into());
    }
    Ok(bytes)
}

fn anchor_digest(root: &Path, path: &str, symbol: Option<&str>) -> Result<Option<String>> {
    let Some(p) = safe_path(root, path)? else {
        return Ok(None);
    };
    let bytes = read(&p, MAX_ANCHOR)?;
    if let Some(symbol) = symbol {
        let source = std::str::from_utf8(&bytes)
            .map_err(|_| format!("{path}: symbol anchor needs UTF-8"))?;
        if !source
            .split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$'))
            .any(|word| word == symbol)
        {
            return Ok(None);
        }
    }
    Ok(Some(format!("{:x}", Sha256::digest(&bytes))))
}

fn normalized(s: &str) -> String {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn validate(d: &Draft) -> Result<()> {
    for (field, value, max) in [
        ("title", &d.title, 240),
        ("why", &d.why, 1000),
        ("applies", &d.applies, 400),
        ("not_applies", &d.not_applies, 400),
        ("evidence", &d.evidence, 500),
        ("reference", &d.reference, 220),
        ("by", &d.by, 160),
    ] {
        text(field, value, max)?;
    }
    if let Some(key) = &d.claim_key {
        text("claim key", key, 100)?;
        if !key.bytes().all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'-' | b'_')
        }) || !key.contains('.')
            || key.split('.').any(str::is_empty)
        {
            return Err(
                "claim key must identify one scoped rule, such as orders.quote.reopen".into(),
            );
        }
    }
    let title = normalized(&d.title);
    let why = normalized(&d.why);
    if title.is_empty() || why == title || normalized(&d.applies) == normalized(&d.not_applies) {
        return Err(
            "describe the rationale and an actual exception, not the same text twice".into(),
        );
    }
    if d.anchors.is_empty() || d.anchors.len() > MAX_ANCHORS {
        return Err("provide 1–12 specific anchors".into());
    }
    let mut seen = BTreeSet::new();
    for a in &d.anchors {
        plain_path(&a.path)?;
        if let Some(s) = &a.symbol {
            text("symbol", s, 120)?;
            if !s
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '_' | '$'))
            {
                return Err("symbol anchor must be one identifier".into());
            }
        }
        if !seen.insert((&a.path, &a.symbol)) {
            return Err("duplicate anchor".into());
        }
    }
    if d.supersedes.as_ref().is_some_and(|id| !id_valid(id)) {
        return Err("invalid superseded record ID".into());
    }
    Ok(())
}

fn now() -> String {
    crate::repo::now()
}

fn head(root: &Path) -> Option<String> {
    git(root, &["rev-parse", "--verify", "HEAD"]).map(|s| s.trim().to_owned())
}

fn validate_attestation(d: &Draft, proof: &Attestation) -> Result<()> {
    text("reviewer", &proof.reviewer, 160)?;
    text("attestation source", &proof.source, 500)?;
    if normalized(&proof.reviewer) == normalized(&d.by) {
        return Err("the author cannot verify their own claim".into());
    }
    if !proof.source.starts_with("https://") && !proof.source.starts_with("http://") {
        return Err(
            "attestation source must link to the independent decision or test result".into(),
        );
    }
    Ok(())
}

fn load(root: &Path) -> Result<BTreeMap<String, Record>> {
    let Some(dir) = directory(root, false)? else {
        return Ok(BTreeMap::new());
    };
    let mut records = BTreeMap::new();
    let mut paths = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .map(|e| e.map(|e| e.path()))
        .collect::<io::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    paths.sort();
    for p in paths
        .into_iter()
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
    {
        let record: Record = serde_json::from_slice(&read(&p, MAX_RECORD)?)
            .map_err(|e| format!("{}: {e}", p.display()))?;
        if !id_valid(&record.id)
            || !record
                .id
                .starts_with(if record.draft.kind == Kind::Decision {
                    "D-"
                } else {
                    "L-"
                })
            || p.file_stem().and_then(|p| p.to_str()) != Some(&record.id)
        {
            return Err(format!(
                "{}: record ID does not match its file and kind",
                p.display()
            ));
        }
        validate(&record.draft)?;
        if let Some(a) = &record.attestation {
            validate_attestation(&record.draft, a)?;
        }
        if record.anchors.len() != record.draft.anchors.len()
            || record
                .anchors
                .iter()
                .zip(&record.draft.anchors)
                .any(|(a, b)| {
                    a.path != b.path
                        || a.symbol != b.symbol
                        || a.digest.len() != 64
                        || !a.digest.bytes().all(|c| c.is_ascii_hexdigit())
                })
        {
            return Err(format!(
                "{}: recorded anchors do not match the draft",
                p.display()
            ));
        }
        records.insert(record.id.clone(), record);
    }
    Ok(records)
}

fn on_default_branch(root: &Path, record: &Record) -> bool {
    // A checkout may propose an attestation, but only the remote default branch can publish it.
    let spec = format!("refs/remotes/origin/HEAD:docs/why/{}.json", record.id);
    let Some(bytes) = git_bytes(root, &["cat-file", "blob", &spec], MAX_RECORD) else {
        return false;
    };
    let Ok(published) = serde_json::from_slice::<Record>(&bytes) else {
        return false;
    };
    serde_json::to_value(&published).ok() == serde_json::to_value(record).ok()
}

type AnchorReadings = BTreeMap<(String, Option<String>), Result<Option<String>>>;
type LineageReadings = BTreeMap<(String, String), Result<BTreeSet<String>>>;

fn changed_anchors<'a>(
    root: &Path,
    from: &str,
    to: &str,
    cache: &'a mut LineageReadings,
) -> Result<&'a BTreeSet<String>> {
    let result = cache.entry((from.into(), to.into())).or_insert_with(|| {
        if git(root, &["merge-base", "--is-ancestor", from, to]).is_none() {
            return Err("verification commit is not reachable from this checkout".into());
        }
        let range = format!("{from}..{to}");
        let names = git_bytes(
            root,
            &[
                "log",
                "--format=",
                "--name-only",
                "-z",
                "-m",
                "--no-renames",
                &range,
            ],
            8 * 1024 * 1024,
        )
        .ok_or("could not inspect anchor history within the read limit")?;
        let names =
            std::str::from_utf8(&names).map_err(|_| "anchor history contains non-UTF-8 paths")?;
        Ok(names
            .split('\0')
            .filter(|p| !p.is_empty())
            .map(str::to_owned)
            .collect())
    });
    result.as_ref().map_err(Clone::clone)
}

fn status(
    root: &Path,
    record: &Record,
    current_head: Option<&str>,
    published: bool,
    digests: &mut AnchorReadings,
    lineage: &mut LineageReadings,
) -> (Status, Option<String>) {
    let mut drift = None;
    for a in &record.anchors {
        let observed = digests
            .entry((a.path.clone(), a.symbol.clone()))
            .or_insert_with(|| anchor_digest(root, &a.path, a.symbol.as_deref()));
        match observed {
            Ok(Some(hash)) if *hash == a.digest => (),
            Ok(Some(_)) => {
                drift.get_or_insert_with(|| format!("anchor changed: {}", a.path));
            }
            Ok(None) => {
                return (
                    Status::Broken,
                    Some(format!(
                        "anchor missing: {}{}",
                        a.path,
                        a.symbol
                            .as_ref()
                            .map_or_else(String::new, |s| format!("::{s}"))
                    )),
                );
            }
            Err(reason) => {
                return (
                    Status::Broken,
                    Some(format!("could not check {}: {reason}", a.path)),
                );
            }
        }
    }
    if let Some(reason) = drift {
        return (Status::Suspect, Some(reason));
    }
    if record.attestation.is_some() && record.seal != record.sealed().ok() {
        return (
            Status::Suspect,
            Some("record was edited after its review; attest it again".into()),
        );
    }
    if !published {
        let reason = record
            .attestation
            .as_ref()
            .map(|_| "attestation is not published on the remote default branch".into());
        return (Status::Candidate, reason);
    }
    let Some(from) = record.observed_commit.as_deref() else {
        return (
            Status::Candidate,
            Some("verification needs a committed snapshot".into()),
        );
    };
    let valid_sha =
        (from.len() == 40 || from.len() == 64) && from.bytes().all(|b| b.is_ascii_hexdigit());
    if !valid_sha || current_head.is_none() {
        return (
            Status::Suspect,
            Some("verification commit is not reachable from this checkout".into()),
        );
    }
    let to = current_head.expect("checked above");
    if from != to {
        match changed_anchors(root, from, to, lineage) {
            Ok(paths) => {
                if let Some(anchor) = record.anchors.iter().find(|a| paths.contains(&a.path)) {
                    return (
                        Status::Suspect,
                        Some(format!(
                            "anchor changed in history since verification: {}",
                            anchor.path
                        )),
                    );
                }
            }
            Err(reason) => return (Status::Suspect, Some(reason)),
        }
    }
    (Status::Verified, None)
}

/// Every record `draft` stands in for, nearest first. A reviewed revision names its own candidate,
/// so the rule it really replaces is further down the chain.
fn replaces(entries: &BTreeMap<String, Entry>, draft: &Draft) -> Vec<String> {
    let mut chain = Vec::new();
    let mut next = draft.supersedes.as_ref();
    while let Some(id) = next.filter(|id| !chain.contains(*id)) {
        chain.push(id.clone());
        next = entries
            .get(id)
            .and_then(|e| e.record.draft.supersedes.as_ref());
    }
    chain
}

/// Effective records at the current checkout. A conflict is an abstention, never last-writer-wins.
pub fn list(root: &Path) -> Result<Vec<Entry>> {
    let records = load(root)?;
    let current = head(root);
    let mut digests = BTreeMap::new();
    let mut lineage = BTreeMap::new();
    let published: BTreeSet<_> = records
        .values()
        .filter(|r| r.attestation.is_some() && on_default_branch(root, r))
        .map(|r| r.id.clone())
        .collect();
    let mut entries: BTreeMap<_, _> = records
        .into_iter()
        .map(|(id, record)| {
            let (status, reason) = status(
                root,
                &record,
                current.as_deref(),
                published.contains(&id),
                &mut digests,
                &mut lineage,
            );
            (
                id,
                Entry {
                    record,
                    status,
                    reason,
                },
            )
        })
        .collect();
    let mut replaced = BTreeMap::<String, Vec<String>>::new();
    let mut cycles = BTreeSet::new();
    for e in entries.values() {
        let mut seen = BTreeSet::new();
        let mut node = e;
        while let Some(next) = &node.record.draft.supersedes {
            if !seen.insert(node.record.id.clone()) {
                cycles.extend(seen);
                break;
            }
            if let Some(other) = entries.get(next) {
                node = other;
            } else {
                cycles.insert(e.record.id.clone());
                break;
            }
        }
        if published.contains(&e.record.id) {
            for old in replaces(&entries, &e.record.draft) {
                replaced
                    .entry(old.clone())
                    .or_default()
                    .push(e.record.id.clone());
                // What a published record replaced is already settled by that record.
                if published.contains(&old) {
                    break;
                }
            }
        }
    }
    let mut notices = BTreeMap::new();
    for (old, successors) in &replaced {
        if successors.len() > 1 {
            for id in successors {
                notices.insert(id.clone(), format!("competing replacements for {old}"));
            }
        }
    }
    let mut claims = BTreeMap::<_, Vec<_>>::new();
    let mut titles = BTreeMap::<_, Vec<_>>::new();
    for (id, entry) in &entries {
        if entry.status != Status::Verified || replaced.contains_key(id) {
            continue;
        }
        let draft = &entry.record.draft;
        if let Some(key) = draft.claim_key.as_deref() {
            claims.entry(key).or_default().push(id);
        }
        titles
            .entry((draft.kind, normalized(&draft.title)))
            .or_default()
            .push(id);
    }
    for ids in titles.values().filter(|ids| ids.len() > 1) {
        for id in ids {
            notices.insert(
                (*id).clone(),
                "multiple current records share this title".into(),
            );
        }
    }
    for (key, ids) in claims {
        if ids.len() > 1 {
            for id in ids {
                notices.insert(
                    id.clone(),
                    format!("multiple current records declare {key}"),
                );
            }
        }
    }
    for (id, entry) in &mut entries {
        if cycles.contains(id) || notices.contains_key(id) {
            entry.status = Status::Conflict;
            entry.reason = Some(
                notices
                    .remove(id)
                    .unwrap_or_else(|| "invalid replacement chain".into()),
            );
        } else if let Some(successors) = replaced.get(id) {
            entry.status = Status::Superseded;
            entry.reason = Some(format!("replaced by {}", successors.join(", ")));
        }
    }
    let mut out: Vec<_> = entries.into_values().collect();
    out.sort_by(|a, b| {
        b.record
            .at
            .cmp(&a.record.at)
            .then_with(|| b.record.id.cmp(&a.record.id))
    });
    Ok(out)
}

fn nonce(bytes: usize) -> Result<String> {
    let mut b = vec![0; bytes];
    getrandom::fill(&mut b).map_err(|e| e.to_string())?;
    Ok(b.iter().map(|b| format!("{b:02x}")).collect())
}

fn persist(dir: &Path, record: &Record) -> Result<bool> {
    let output = dir.join(format!("{}.json", record.id));
    let tmp = dir.join(format!(".record-{}.tmp", nonce(8)?));
    let mut data = serde_json::to_vec_pretty(record).map_err(|e| e.to_string())?;
    data.push(b'\n');
    if data.len() as u64 > MAX_RECORD {
        return Err("record exceeds the size limit".into());
    }
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&tmp)
        .map_err(|e| e.to_string())?;
    let write = file.write_all(&data).and_then(|_| file.sync_all());
    drop(file);
    let install = write.and_then(|_| fs::hard_link(&tmp, &output));
    let _ = fs::remove_file(tmp);
    match install {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

/// Add a record without replacing bytes in a previous record. A refresh is a new, linked record.
fn reject_structural_restatement(root: &Path, draft: &Draft) -> Result<()> {
    if draft.kind != Kind::Lesson || draft.anchors.len() < 2 {
        return Ok(());
    }
    let title = normalized(&draft.title);
    let rationale = normalized(&draft.why);
    if !["imports", "re exports"]
        .iter()
        .any(|word| title.contains(word) && rationale.contains(word))
    {
        return Ok(());
    }
    let paths: Vec<_> = draft.anchors.iter().map(|a| a.path.as_str()).collect();
    let label = |path: &str| {
        let leaf = path.rsplit('/').next().unwrap_or(path);
        normalized(leaf.rsplit_once('.').map_or(leaf, |(base, _)| base))
    };
    for (from, to, re_export) in crate::graph::dependency_witnesses(root, &paths) {
        let files = [normalized(&from), label(&from)];
        let targets = [normalized(&to), label(&to)];
        let relations: &[&str] = if re_export {
            &["re exports", "directly re exports"]
        } else {
            &["imports", "directly imports"]
        };
        let matches = |text: &str| {
            relations.iter().any(|verb| {
                files
                    .iter()
                    .any(|a| targets.iter().any(|b| text == format!("{a} {verb} {b}")))
            })
        };
        if matches(&title) && matches(&rationale) {
            return Err(format!(
                "Graphify already reports {from} {} {to}; record a reason or exception the import cannot show",
                relations[0]
            ));
        }
    }
    Ok(())
}

pub fn record(root: &Path, draft: Draft, attestation: Option<Attestation>) -> Result<Record> {
    validate(&draft)?;
    reject_structural_restatement(root, &draft)?;
    if let Some(a) = &attestation {
        validate_attestation(&draft, a)?;
    }
    let existing: BTreeMap<_, _> = list(root)?
        .into_iter()
        .map(|e| (e.record.id.clone(), e))
        .collect();
    let revised = replaces(&existing, &draft);
    if let Some(old) = &draft.supersedes {
        let target = existing
            .get(old)
            .ok_or_else(|| format!("unknown record {old}"))?;
        if target.record.draft.claim_key.is_some()
            && target.record.draft.claim_key != draft.claim_key
        {
            return Err(format!("a revision of {old} must keep its claim key"));
        }
        if target.record.draft.kind != draft.kind || target.status == Status::Superseded {
            return Err(format!(
                "cannot replace {old}: wrong kind or already superseded"
            ));
        }
    }
    if let Some(key) = &draft.claim_key
        && let Some(other) = existing.values().find(|e| {
            e.status != Status::Superseded
                && e.record.draft.claim_key.as_ref() == Some(key)
                && !revised.contains(&e.record.id)
        })
    {
        return Err(format!(
            "{key} is already declared in {}; explicitly revise that record",
            other.record.id
        ));
    }
    let norm = normalized(&draft.title);
    if let Some(dupe) = existing.values().find(|e| {
        e.status != Status::Superseded
            && normalized(&e.record.draft.title) == norm
            && e.record.draft.kind == draft.kind
            && !revised.contains(&e.record.id)
    }) {
        return Err(format!(
            "already recorded as {}; explicitly revise that record",
            dupe.record.id
        ));
    }
    let anchors = draft
        .anchors
        .iter()
        .map(|a| {
            let digest = anchor_digest(root, &a.path, a.symbol.as_deref())?
                .ok_or_else(|| format!("missing anchor: {}", a.path))?;
            Ok(Anchor {
                path: a.path.clone(),
                symbol: a.symbol.clone(),
                digest,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let observed_commit = head(root);
    if attestation.is_some() {
        if observed_commit.is_none() {
            return Err("attestation needs a committed source snapshot".into());
        }
        let head = observed_commit.as_deref().expect("checked above");
        for a in &anchors {
            let object = format!("{head}:{}", a.path);
            let committed = git_bytes(root, &["cat-file", "blob", &object], MAX_ANCHOR);
            if !committed.is_some_and(|bytes| format!("{:x}", Sha256::digest(&bytes)) == a.digest) {
                return Err(format!(
                    "attested anchor bytes must match a tracked blob at HEAD: {}",
                    a.path
                ));
            }
        }
    }
    let dir = directory(root, true)?.expect("create makes the directory available");
    let prefix = if draft.kind == Kind::Decision {
        "D"
    } else {
        "L"
    };
    let mut record = Record {
        id: String::new(),
        at: now(),
        observed_commit,
        draft,
        anchors,
        attestation,
        seal: None,
    };
    for _ in 0..8 {
        record.id = format!("{prefix}-{}", nonce(3)?);
        record.seal = None;
        if record.attestation.is_some() {
            record.seal = Some(record.sealed()?);
        }
        if persist(&dir, &record)? {
            crate::repo::changed();
            return Ok(record);
        }
    }
    Err("could not allocate a new record ID".into())
}

fn matches_selector(entry: &Entry, selectors: &[String]) -> bool {
    let draft = &entry.record.draft;
    selectors.iter().any(|q| {
        let keyword = normalized(q);
        entry.record.id.eq_ignore_ascii_case(q)
            || draft.reference.eq_ignore_ascii_case(q)
            || draft.anchors.iter().any(|a| a.path == *q)
            || (!keyword.is_empty()
                && !q.starts_with(['#', '!'])
                && !q.contains('/')
                && normalized(&draft.title).contains(&keyword))
    })
}

pub fn relevant<'a>(entries: &'a [Entry], selectors: &[String]) -> Vec<&'a Entry> {
    entries
        .iter()
        .filter(|e| e.status == Status::Verified && matches_selector(e, selectors))
        .take(8)
        .collect()
}

// Do not export prose from candidates into ordinary agent context.
pub fn candidate_ids<'a>(
    entries: &'a [Entry],
    selectors: &'a [String],
) -> impl Iterator<Item = &'a str> {
    entries
        .iter()
        .filter(move |e| e.status == Status::Candidate && matches_selector(e, selectors))
        .take(3)
        .map(|e| e.record.id.as_str())
}

pub fn show(root: &Path, id: &str) -> Result<Entry> {
    if !id_valid(id) {
        return Err("invalid compound record ID".into());
    }
    list(root)?
        .into_iter()
        .find(|e| e.record.id == id)
        .ok_or_else(|| format!("unknown compound record: {id}"))
}

pub fn refresh(root: &Path) -> Result<Vec<Entry>> {
    Ok(list(root)?
        .into_iter()
        .filter(|e| {
            matches!(
                e.status,
                Status::Candidate | Status::Suspect | Status::Broken | Status::Conflict
            )
        })
        .collect())
}

pub fn detail(entry: &Entry) -> String {
    let r = &entry.record;
    let d = &r.draft;
    bounded([
        format!("{} [{:?}] {}\n", r.id, entry.status, d.title),
        format!("Why: {}\n", d.why),
        format!("Applies: {}\n", d.applies),
        format!("Does not apply: {}\n", d.not_applies),
        format!("Evidence: {} ({})\n", d.evidence, d.reference),
        format!(
            "Status: {}\n",
            entry.reason.as_deref().unwrap_or("no drift detected")
        ),
        format!(
            "Anchors: {}\n",
            d.anchors
                .iter()
                .map(|a| a.path.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ),
    ])
}

pub fn refresh_summary(entries: &[Entry]) -> String {
    bounded(
        std::iter::once(format!("{} record(s) to review\n", entries.len())).chain(
            entries.iter().map(|e| {
                format!(
                    "{} [{:?}] {}\n",
                    e.record.id, e.status, e.record.draft.title
                )
            }),
        ),
    )
}

pub fn bounded(lines: impl IntoIterator<Item = String>) -> String {
    const MORE: &str = "More available; narrow the query or use show with a record ID.\n";
    let mut out = String::new();
    for line in lines {
        if out.len() + line.len() + MORE.len() > MAX_OUTPUT {
            out.push_str(MORE);
            break;
        }
        out.push_str(&line);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(root: &Path, args: &[&str]) {
        let mut full = vec![
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
        ];
        full.extend_from_slice(args);
        assert!(git(root, &full).is_some(), "{args:?}");
    }

    fn setup() -> (tempfile::TempDir, Draft) {
        let dir = tempfile::tempdir().unwrap();
        run(dir.path(), &["init", "-q"]);
        fs::write(dir.path().join("orders.rs"), "fn preserve_quote() {}\n").unwrap();
        let draft = Draft {
            kind: Kind::Lesson,
            title: "Keep the issued quote on draft reopen".into(),
            why: "Sales may reopen an already approved quote and the customer sees the original amount.".into(),
            applies: "Draft reopened after approval".into(),
            not_applies: "A new order has no previous quote".into(),
            evidence: "Reproduced drift by reopening an approved quote after a tax-table change".into(),
            reference: "#42".into(), by: "Fixture author".into(),
            anchors: vec![AnchorInput{path:"orders.rs".into(),symbol:Some("preserve_quote".into())}],
            claim_key: None,
            supersedes: None,
        };
        (dir, draft)
    }

    fn proof() -> Attestation {
        Attestation {
            reviewer: "Independent reviewer".into(),
            source: "https://example.invalid/review/42".into(),
        }
    }

    #[test]
    fn no_review_no_default_context_and_drift_hides_verified_records() {
        let (dir, draft) = setup();
        let root = dir.path();
        let candidate = record(root, draft.clone(), None).unwrap();
        assert_eq!(show(root, &candidate.id).unwrap().status, Status::Candidate);
        assert!(relevant(&list(root).unwrap(), &["#42".into()]).is_empty());
        assert!(
            record(root, draft.clone(), None)
                .unwrap_err()
                .contains(&candidate.id)
        );
        let mut revision = draft;
        revision.supersedes = Some(candidate.id.clone());
        assert!(record(root, revision.clone(), Some(proof())).is_err());
        run(root, &["add", "orders.rs"]);
        run(root, &["commit", "-qm", "baseline"]);
        let current = record(root, revision, Some(proof())).unwrap();
        assert_eq!(show(root, &current.id).unwrap().status, Status::Candidate);
        assert_eq!(show(root, &candidate.id).unwrap().status, Status::Candidate);
        run(root, &["add", "docs/why"]);
        run(root, &["commit", "-qm", "publish reviewed records"]);
        run(root, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
        assert_eq!(
            show(root, &candidate.id).unwrap().status,
            Status::Superseded
        );
        assert_eq!(
            relevant(&list(root).unwrap(), &["#42".into()])[0].record.id,
            current.id
        );
        fs::write(
            root.join("orders.rs"),
            "fn preserve_quote() { assert!(true); }\n",
        )
        .unwrap();
        assert_eq!(refresh(root).unwrap()[0].status, Status::Suspect);
        assert!(relevant(&list(root).unwrap(), &["#42".into()]).is_empty());
        fs::write(root.join("orders.rs"), "fn replaced() {}\n").unwrap();
        assert_eq!(show(root, &current.id).unwrap().status, Status::Broken);
        assert_eq!(
            show(root, &candidate.id).unwrap().status,
            Status::Superseded
        );
    }

    #[test]
    fn reverted_anchor_needs_fresh_attestation_even_when_bytes_match() {
        let (dir, draft) = setup();
        let root = dir.path();
        run(root, &["add", "orders.rs"]);
        run(root, &["commit", "-qm", "baseline"]);
        let entry = record(root, draft, Some(proof())).unwrap();
        run(root, &["add", "docs/why"]);
        run(root, &["commit", "-qm", "publish"]);
        run(root, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
        assert_eq!(show(root, &entry.id).unwrap().status, Status::Verified);
        fs::write(
            root.join("orders.rs"),
            "fn preserve_quote() { assert!(true); }\n",
        )
        .unwrap();
        run(root, &["commit", "-qam", "edit anchor"]);
        run(root, &["revert", "--no-edit", "HEAD"]);
        assert_eq!(
            fs::read_to_string(root.join("orders.rs")).unwrap(),
            "fn preserve_quote() {}\n"
        );
        let observed = show(root, &entry.id).unwrap();
        assert_eq!(observed.status, Status::Suspect);
        assert!(
            observed
                .reason
                .unwrap()
                .contains("history since verification")
        );
        assert!(relevant(&list(root).unwrap(), &["#42".into()]).is_empty());

        let mut revision = entry.draft;
        revision.supersedes = Some(entry.id.clone());
        let replacement = record(root, revision, Some(proof())).unwrap();
        assert_eq!(
            show(root, &replacement.id).unwrap().status,
            Status::Candidate
        );
        run(root, &["add", "docs/why"]);
        run(root, &["commit", "-qm", "publish fresh attestation"]);
        run(root, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
        assert_eq!(show(root, &entry.id).unwrap().status, Status::Superseded);
        let current = list(root).unwrap();
        let verified = relevant(&current, &["#42".into()]);
        assert_eq!(verified.len(), 1);
        assert_eq!(verified[0].record.id, replacement.id);
    }

    /// Commit what is in the work tree and make it the default branch.
    fn publish(root: &Path) {
        run(root, &["add", "-A"]);
        run(root, &["commit", "-qm", "publish"]);
        run(root, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
    }

    /// What `seamdeck record` then `seamdeck attest` do: a candidate, then its reviewed revision.
    fn reviewed(root: &Path, mut draft: Draft, replaces: Option<&str>) -> Record {
        draft.supersedes = replaces.map(str::to_owned);
        let candidate = record(root, draft.clone(), None).unwrap();
        publish(root);
        draft.supersedes = Some(candidate.id);
        let attested = record(root, draft, Some(proof())).unwrap();
        publish(root);
        attested
    }

    #[test]
    fn a_reviewed_replacement_retires_the_rule_behind_its_own_candidate() {
        let (dir, mut draft) = setup();
        let root = dir.path();
        // The title and the claim key stay the same through every revision.
        draft.claim_key = Some("orders.quote".into());
        publish(root);
        let status = |id: &str| show(root, id).unwrap().status;
        let first = reviewed(root, draft.clone(), None);
        assert_eq!(status(&first.id), Status::Verified);

        // An unreviewed replacement changes nothing yet.
        draft.supersedes = Some(first.id.clone());
        let candidate = record(root, draft.clone(), None).unwrap();
        publish(root);
        assert_eq!(status(&first.id), Status::Verified);

        draft.supersedes = Some(candidate.id);
        let second = record(root, draft.clone(), Some(proof())).unwrap();
        publish(root);
        assert_eq!(status(&first.id), Status::Superseded);
        assert_eq!(status(&second.id), Status::Verified);

        // A third revision replaces the second only: the first has one successor, not two.
        let third = reviewed(root, draft, Some(&second.id));
        assert_eq!(status(&first.id), Status::Superseded);
        assert_eq!(status(&second.id), Status::Superseded);
        assert_eq!(status(&third.id), Status::Verified);
        let all = list(root).unwrap();
        let current = relevant(&all, &["#42".into()]);
        assert_eq!(current.len(), 1);
        assert_eq!(current[0].record.id, third.id);
    }

    #[test]
    fn a_record_edited_after_review_is_no_longer_verified() {
        let (dir, draft) = setup();
        let root = dir.path();
        publish(root);
        let rule = reviewed(root, draft.clone(), None);
        let path = root.join(format!("docs/why/{}.json", rule.id));
        let original = fs::read_to_string(&path).unwrap();
        let status = || show(root, &rule.id).unwrap().status;
        assert_eq!(status(), Status::Verified);
        for (from, to) in [
            ("the customer sees", "nobody sees"),
            ("Independent reviewer", "Someone else"),
            ("\"seal\"", "\"at\""),
        ] {
            let edited = if from == "\"seal\"" {
                // Dropping the seal is an edit too.
                let mut json: serde_json::Value = serde_json::from_str(&original).unwrap();
                json.as_object_mut().unwrap().remove("seal").unwrap();
                json.to_string()
            } else {
                assert!(original.contains(from));
                original.replace(from, to)
            };
            fs::write(&path, edited).unwrap();
            publish(root);
            assert_eq!(status(), Status::Suspect, "{from}");
            assert!(relevant(&list(root).unwrap(), &["#42".into()]).is_empty());
            assert_eq!(refresh(root).unwrap()[0].record.id, rule.id);
        }
        // Formatting is not an edit.
        let json: serde_json::Value = serde_json::from_str(&original).unwrap();
        fs::write(&path, json.to_string()).unwrap();
        publish(root);
        assert_eq!(status(), Status::Verified);
    }

    #[test]
    fn two_reviewed_replacements_of_one_rule_conflict() {
        let (dir, mut draft) = setup();
        let root = dir.path();
        publish(root);
        let old = reviewed(root, draft.clone(), None);
        draft.supersedes = Some(old.id.clone());
        let candidates = ["Reprice on reopen", "Ask before repricing"].map(|title| {
            draft.title = title.into();
            (title, record(root, draft.clone(), None).unwrap().id)
        });
        publish(root);
        let rivals = candidates.map(|(title, id)| {
            draft.title = title.into();
            draft.supersedes = Some(id);
            record(root, draft.clone(), Some(proof())).unwrap().id
        });
        publish(root);
        for id in rivals {
            assert_eq!(show(root, &id).unwrap().status, Status::Conflict);
        }
    }

    #[test]
    fn a_known_import_is_not_a_lesson_but_its_unwritten_reason_can_be() {
        let (dir, mut draft) = setup();
        let root = dir.path();
        fs::write(root.join("checkout.ts"), "import './pricing';\n").unwrap();
        fs::write(root.join("pricing.ts"), "export const quote = 1;\n").unwrap();
        draft.anchors = ["checkout.ts", "pricing.ts"]
            .into_iter()
            .map(|path| AnchorInput {
                path: path.into(),
                symbol: None,
            })
            .collect();
        draft.title = "checkout imports pricing".into();
        draft.why = "checkout.ts directly imports pricing.ts".into();
        assert!(
            record(root, draft.clone(), None)
                .unwrap_err()
                .contains("Graphify already reports")
        );
        assert!(!root.join("docs/why").exists());
        draft.why="The customer approved a fixed quote; a checkout recalculation could change that amount.".into();
        let lesson = record(root, draft, None).unwrap();
        assert_eq!(show(root, &lesson.id).unwrap().status, Status::Candidate);
    }

    #[test]
    fn attestation_rejects_anchor_edits_hidden_from_git_status() {
        let (dir, draft) = setup();
        let root = dir.path();
        run(root, &["add", "orders.rs"]);
        run(root, &["commit", "-qm", "baseline"]);
        run(root, &["update-index", "--assume-unchanged", "orders.rs"]);
        fs::write(
            root.join("orders.rs"),
            "fn preserve_quote() { assert!(true); }\n",
        )
        .unwrap();
        assert!(git(root, &["status", "--porcelain"]).unwrap().is_empty());
        assert!(
            record(root, draft, Some(proof()))
                .unwrap_err()
                .contains("bytes must match")
        );
        assert!(!root.join("docs/why").exists());
    }

    #[test]
    fn independently_published_duplicate_titles_abstain_even_without_claim_keys() {
        let (dir, draft) = setup();
        let root = dir.path();
        run(root, &["add", "."]);
        run(root, &["commit", "-qm", "baseline"]);
        let first = record(root, draft.clone(), Some(proof())).unwrap();
        let other = Record {
            id: "L-102030".into(),
            draft: Draft {
                title: format!("{}!", draft.title.to_uppercase()),
                ..draft
            },
            ..first
        };
        let other = Record {
            seal: other.sealed().ok(),
            ..other
        };
        assert!(persist(&directory(root, false).unwrap().unwrap(), &other).unwrap());
        run(root, &["add", "docs/why"]);
        run(root, &["commit", "-qm", "merge duplicate titles"]);
        run(root, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
        let entries = list(root).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().all(|e| e.status == Status::Conflict));
        assert!(relevant(&entries, &["#42".into()]).is_empty());
    }

    #[test]
    fn independently_published_claims_about_one_key_abstain() {
        let (dir, mut draft) = setup();
        let root = dir.path();
        run(root, &["add", "."]);
        run(root, &["commit", "-qm", "baseline"]);
        draft.claim_key = Some("orders.quote.reopen".into());
        let first = record(root, draft.clone(), Some(proof())).unwrap();
        draft.title = "Reprice the order on reopen".into();
        assert!(
            record(root, draft.clone(), Some(proof()))
                .unwrap_err()
                .contains(&first.id)
        );
        // Independent branches can contribute two individually valid claims for the same key.
        let second = Record {
            id: "L-102030".into(),
            draft,
            ..first.clone()
        };
        let second = Record {
            seal: second.sealed().ok(),
            ..second
        };
        assert!(persist(&directory(root, false).unwrap().unwrap(), &second).unwrap());
        run(root, &["add", "docs/why"]);
        run(root, &["commit", "-qm", "merge conflicting claims"]);
        run(root, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
        let entries = list(root).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().all(|e| e.status == Status::Conflict));
        assert!(relevant(&entries, &["#42".into()]).is_empty());
    }

    #[test]
    fn two_branches_can_merge_independent_records() {
        let (dir, draft) = setup();
        let root = dir.path();
        run(root, &["add", "."]);
        run(root, &["commit", "-qm", "base"]);
        let trunk = git(root, &["branch", "--show-current"]).unwrap();
        run(root, &["checkout", "-qb", "first"]);
        let first = record(root, draft.clone(), None).unwrap();
        run(root, &["add", "docs/why"]);
        run(root, &["commit", "-qm", "first"]);
        run(root, &["checkout", "-q", trunk.trim()]);
        let mut second = draft;
        second.title = "Do not replace a completed order's quote".into();
        let second = record(root, second, None).unwrap();
        run(root, &["add", "docs/why"]);
        run(root, &["commit", "-qm", "second"]);
        assert_ne!(first.id, second.id);
        run(root, &["merge", "--no-edit", "first"]);
        let ids: BTreeSet<_> = list(root)
            .unwrap()
            .into_iter()
            .map(|e| e.record.id)
            .collect();
        assert_eq!(ids, BTreeSet::from([first.id, second.id]));
    }

    #[test]
    fn why_labels_candidates_and_hides_other_statuses_in_a_large_store() {
        let (dir, draft) = setup();
        let root = dir.path();
        run(root, &["add", "."]);
        run(root, &["commit", "-qm", "base"]);
        let fresh = record(root, draft.clone(), Some(proof())).unwrap();
        let mut pending = draft.clone();
        pending.title = "Unverified claim about the quote renderer".into();
        let pending = record(root, pending, None).unwrap();
        let mut stale = draft.clone();
        stale.title = "Old claim that will change after publication".into();
        fs::write(root.join("legacy.rs"), "fn legacy_quote() {}\n").unwrap();
        run(root, &["add", "legacy.rs"]);
        run(root, &["commit", "-qm", "add old implementation"]);
        stale.anchors = vec![AnchorInput {
            path: "legacy.rs".into(),
            symbol: Some("legacy_quote".into()),
        }];
        let stale = record(root, stale, Some(proof())).unwrap();
        let folder = directory(root, false).unwrap().unwrap();
        for i in 0..197 {
            let mut older = pending.clone();
            older.id = format!("L-{i:06x}");
            older.draft.title = format!("Draft proposal {i}, awaiting corroboration");
            fs::write(
                folder.join(format!("{}.json", older.id)),
                serde_json::to_vec(&older).unwrap(),
            )
            .unwrap();
        }
        run(root, &["add", "docs/why"]);
        run(root, &["commit", "-qm", "publish reviewed records"]);
        run(root, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
        fs::write(root.join("legacy.rs"), "fn replaced_quote() {}\n").unwrap();
        let entries = list(root).unwrap();
        assert_eq!(entries.len(), 200);
        assert!(
            entries
                .iter()
                .any(|entry| entry.record.id == stale.id && entry.status == Status::Broken)
        );
        for query in [
            serde_json::json!(["#42"]),
            serde_json::json!(["orders.rs", "legacy.rs"]),
            serde_json::json!(["quote"]),
        ] {
            let reading = crate::rpc::compound_call(
                root,
                "compound.why",
                &serde_json::json!({"selectors":query}),
            )
            .unwrap();
            let answer = reading["text"].as_str().unwrap();
            assert!(
                answer.starts_with(&format!("{} [verified]", fresh.id)),
                "{answer}"
            );
            assert!(answer.contains("[candidate, unverified]"), "{answer}");
            assert!(!answer.contains(&stale.id), "{answer}");
            assert!(
                !answer.contains("Unverified claim about the quote renderer"),
                "{answer}"
            );
            assert!(answer.len() <= 2048);
        }
    }

    #[test]
    fn bounded_refresh_reports_truncation_instead_of_returning_the_store() {
        let (dir, mut draft) = setup();
        let root = dir.path();
        let anchors = vec![Anchor {
            path: "orders.rs".into(),
            symbol: Some("preserve_quote".into()),
            digest: anchor_digest(root, "orders.rs", Some("preserve_quote"))
                .unwrap()
                .unwrap(),
        }];
        let records = directory(root, true).unwrap().unwrap();
        for i in 0..200 {
            draft.title = format!("Candidate {i} needs a separate check before publication");
            let record = Record {
                id: format!("L-{i:06x}"),
                at: now(),
                observed_commit: None,
                draft: draft.clone(),
                anchors: anchors.clone(),
                attestation: None,
                seal: None,
            };
            fs::write(
                records.join(format!("{}.json", record.id)),
                serde_json::to_vec(&record).unwrap(),
            )
            .unwrap();
        }
        let entries = refresh(root).unwrap();
        assert_eq!(entries.len(), 200);
        let summary = refresh_summary(&entries);
        assert!(summary.len() <= 2048);
        assert!(summary.starts_with("200 record(s) to review"));
        assert!(summary.contains("More available"));
        assert!(relevant(&entries, &["orders.rs".into()]).is_empty());
    }

    #[test]
    fn refuses_unscoped_records_and_reused_author_identity() {
        let (dir, mut d) = setup();
        let root = dir.path();
        let a = Attestation {
            reviewer: d.by.clone(),
            ..proof()
        };
        assert!(
            record(root, d.clone(), Some(a))
                .unwrap_err()
                .contains("own claim")
        );
        d.not_applies = d.applies.clone();
        assert!(record(root, d.clone(), None).is_err());
        d.not_applies = "A new draft".into();
        d.anchors[0].path = "../orders.rs".into();
        assert!(record(root, d, None).is_err());
        assert!(!root.join("docs").exists());
    }
}
