//! `seamdeck gate` (spec 06 §2.2–2.3, P2i): may the agent say "done" on this branch? Read-only.
//!
//! Only rules a machine can judge exactly from the repo and git (spec 06 §2.1): topic files are
//! valid, no check id disappeared since the base, no open blocker, no failing check, and the
//! diff is covered by checks that still hold. Taste (slop, wording) belongs to skills.
//!
//! [`gather`] reads git and `docs/insights/` into [`Facts`]; [`evaluate`] is a pure function of
//! them, so every rule is tested without a repository.

use std::path::Path;

use globset::{Glob, GlobSet, GlobSetBuilder};
use serde_json::{Value, json};

use crate::against;
use crate::context::{self, Selector};
use crate::delivery;
use crate::flow;
use crate::insight::{self, git};
use crate::model::Insight;
use crate::scan::{self, DEFAULT_ROOT};
use crate::verify;
use crate::work::WorkError;

/// Paths a change may touch without a check: docs, lockfiles, the insight files themselves.
pub const DEFAULT_IGNORE: [&str; 12] = [
    "docs/**",
    "**/*.md",
    "**/*.mdx",
    "LICENSE*",
    "**/Cargo.lock",
    "**/package-lock.json",
    "**/pnpm-lock.yaml",
    "**/yarn.lock",
    "**/bun.lock",
    "**/bun.lockb",
    "**/poetry.lock",
    "**/uv.lock",
];

/// Bases tried, in order, when none is given.
const BASE_GUESSES: [&str; 6] = [
    "origin/HEAD",
    "origin/main",
    "origin/master",
    "origin/develop",
    "main",
    "master",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Before each hand-off: broken files, removed ids, open blockers, failing checks.
    Lite,
    /// Before "done"/MR: also every changed file covered, and every check covering the diff
    /// passed at a commit that still holds. QC checks are never required (QC answers after the MR).
    Full,
}

impl Mode {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "lite" => Some(Self::Lite),
            "full" => Some(Self::Full),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Lite => "lite",
            Self::Full => "full",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Request {
    pub selector: Selector,
    /// Git ref the branch is compared with; guessed from [`BASE_GUESSES`] when empty.
    pub base: Option<String>,
    pub mode: Mode,
    /// Extra globs to leave out of the diff, on top of [`DEFAULT_IGNORE`].
    pub ignore: Vec<String>,
    /// MR/PR description to check for a topic ref, when the caller has one.
    pub description: Option<String>,
    /// The changed files when the caller already knows them (the MR drawer passes the MR's
    /// files, since the checkout may be on another branch). `None`: the local diff since the
    /// merge base, committed or not, plus untracked files.
    pub files: Option<Vec<String>>,
}

/// One receipt with its staleness already computed (read-only).
#[derive(Debug, Clone)]
pub struct ReceiptFact {
    pub receipt: Value,
    pub stale: bool,
}

/// Everything [`evaluate`] looks at. Plain data, built by [`gather`] or by hand in tests.
#[derive(Debug, Clone, Default)]
pub struct Facts {
    pub topic: String,
    pub file: String,
    pub refs: Vec<String>,
    /// The checks of the topic as JSON (`insight.json` shape).
    pub checks: Vec<Value>,
    pub open_items: Vec<Value>,
    /// Changed files since the merge base (committed, staged, unstaged, untracked), ignored
    /// globs already removed.
    pub changed: Vec<String>,
    /// Check id → why it needs a new look (only stale ones).
    pub stale: Vec<(String, String)>,
    /// Evidence receipts for the topic, with whether their covered files changed since the
    /// receipt's commit. The gate reads them; it never runs a command.
    pub receipts: Vec<ReceiptFact>,
    /// Topic files that do not validate: (file, first error).
    pub invalid: Vec<(String, String)>,
    /// Errors from `validate --against <base>` (check ids that disappeared).
    pub removed: Vec<String>,
    pub description: Option<String>,
    /// Decisions in force of the topic.
    pub decisions: Vec<Value>,
    /// The topic declares a `language`, so every decision must list what it affects.
    pub affects_required: bool,
    /// Decisions of other topics about the changed files.
    pub related: Vec<Value>,
}

fn rule(rule: &str, message: String, fix: String, ids: &[&str]) -> Value {
    json!({"rule": rule, "message": message, "fix": fix, "ids": ids})
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}

pub(crate) fn globs(patterns: &[String]) -> GlobSet {
    let mut b = GlobSetBuilder::new();
    for p in patterns {
        if let Ok(g) = Glob::new(p) {
            b.add(g);
        }
    }
    b.build().unwrap_or_else(|_| GlobSet::empty())
}

/// The verdict. `ok` is false when there is at least one violation; warnings never block.
/// A decision must be carried through to every place it affects, and other topics' decisions
/// about the same files are pointed out.
fn affect_rules(f: &Facts, full: bool, bad: &mut Vec<Value>, warn: &mut Vec<Value>) {
    let mut found = Vec::new();
    for d in &f.decisions {
        let id = s(d, "id");
        if f.affects_required && d.get("affects").is_none() {
            found.push(rule(
                "affects.undeclared",
                format!("{id} does not say what else it affects: {}", s(d, "decision")),
                "search every reader and writer of the same data or component, then record them with seamdeck_record_affect, or set `affects` to [] when there is none".into(),
                &[id],
            ));
        }
        for a in d["affects"].as_array().into_iter().flatten() {
            if a["status"] == "todo" {
                found.push(rule(
                    "affects.todo",
                    format!("{id} is not carried through to {}", s(a, "place")),
                    "update that place, prove it with a check, then mark it synced with seamdeck_record_affect".into(),
                    &[id],
                ));
            }
        }
    }
    if full {
        bad.extend(found)
    } else {
        warn.extend(found)
    }
    for d in &f.related {
        warn.push(rule(
            "related.decision",
            format!(
                "{} {} also concerns these files: {}",
                s(d, "topic"),
                s(d, "id"),
                s(d, "decision")
            ),
            "read it and keep this change consistent with it".into(),
            &[],
        ));
    }
}

/// Files changed since `merge_base`, committed or not, plus untracked files.
pub(crate) fn local_changes(project: &Path, merge_base: &str) -> Vec<String> {
    lines(git(
        project,
        &["diff", "--name-only", "--no-renames", merge_base, "--"],
    ))
    .chain(lines(git(
        project,
        &["ls-files", "--others", "--exclude-standard"],
    )))
    .collect()
}

/// [`local_changes`] against the guessed base branch; empty when there is none.
pub(crate) fn branch_changes(project: &Path) -> Vec<String> {
    resolve_base(project, None)
        .map(|(_, merge_base)| local_changes(project, &merge_base))
        .unwrap_or_default()
}

/// Rules that read only evidence receipts. A receipt can contradict a pass (same commit,
/// exit != 0) or show a pass with no evidence URL; it never overrides the check's own status.
fn receipt_rules(f: &Facts, full: bool, bad: &mut Vec<Value>, warn: &mut Vec<Value>) -> Vec<Value> {
    let mut by: Vec<(String, Vec<&ReceiptFact>)> = Vec::new();
    for rf in &f.receipts {
        let id = rf.receipt["check"].as_str().unwrap_or("");
        if id.is_empty() {
            continue;
        }
        if let Some((_, slot)) = by.iter_mut().find(|(k, _)| k == id) {
            slot.push(rf);
        } else {
            by.push((id.to_owned(), vec![rf]));
        }
    }

    let mut rerun = Vec::new();
    for c in f.checks.iter().filter(|c| c["retired"] != true) {
        if c["status"] != "pass" {
            continue;
        }
        let id = s(c, "id");
        let covers: Vec<String> = c["covers"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let commit = c["commit"].as_str().unwrap_or("");
        if covers.is_empty() || commit.is_empty() {
            let message =
                format!("{id} is pass but has no commit or covers, so its scope is unknown");
            let r = rule(
                "evidence.missing_scope",
                message.clone(),
                "record the verdict with its commit and covers, or import a receipt that lists covers".to_string(),
                &[id],
            );
            if full {
                bad.push(r);
            } else {
                warn.push(r);
            }
            rerun.push(json!({
                "check": id,
                "rule": "evidence.missing_scope",
                "reason": message,
                "command": format!(
                    "seamdeck verify --topic {} --check {} --covers * --run-id rerun-{}",
                    f.topic, id, id
                ),
            }));
            continue;
        }

        let same: Vec<&ReceiptFact> = by
            .iter()
            .find(|(k, _)| k == id)
            .map(|(_, slot)| slot.to_vec())
            .unwrap_or_default();
        let same_commit: Vec<&ReceiptFact> = same
            .into_iter()
            .filter(|r| r.receipt["commit"].as_str().unwrap_or("") == commit)
            .collect();
        if let Some(failing) = same_commit
            .iter()
            .find(|r| r.receipt["exit"].as_i64() == Some(1))
        {
            let message = format!(
                "{id} has failing receipt {} at the same commit; the pass is contradicted",
                s(&failing.receipt, "id")
            );
            bad.push(rule(
                "evidence.fail",
                message.clone(),
                "rerun the check, fix the cause, then record the real verdict".to_string(),
                &[id],
            ));
            rerun.push(json!({
                "check": id,
                "rule": "evidence.fail",
                "reason": message,
                "command": format!(
                    "seamdeck verify --topic {} --check {} --covers {} --run-id rerun-{}",
                    f.topic,
                    id,
                    covers.join(","),
                    id
                ),
            }));
            continue;
        }
        if let Some(blocked) = same_commit
            .iter()
            .find(|r| r.receipt["exit"].as_i64() == Some(2))
        {
            let message = format!(
                "{id} has blocked receipt {} at the same commit; the pass is unproven",
                s(&blocked.receipt, "id")
            );
            let r = rule(
                "evidence.blocked",
                message.clone(),
                "rerun the check, then record pass or fail".to_string(),
                &[id],
            );
            if full {
                bad.push(r);
            } else {
                warn.push(r);
            }
            rerun.push(json!({
                "check": id,
                "rule": "evidence.blocked",
                "reason": message,
                "command": format!(
                    "seamdeck verify --topic {} --check {} --covers {} --run-id rerun-{}",
                    f.topic,
                    id,
                    covers.join(","),
                    id
                ),
            }));
            continue;
        }
        let candidate = same_commit
            .iter()
            .find(|r| r.receipt["exit"].as_i64() == Some(0));
        let missing_evidence = candidate
            .map(|r| {
                r.receipt["evidence"]
                    .as_array()
                    .map(|a| a.is_empty())
                    .unwrap_or(true)
            })
            .unwrap_or(false);
        if let Some(r) = candidate.filter(|_| missing_evidence) {
            let message = format!(
                "{id} receipt {} at this commit has no evidence URL",
                s(&r.receipt, "id")
            );
            let r = rule(
                "evidence.missing",
                message.clone(),
                "add an http(s) evidence link when recording the check".to_string(),
                &[id],
            );
            if full {
                bad.push(r);
            } else {
                warn.push(r);
            }
            rerun.push(json!({
                "check": id,
                "rule": "evidence.missing",
                "reason": message,
                "command": format!(
                    "seamdeck verify --topic {} --check {} --covers {} --run-id rerun-{}",
                    f.topic,
                    id,
                    covers.join(","),
                    id
                ),
            }));
        }
    }
    rerun
}

pub fn evaluate(f: &Facts, mode: Mode) -> Value {
    let full = mode == Mode::Full;
    let mut bad: Vec<Value> = Vec::new();
    let mut warn: Vec<Value> = Vec::new();

    for (file, first) in &f.invalid {
        bad.push(rule(
            "file.invalid",
            format!("{file} does not validate: {first}"),
            format!("fix it until `seamdeck validate {file}` exits 0"),
            &[],
        ));
    }
    for m in &f.removed {
        bad.push(rule(
            "check.removed",
            m.clone(),
            "check ids are stable (BR-N01): put the check back and set `retired: true` instead"
                .into(),
            &[],
        ));
    }

    let live: Vec<&Value> = f.checks.iter().filter(|c| c["retired"] != true).collect();
    for o in f.open_items.iter().filter(|o| o["status"] == "open") {
        let id = s(o, "id");
        if o["kind"] == "blocker" {
            bad.push(rule(
                "open.blocker",
                format!("{id} is an open blocker: {}", s(o, "text")),
                format!(
                    "get the answer from {} and resolve it with seamdeck_record_open_item",
                    s(o, "owner")
                ),
                &[id],
            ));
        } else {
            warn.push(rule(
                "open.item",
                format!("{id} ({}) is still open: {}", s(o, "kind"), s(o, "text")),
                format!(
                    "ask {} or say in the hand-off that it is open",
                    s(o, "owner")
                ),
                &[id],
            ));
        }
    }

    affect_rules(f, full, &mut bad, &mut warn);

    // Checks whose `covers` match the diff: the ones this change can break.
    let rules: Vec<(&Value, GlobSet)> = live
        .iter()
        .filter_map(|c| {
            let pats: Vec<String> = c["covers"]
                .as_array()?
                .iter()
                .filter_map(|g| g.as_str().map(str::to_owned))
                .collect();
            (!pats.is_empty()).then(|| (*c, globs(&pats)))
        })
        .collect();
    let touched: Vec<&Value> = rules
        .iter()
        .filter(|(_, set)| f.changed.iter().any(|x| set.is_match(x)))
        .map(|(c, _)| *c)
        .collect();
    let uncovered: Vec<&str> = f
        .changed
        .iter()
        .filter(|x| !rules.iter().any(|(_, set)| set.is_match(x.as_str())))
        .map(String::as_str)
        .collect();

    for c in live
        .iter()
        .filter(|c| c["status"] == "fail" && c["layer"] != "qc")
    {
        let id = s(c, "id");
        bad.push(rule(
            "check.fail",
            format!("{id} failed: {}", s(c, "text")),
            "fix the code, check again, then record pass with seamdeck_record_check".into(),
            &[id],
        ));
    }

    let stale_ids: Vec<&str> = f.stale.iter().map(|(id, _)| id.as_str()).collect();
    for (id, why) in &f.stale {
        let in_diff = touched.iter().any(|c| s(c, "id") == id);
        let r = rule(
            "check.stale",
            format!("{id} needs a new look: {why}"),
            "check it again at HEAD and record the verdict with its commit".into(),
            &[id.as_str()],
        );
        if full && in_diff {
            bad.push(r)
        } else {
            warn.push(r)
        }
    }

    if rules.is_empty() {
        let r = rule(
            "coverage.unknown",
            "no check of this topic lists `covers`, so the diff cannot be matched to checks".into(),
            "add `covers` globs to the checks that test this change".into(),
            &[],
        );
        if full && !f.changed.is_empty() {
            bad.push(r)
        } else {
            warn.push(r)
        }
    } else if !uncovered.is_empty() {
        let r = json!({
            "rule": "diff.uncovered",
            "message": format!("{} changed file(s) are not covered by any check", uncovered.len()),
            "fix": "add a check that tests them, or add them to the `covers` of the check that does",
            "ids": [],
            "files": uncovered,
        });
        if full { bad.push(r) } else { warn.push(r) }
    }

    if full {
        for c in touched
            .iter()
            .filter(|c| c["status"] == "not_verified" && c["layer"] != "qc")
        {
            let id = s(c, "id");
            bad.push(rule(
                "check.unverified",
                format!(
                    "{id} covers changed files but was not verified: {}",
                    s(c, "text")
                ),
                if f.open_items.iter().any(|o| {
                    o["status"] == "open"
                        && o["blocks"]
                            .as_array()
                            .is_some_and(|b| b.iter().any(|x| x == id))
                }) {
                    "it is blocked; resolve the open item first".into()
                } else {
                    "verify it and record the verdict with seamdeck_record_check".into()
                },
                &[id],
            ));
        }
    }

    if let Some(d) = &f.description {
        let mentioned = f.refs.iter().any(|r| {
            d.contains(r.as_str()) || r.rfind(['#', '!']).is_some_and(|i| d.contains(&r[i..]))
        });
        if !mentioned && !f.refs.is_empty() {
            bad.push(rule(
                "mr.ref",
                format!("the description names none of {}", f.refs.join(", ")),
                format!("say which issue this closes, e.g. \"Closes {}\"", f.refs[0]),
                &[],
            ));
        }
    }

    let rerun = receipt_rules(f, full, &mut bad, &mut warn);

    let count = |st: &str| live.iter().filter(|c| c["status"] == st).count();
    json!({
        "ok": bad.is_empty(),
        "mode": mode.name(),
        "topic": f.topic,
        "file": f.file,
        "changed": f.changed.len(),
        "checks": {
            "pass": count("pass"), "fail": count("fail"), "not_verified": count("not_verified"),
            "touched": touched.iter().map(|c| s(c, "id")).collect::<Vec<_>>(),
            "stale": stale_ids,
        },
        "rerun": rerun,
        "evidence": { "receipts": f.receipts.len() },
        "violations": bad,
        "warnings": warn,
    })
}

/// The approvals, plan and review the topic's level asks for, on top of the rules about checks.
fn add_flow(project: &Path, doc: &Insight, facts: &Facts, mode: Mode, out: &mut Value) {
    let full = mode == Mode::Full;
    let list = |v: &Value| v["violations"].as_array().cloned().unwrap_or_default();
    let mut bad = list(out);
    let of_full = if full {
        bad.clone()
    } else {
        list(&evaluate(facts, Mode::Full))
    };
    let signals = flow::signals(project, doc, facts, of_full);
    bad.extend(delivery::gate_rules(&delivery::steps(doc, &signals), full));
    out["ok"] = json!(bad.is_empty());
    out["violations"] = json!(bad);
    out["flow"] = delivery::state(doc, &signals);
}

fn resolve_base(project: &Path, base: Option<&str>) -> Result<(String, String), WorkError> {
    let tried: Vec<&str> = match base {
        Some(b) if b.starts_with('-') => {
            return Err(WorkError::Invalid(format!("invalid git ref `{b}`")));
        }
        Some(b) => vec![b],
        None => BASE_GUESSES.to_vec(),
    };
    for b in &tried {
        let spec = format!("{b}^{{commit}}");
        if git(
            project,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                "--end-of-options",
                &spec,
            ],
        )
        .is_some()
        {
            let mb = git(project, &["merge-base", b, "HEAD"])
                .map(|s| s.trim().to_owned())
                .ok_or_else(|| WorkError::Invalid(format!("{b} and HEAD share no history")))?;
            return Ok(((*b).to_owned(), mb));
        }
    }
    Err(WorkError::Invalid(match base {
        Some(b) => format!("unknown git ref `{b}`"),
        None => format!(
            "cannot guess the base branch (tried {}); pass base",
            BASE_GUESSES.join(", ")
        ),
    }))
}

fn lines(s: Option<String>) -> impl Iterator<Item = String> {
    s.unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
        .collect::<Vec<_>>()
        .into_iter()
}

/// Read git and `docs/insights/` into [`Facts`] and evaluate them. `topic: null` with the
/// reason (as in `seamdeck_context`) when the selector names no single topic.
pub fn gate(project: &Path, req: &Request) -> Result<Value, WorkError> {
    if git(project, &["rev-parse", "--show-toplevel"]).is_none() {
        return Err(WorkError::Invalid(format!(
            "{}: not a git repository",
            project.display()
        )));
    }
    let (base, merge_base) = resolve_base(project, req.base.as_deref())?;
    let all = insight::read(project)?;
    let (by, value, hits) = context::select(project, &all, &req.selector);
    let invalid: Vec<(String, String)> = all["errors"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|e| {
            let first = e["diagnostics"]
                .as_array()
                .and_then(|d| d.iter().find(|x| x["severity"] == "error"))
                .map(|x| format!("{} {}", s(x, "pointer"), s(x, "message")))
                .unwrap_or_default();
            (format!("{DEFAULT_ROOT}/{}", s(e, "file")), first)
        })
        .collect();
    let t = match hits.as_slice() {
        [one] => *one,
        _ => {
            let reason = if hits.is_empty() {
                format!("no topic in {DEFAULT_ROOT} matches {by} \"{value}\"")
            } else {
                format!(
                    "{} topics match {by} \"{value}\"; pass one topic",
                    hits.len()
                )
            };
            let broken: Vec<Value> = invalid
                .iter()
                .map(|(f, e)| json!({"file": f, "error": e}))
                .collect();
            return Ok(json!({
                "ok": false, "topic": null, "match": {"by": by, "value": value}, "reason": reason,
                "candidates": hits.iter().map(|t| context::summary(t)).collect::<Vec<_>>(),
                "available": if hits.is_empty() {
                    context::topics(&all).into_iter().take(50).map(context::summary).collect()
                } else { vec![] },
                "unreadable": broken,
            }));
        }
    };
    let doc = &t["insight"];
    let topic = s(doc, "topic").to_owned();
    let file = format!("{DEFAULT_ROOT}/{}", s(t, "file"));

    let mut patterns: Vec<String> = DEFAULT_IGNORE.iter().map(|p| (*p).to_owned()).collect();
    patterns.extend(req.ignore.iter().cloned());
    let ignore = globs(&patterns);
    let mut changed: Vec<String> = match &req.files {
        Some(files) => files.clone(),
        None => local_changes(project, &merge_base),
    }
    .into_iter()
    .filter(|f| !ignore.is_match(f))
    .collect();
    changed.sort();
    changed.dedup();

    let stale = insight::stale(project, &topic)?;
    let stale: Vec<(String, String)> = stale["checks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["stale"] == true)
        .map(|r| (s(r, "id").to_owned(), s(r, "reason").to_owned()))
        .collect();
    let receipt_values = verify::receipts(project, &topic)
        .map_err(|e| WorkError::Invalid(format!("guard.json: {e}")))?;
    let receipts: Vec<ReceiptFact> = receipt_values
        .into_iter()
        .map(|receipt| {
            let stale = verify::stale(project, &receipt).unwrap_or(true);
            ReceiptFact { receipt, stale }
        })
        .collect();

    // Every topic file, as `validate --against`: an id may move between topics (S7).
    let found = scan::discover_scope(Some(project))
        .map_err(|e| WorkError::Failed(format!("{DEFAULT_ROOT}: {e}")))?;
    let removed = against::check_against(&found.files, found.root.as_deref(), &base)
        .map_err(WorkError::Invalid)?
        .into_iter()
        .filter(crate::Diagnostic::is_error)
        .map(|d| d.message.clone())
        .collect();

    let list = |k: &str| doc[k].as_array().cloned().unwrap_or_default();
    let related = context::related(&all, &topic, &changed);
    let facts = Facts {
        topic,
        file,
        refs: doc["refs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|r| r.as_str().map(str::to_owned))
            .collect(),
        checks: list("checks"),
        open_items: list("open_items"),
        changed,
        stale,
        receipts,
        invalid,
        removed,
        description: req.description.clone(),
        decisions: context::in_force(doc).into_iter().cloned().collect(),
        affects_required: doc["language"].is_string(),
        related,
    };
    let mut out = evaluate(&facts, req.mode);
    if doc["delivery"].is_object() {
        let doc: Insight =
            serde_json::from_value(doc.clone()).map_err(|e| WorkError::Failed(e.to_string()))?;
        add_flow(project, &doc, &facts, req.mode, &mut out);
    }
    out["match"] = json!({"by": by, "value": value});
    out["base"] = json!(base);
    out["merge_base"] = json!(merge_base);
    out["head"] = json!(git(project, &["rev-parse", "HEAD"]).map(|s| s.trim().to_owned()));
    Ok(out)
}
