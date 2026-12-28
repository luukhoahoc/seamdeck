//! Agent context (spec 04 §3.1, D14): what an agent reads about the topic it works on, and the
//! three things it may write back: a decision, a check verdict, an open item. Only `docs/insights/` of the project is read or written (D13);
//! nothing about the user is kept here.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value, json};

use crate::canonical::sorted_pretty;
use crate::diagnostic::Diagnostic;
use crate::flow;
use crate::gate;
use crate::insight::{self, git};
use crate::language::{self, Language};
use crate::model::{Actor, Affect, OpenItemKind, Status};
use crate::scan::{self, DEFAULT_ROOT, INSIGHT_FILE};
use crate::validate::{self, is_timestamp_or_date};
use crate::work::WorkError;

/// About 1,500 tokens at 4 characters a token (BR-C03), counted on the compact JSON that is sent.
pub const MAX_CONTEXT_CHARS: usize = 6_000;
/// Goal text that stays even when the rest alone is over the budget.
const GOAL_FLOOR: usize = 300;
/// Lines of `flow.missing` kept in a context over budget; `seamdeck_gate` lists them all.
const MISSING_KEPT: usize = 3;

fn invalid(m: impl Into<String>) -> WorkError {
    WorkError::Invalid(m.into())
}

/// How the agent names the topic. Tried in this order: `topic`, `reference`, `branch` (BR-C01).
#[derive(Debug, Default, Clone)]
pub struct Selector {
    /// Topic id (`RL`) or its directory name (`login-rate-limit`).
    pub topic: Option<String>,
    /// An exact `refs` entry, e.g. `crm#12`.
    pub reference: Option<String>,
    /// A branch name; when all three are empty, the project's current branch.
    pub branch: Option<String>,
}

/// The git top level of `dir`, or `dir` itself when it is not in a git repository.
pub fn project_root(dir: &Path) -> PathBuf {
    git(dir, &["rev-parse", "--show-toplevel"])
        .map(|s| PathBuf::from(s.trim()))
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| dir.to_path_buf())
}

fn current_branch(project: &Path) -> Option<String> {
    git(project, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_owned())
        .filter(|b| !b.is_empty() && b != "HEAD")
}

/// Leading number of the last branch segment: `feat/12-login` → `12`.
fn branch_iid(branch: &str) -> Option<&str> {
    let last = branch.rsplit('/').next()?;
    let end = last
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(last.len());
    (end > 0).then(|| &last[..end])
}

fn ref_iid(r: &str) -> Option<&str> {
    r.rsplit_once(['#', '!']).map(|(_, n)| n)
}

pub(crate) fn topics(all: &Value) -> Vec<&Value> {
    all["topics"]
        .as_array()
        .map(|a| a.iter().collect())
        .unwrap_or_default()
}

fn topic_dir(t: &Value) -> &str {
    t["dir"].as_str().unwrap_or("")
}

fn names_topic(t: &Value, name: &str) -> bool {
    t["insight"]["topic"].as_str() == Some(name) || topic_dir(t) == name
}

pub(crate) fn summary(t: &Value) -> Value {
    json!({
        "topic": t["insight"]["topic"],
        "dir": topic_dir(t),
        "refs": t["insight"]["refs"],
        "goal": t["insight"]["brief"]["goal"],
    })
}

/// Which topics the selector names, and how it was read.
pub(crate) fn select<'a>(
    project: &Path,
    all: &'a Value,
    sel: &Selector,
) -> (String, String, Vec<&'a Value>) {
    let list = topics(all);
    if let Some(name) = sel.topic.as_deref().filter(|s| !s.is_empty()) {
        let hits = list.into_iter().filter(|t| names_topic(t, name)).collect();
        return ("topic".into(), name.into(), hits);
    }
    if let Some(r) = sel.reference.as_deref().filter(|s| !s.is_empty()) {
        let hits = list
            .into_iter()
            .filter(|t| refs(t).any(|x| x == r))
            .collect();
        return ("ref".into(), r.into(), hits);
    }
    let Some(branch) = sel
        .branch
        .clone()
        .filter(|s| !s.is_empty())
        .or_else(|| current_branch(project))
    else {
        return ("branch".into(), String::new(), Vec::new());
    };
    let iid = branch_iid(&branch);
    let hits = list
        .into_iter()
        .filter(|t| refs(t).any(|r| r == branch || (iid.is_some() && ref_iid(r) == iid)))
        .collect();
    ("branch".into(), branch, hits)
}

fn refs(t: &Value) -> impl Iterator<Item = &str> {
    t["insight"]["refs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

/// `seamdeck.context`: brief, decisions in force, open items, check status of one topic, each
/// line with its source (BR-C02). No match or several matches return `topic: null` and why.
pub fn context(project: &Path, sel: &Selector) -> Result<Value, WorkError> {
    let all = insight::read(project)?;
    let (by, value, hits) = select(project, &all, sel);
    let unread: Vec<&Value> = all["errors"].as_array().into_iter().flatten().collect();
    let unread_note = (!unread.is_empty()).then(|| {
        format!(
            "{} topic file(s) could not be read and were skipped: {}",
            unread.len(),
            unread
                .iter()
                .filter_map(|e| e["file"].as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )
    });
    let t = match hits.as_slice() {
        [one] => *one,
        [] => {
            let reason = if value.is_empty() {
                "no topic, ref or branch given and the project has no current branch".to_owned()
            } else {
                format!("no topic in {DEFAULT_ROOT} matches {by} \"{value}\"")
            };
            let available: Vec<Value> = topics(&all).into_iter().take(50).map(summary).collect();
            return Ok(json!({
                "topic": null, "match": {"by": by, "value": value}, "reason": reason,
                "available": available, "unreadable": unread_note,
            }));
        }
        many => {
            return Ok(json!({
                "topic": null, "match": {"by": by, "value": value},
                "reason": format!("{} topics match {by} \"{value}\"; call again with one `topic`", many.len()),
                "candidates": many.iter().map(|t| summary(t)).collect::<Vec<_>>(),
                "unreadable": unread_note,
            }));
        }
    };
    let doc = &t["insight"];
    let id = doc["topic"].as_str().unwrap_or("").to_owned();
    let file = format!("{DEFAULT_ROOT}/{}", t["file"].as_str().unwrap_or(""));
    let at = |x: &Value| json!(format!("{file}#{}", x["id"].as_str().unwrap_or("")));

    let decisions = doc["decisions"].as_array().cloned().unwrap_or_default();
    let replaced: Vec<&str> = decisions
        .iter()
        .filter_map(|d| d["supersedes"].as_str())
        .collect();
    let in_force: Vec<Value> = decisions
        .iter()
        .filter(|d| !replaced.contains(&d["id"].as_str().unwrap_or("")))
        .map(|d| {
            let sources = d["sources"].as_array().filter(|s| !s.is_empty());
            json!({
                "id": d["id"], "decision": d["decision"], "why": d["why"], "at": d["at"],
                "by": d["by"], "replaces": d["supersedes"], "at_file": at(d),
                "source": sources.map_or(Value::Null, |s| Value::Array(s.clone())),
                "quote": d["quote"], "affects": d["affects"],
            })
        })
        .collect();
    let open: Vec<Value> = doc["open_items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|o| o["status"] == "open")
        .map(|o| {
            json!({"id": o["id"], "kind": o["kind"], "text": o["text"], "owner": o["owner"],
                   "blocks": o["blocks"], "source": at(o)})
        })
        .collect();

    let live: Vec<&Value> = doc["checks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["retired"] != true)
        .collect();
    let count = |s: &str| live.iter().filter(|c| c["status"] == s).count();
    let line = |c: &&Value| json!({"id": c["id"], "text": c["text"], "how": c["how"]});
    let stale = insight::stale(project, &id)?;
    let recheck: Vec<Value> = stale["checks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["stale"] == true)
        .map(|r| json!({"id": r["id"], "reason": r["reason"]}))
        .collect();
    let mut out = json!({
        "match": {"by": by, "value": value},
        "topic": id,
        "file": file,
        "refs": doc["refs"],
        "brief": doc["brief"],
        "decisions": in_force,
        "open_items": open,
        "checks": {
            "pass": count("pass"), "fail": count("fail"), "not_verified": count("not_verified"),
            "head": stale["head"],
            "need_recheck": recheck,
            "failing": live.iter().filter(|c| c["status"] == "fail").map(line).collect::<Vec<_>>(),
            "not_verified_list": live.iter().filter(|c| c["status"] == "not_verified").map(line).collect::<Vec<_>>(),
        },
        "unreadable": unread_note,
        "truncated": false,
    });
    if doc["delivery"].is_object() {
        let selector = Selector {
            topic: Some(id),
            ..Selector::default()
        };
        // No base branch to compare with: say so instead of losing the whole context.
        out["flow"] = flow::state(project, selector)
            .unwrap_or_else(|e| json!({"unavailable": e.to_string()}));
    }
    fit(&mut out);
    Ok(out)
}

/// Decisions of a topic that no later decision replaced.
pub(crate) fn in_force(doc: &Value) -> Vec<&Value> {
    let decisions: Vec<&Value> = doc["decisions"].as_array().into_iter().flatten().collect();
    let replaced: Vec<&str> = decisions
        .iter()
        .filter_map(|d| d["supersedes"].as_str())
        .collect();
    decisions
        .into_iter()
        .filter(|d| !replaced.contains(&d["id"].as_str().unwrap_or("")))
        .collect()
}

fn matches(patterns: &Value, files: &[String]) -> bool {
    let patterns: Vec<String> = patterns
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p.as_str().map(str::to_owned))
        .collect();
    let set = gate::globs(&patterns);
    files.iter().any(|f| set.is_match(f))
}

/// Decisions of other topics that touch `files`: one of its `affects` paths matches, or a check
/// of its topic covers one of them.
pub(crate) fn related(all: &Value, current: &str, files: &[String]) -> Vec<Value> {
    let mut out = Vec::new();
    for t in topics(all) {
        let doc = &t["insight"];
        if doc["topic"].as_str() == Some(current) {
            continue;
        }
        let covered = doc["checks"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|c| c["retired"] != true && matches(&c["covers"], files));
        for d in in_force(doc) {
            let affected = d["affects"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|a| matches(&a["paths"], files));
            if affected || covered {
                out.push(json!({
                    "topic": doc["topic"], "id": d["id"], "decision": d["decision"],
                    "why": d["why"], "by": d["by"], "at": d["at"],
                    "file": format!("{DEFAULT_ROOT}/{}", t["file"].as_str().unwrap_or("")),
                }));
            }
        }
    }
    out
}

/// What a writing agent needs on top of [`context`]: the language to write in, and
/// other topics' decisions about `files` (default: what the branch already changed).
pub fn add_language_and_related(
    project: &Path,
    out: &mut Value,
    files: Vec<String>,
    setting: Option<Language>,
) -> Result<(), WorkError> {
    let all = insight::read(project)?;
    let current = out["topic"].as_str().unwrap_or("").to_owned();
    let written = topics(&all)
        .into_iter()
        .find(|t| t["insight"]["topic"].as_str() == Some(current.as_str()))
        .and_then(|t| Language::parse(t["insight"]["language"].as_str()?));
    let language = written.or(setting);
    out["language"] = json!(language);
    out["writing"] = json!(language::language_line(language));
    let files = if files.is_empty() {
        gate::branch_changes(project)
    } else {
        files
    };
    out["related_decisions"] = json!(related(&all, &current, &files));
    fit(out);
    Ok(())
}

/// Shrink a context towards [`MAX_CONTEXT_CHARS`] (BR-C03): the long brief lists, the
/// not-verified list, other topics' decisions, the flow's missing lines, the extras of each
/// decision, then the goal. A decision's text and reason and the open items are never cut, so a
/// topic with many of them stays over.
fn fit(out: &mut Value) {
    let size = |v: &Value| v.to_string().len();
    if size(out) <= MAX_CONTEXT_CHARS {
        return;
    }
    out["truncated"] = json!(true);
    for key in ["actors", "out_of_scope", "in_scope"] {
        if let Some(b) = out["brief"].as_object_mut() {
            b.remove(key);
        }
        if size(out) <= MAX_CONTEXT_CHARS {
            return;
        }
    }
    while size(out) > MAX_CONTEXT_CHARS {
        match out["checks"]["not_verified_list"].as_array_mut() {
            Some(list) if !list.is_empty() => list.pop(),
            _ => break,
        };
    }
    while size(out) > MAX_CONTEXT_CHARS {
        match out
            .get_mut("related_decisions")
            .and_then(Value::as_array_mut)
        {
            Some(list) if !list.is_empty() => list.pop(),
            _ => break,
        };
    }
    if size(out) > MAX_CONTEXT_CHARS
        && let Some(list) = out
            .get_mut("flow")
            .and_then(|f| f.get_mut("missing"))
            .and_then(Value::as_array_mut)
        && list.len() > MISSING_KEPT
    {
        let more = list.len() - MISSING_KEPT;
        list.truncate(MISSING_KEPT);
        out["flow"]["missing_more"] = json!(more);
    }
    // `file` names the record that still has them.
    for key in ["decisions", "related_decisions"] {
        if size(out) <= MAX_CONTEXT_CHARS {
            return;
        }
        for d in out
            .get_mut(key)
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
            .filter_map(Value::as_object_mut)
        {
            d.remove("at_file");
            d.remove("at");
            // The quote is the only proof a decision without a link has.
            if d.get("source").is_some_and(|s| !s.is_null()) {
                d.remove("quote");
            }
            // Of the places a decision touches, the ones still to do are work left.
            if let Some(Value::Array(places)) = d.remove("affects") {
                let todo: Vec<Value> = places
                    .iter()
                    .filter(|a| a["status"] == "todo")
                    .map(|a| json!({"place": a["place"], "status": "todo"}))
                    .collect();
                if !todo.is_empty() {
                    d.insert("affects".into(), json!(todo));
                }
            }
        }
    }
    let over = size(out).saturating_sub(MAX_CONTEXT_CHARS);
    if over > 0
        && let Some(goal) = out["brief"]["goal"].as_str()
    {
        let length = goal.chars().count();
        let keep = length.saturating_sub(over + 1).max(GOAL_FLOOR);
        if keep < length {
            let cut: String = goal.chars().take(keep).collect();
            out["brief"]["goal"] = json!(format!("{cut}…"));
        }
    }
}

// ---- writes ----

/// A new decision from an agent (`seamdeck.record_decision`).
#[derive(Debug, Clone)]
pub struct NewDecision {
    pub decision: String,
    pub why: String,
    pub sources: Vec<String>,
    pub supersedes: Option<String>,
    pub by: Actor,
    pub quote: Option<String>,
    pub affects: Option<Vec<Affect>>,
}

/// A new verdict on one check (`seamdeck.record_check`).
#[derive(Debug, Clone)]
pub struct CheckUpdate {
    pub id: String,
    pub status: Status,
    pub evidence: Vec<String>,
    pub commit: Option<String>,
    pub checked_at: Option<String>,
    pub by: Actor,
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

fn next_decision_id(decisions: &[Value]) -> String {
    let max = decisions
        .iter()
        .filter_map(|d| d["id"].as_str()?.strip_prefix("D-")?.parse::<u32>().ok())
        .max()
        .unwrap_or(0);
    format!("D-{:02}", max + 1)
}

/// `seamdeck.record_decision`: append a decision (BR-N07: append-only, `supersedes` replaces).
pub fn record_decision(project: &Path, topic: &str, d: NewDecision) -> Result<Value, WorkError> {
    if d.decision.trim().is_empty() || d.why.trim().is_empty() {
        return Err(invalid("decision and why must not be empty"));
    }
    edit(project, topic, |doc| {
        let id = push_decision(doc, &d)?;
        Ok(json!({"id": id, "replaces": d.supersedes}))
    })
}

/// Append `d` to `doc.decisions`; the new id.
fn push_decision(doc: &mut Value, d: &NewDecision) -> Result<String, WorkError> {
    let list = doc
        .get_mut("decisions")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| invalid("decisions is not a list"))?;
    if let Some(old) = &d.supersedes {
        if !list.iter().any(|x| x["id"] == old.as_str()) {
            return Err(invalid(format!("no decision {old} to replace")));
        }
        if let Some(newer) = list.iter().find(|x| x["supersedes"] == old.as_str()) {
            return Err(invalid(format!(
                "{old} was already replaced by {}; replace that one instead",
                newer["id"].as_str().unwrap_or("?")
            )));
        }
    }
    let id = next_decision_id(list);
    let mut entry = Map::new();
    entry.insert("id".into(), json!(id));
    entry.insert("decision".into(), json!(d.decision.trim()));
    entry.insert("why".into(), json!(d.why.trim()));
    entry.insert("at".into(), json!(now()));
    entry.insert(
        "by".into(),
        serde_json::to_value(&d.by).unwrap_or(Value::Null),
    );
    if let Some(old) = &d.supersedes {
        entry.insert("supersedes".into(), json!(old));
    }
    if !d.sources.is_empty() {
        entry.insert("sources".into(), json!(d.sources));
    }
    if let Some(quote) = &d.quote {
        entry.insert("quote".into(), json!(quote.trim()));
    }
    if let Some(affects) = &d.affects {
        entry.insert("affects".into(), json!(affects));
    }
    list.push(Value::Object(entry));
    Ok(id)
}

/// `seamdeck.record_affect`: add a place to a decision, or update the one with the same name.
/// The decision text stays append-only; only the sync state of a place moves.
pub fn record_affect(
    project: &Path,
    topic: &str,
    decision: &str,
    affect: Affect,
) -> Result<Value, WorkError> {
    edit(project, topic, |doc| {
        let entry = doc
            .get_mut("decisions")
            .and_then(Value::as_array_mut)
            .and_then(|l| l.iter_mut().find(|d| d["id"] == decision))
            .and_then(Value::as_object_mut)
            .ok_or_else(|| invalid(format!("no decision {decision} in this topic")))?;
        let places = entry
            .entry("affects")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| invalid("affects is not a list"))?;
        let value = json!(affect);
        match places.iter_mut().find(|p| p["place"] == value["place"]) {
            Some(old) => *old = value,
            None => places.push(value),
        }
        Ok(json!({"decision": decision, "place": affect.place, "status": affect.status}))
    })
}

/// A change to the open items of a topic (`seamdeck.record_open_item`).
#[derive(Debug, Clone)]
pub enum OpenItemChange {
    /// A question, assumption, blocker or risk the agent cannot settle alone.
    Add {
        kind: OpenItemKind,
        text: String,
        /// BE / BA / QC / PO / a name: who can answer it.
        owner: String,
        /// Check ids that cannot be verified until this is resolved (BR-N05).
        blocks: Vec<String>,
    },
    /// Close an open item. When the answer is a choice, `decision` records it in the same write
    /// (BR-N06) and the resolution names the new decision.
    Resolve {
        id: String,
        resolution: String,
        decision: Option<NewDecision>,
    },
}

/// `seamdeck.record_open_item`: add an open item (`OI-NN`) or resolve one. Same locked,
/// validated write as the other two (BR-C04).
pub fn record_open_item(
    project: &Path,
    topic: &str,
    change: OpenItemChange,
) -> Result<Value, WorkError> {
    match &change {
        OpenItemChange::Add { text, owner, .. }
            if text.trim().is_empty() || owner.trim().is_empty() =>
        {
            return Err(invalid("text and owner must not be empty (BR-N06)"));
        }
        OpenItemChange::Resolve { resolution, .. } if resolution.trim().is_empty() => {
            return Err(invalid("a resolved open item needs a resolution (BR-N06)"));
        }
        OpenItemChange::Resolve {
            decision: Some(d), ..
        } if d.decision.trim().is_empty() || d.why.trim().is_empty() => {
            return Err(invalid("decision and why must not be empty"));
        }
        _ => {}
    }
    edit(project, topic, |doc| {
        let decision = match &change {
            OpenItemChange::Resolve {
                decision: Some(d), ..
            } => Some(push_decision(doc, d)?),
            _ => None,
        };
        let list = doc
            .get_mut("open_items")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| invalid("open_items is not a list"))?;
        match change {
            OpenItemChange::Add {
                kind,
                text,
                owner,
                blocks,
            } => {
                let max = list
                    .iter()
                    .filter_map(|o| o["id"].as_str()?.strip_prefix("OI-")?.parse::<u32>().ok())
                    .max()
                    .unwrap_or(0);
                let id = format!("OI-{:02}", max + 1);
                let mut entry = Map::new();
                entry.insert("id".into(), json!(id));
                entry.insert(
                    "kind".into(),
                    serde_json::to_value(kind).unwrap_or(Value::Null),
                );
                entry.insert("text".into(), json!(text.trim()));
                entry.insert("owner".into(), json!(owner.trim()));
                entry.insert("status".into(), json!("open"));
                if !blocks.is_empty() {
                    entry.insert("blocks".into(), json!(blocks));
                }
                list.push(Value::Object(entry));
                Ok(json!({"id": id, "status": "open"}))
            }
            OpenItemChange::Resolve { id, resolution, .. } => {
                let item = list
                    .iter_mut()
                    .find(|o| o["id"] == id.as_str())
                    .and_then(Value::as_object_mut)
                    .ok_or_else(|| invalid(format!("no open item {id} in this topic")))?;
                if item.get("status") == Some(&json!("resolved")) {
                    return Err(invalid(format!("{id} is already resolved")));
                }
                let resolution = match &decision {
                    Some(d) => format!("{} ({d})", resolution.trim()),
                    None => resolution.trim().to_owned(),
                };
                item.insert("status".into(), json!("resolved"));
                item.insert("resolution".into(), json!(resolution));
                Ok(json!({"id": id, "status": "resolved", "decision": decision}))
            }
        }
    })
}

/// In a topic with a project flow, a verdict must say which session gave it: the reviewer has to
/// be another one. Both the new session and the one it overwrites are kept.
fn remember_builder(doc: &mut Value, u: &CheckUpdate) -> Result<(), WorkError> {
    if !doc["delivery"].is_object() {
        return Ok(());
    }
    let session = u.by.session.as_deref().ok_or_else(|| {
        invalid(
            "this topic uses the project flow, so a check needs the session that verified it, and \
             this host did not send one; pass `session` (the shell usually has it, e.g. \
             $CODEX_THREAD_ID or $CLAUDE_CODE_SESSION_ID)",
        )
    })?;
    let before = doc["checks"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|c| c["id"] == u.id.as_str())
        .and_then(|c| c["by"]["session"].as_str())
        .map(str::to_owned);
    add_builders(doc, before.iter().map(String::as_str).chain([session]));
    Ok(())
}

fn add_builders<'a>(doc: &mut Value, sessions: impl Iterator<Item = &'a str>) {
    let list = &mut doc["delivery"]["builders"];
    if !list.is_array() {
        *list = json!([]);
    }
    for s in sessions {
        if let Some(l) = list.as_array_mut()
            && !l.iter().any(|x| x == s)
        {
            l.push(json!(s));
        }
    }
}

/// Before a test report overwrites a verdict: remember who gave it, so it still cannot review.
pub(crate) fn keep_builder(doc: &mut Value, id: &str) {
    let before = doc["checks"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|c| c["id"] == id)
        .and_then(|c| c["by"]["session"].as_str())
        .map(str::to_owned);
    if doc["delivery"].is_object()
        && let Some(session) = before
    {
        add_builders(doc, [session.as_str()].into_iter());
    }
}

/// Put a verdict on a check: `pass`/`fail` carry commit, time and author, anything else none.
pub(crate) fn set_verdict(
    check: &mut serde_json::Map<String, Value>,
    status: Status,
    evidence: &[String],
    commit: Option<&str>,
    checked_at: Option<&str>,
    by: &Actor,
) {
    check.insert(
        "status".into(),
        serde_json::to_value(status).unwrap_or(Value::Null),
    );
    check.insert("evidence".into(), json!(evidence));
    for k in ["commit", "checked_at", "by"] {
        check.remove(k);
    }
    if matches!(status, Status::Pass | Status::Fail) {
        check.insert("commit".into(), json!(commit));
        check.insert(
            "checked_at".into(),
            json!(checked_at.map_or_else(now, str::to_owned)),
        );
        check.insert("by".into(), serde_json::to_value(by).unwrap_or(Value::Null));
    }
}

/// `seamdeck.record_check`: set the verdict of one check. `pass`/`fail` need evidence (BR-N03)
/// and the commit it was checked at; `not_verified` clears the old verdict.
pub fn record_check(project: &Path, topic: &str, u: CheckUpdate) -> Result<Value, WorkError> {
    let judged = matches!(u.status, Status::Pass | Status::Fail);
    if judged && u.evidence.is_empty() {
        return Err(invalid(
            "BR-N03: pass/fail needs at least one evidence link; nothing was written",
        ));
    }
    if judged && u.commit.as_deref().is_none_or(str::is_empty) {
        return Err(invalid(
            "pass/fail needs the commit it was checked at; nothing was written",
        ));
    }
    if let Some(c) = &u.commit
        && !insight::is_sha(c)
    {
        return Err(invalid(format!("commit \"{c}\" is not a commit id")));
    }
    if let Some(at) = &u.checked_at
        && !is_timestamp_or_date(at)
    {
        return Err(invalid(format!(
            "checked_at \"{at}\" is not an RFC 3339 date-time or a YYYY-MM-DD date"
        )));
    }
    edit(project, topic, |doc| {
        remember_builder(doc, &u)?;
        let check = doc
            .get_mut("checks")
            .and_then(Value::as_array_mut)
            .and_then(|l| l.iter_mut().find(|c| c["id"] == u.id.as_str()))
            .and_then(Value::as_object_mut)
            .ok_or_else(|| invalid(format!("no check {} in this topic", u.id)))?;
        if check.get("retired") == Some(&json!(true)) {
            return Err(invalid(format!(
                "{} is retired; it cannot get a verdict",
                u.id
            )));
        }
        let was = check.get("status").cloned().unwrap_or(Value::Null);
        set_verdict(
            check,
            u.status,
            &u.evidence,
            u.commit.as_deref(),
            u.checked_at.as_deref(),
            &u.by,
        );
        Ok(json!({"id": u.id, "was": was, "status": check["status"]}))
    })
}

/// Locked read-change-validate-write of one topic file. The edit sees the file as JSON so
/// unknown fields survive; the result is canonical (BR-Q11) and must pass the validator, else
/// nothing is written (BR-C04).
pub(crate) fn edit(
    project: &Path,
    topic: &str,
    change: impl FnOnce(&mut Value) -> Result<Value, WorkError>,
) -> Result<Value, WorkError> {
    let all = insight::read(project)?;
    let hits: Vec<&Value> = topics(&all)
        .into_iter()
        .filter(|t| names_topic(t, topic))
        .collect();
    let t = match hits.as_slice() {
        [one] => *one,
        [] => {
            let broken = all["errors"].as_array().is_some_and(|e| !e.is_empty());
            return Err(invalid(format!(
                "no readable topic {topic} in {DEFAULT_ROOT}{}",
                if broken {
                    " (some topic files have errors; run seamdeck validate)"
                } else {
                    ""
                }
            )));
        }
        _ => {
            return Err(invalid(format!(
                "{topic} names several topics; use the directory name"
            )));
        }
    };
    let rel = t["file"].as_str().unwrap_or_default().to_owned();
    let path = insight::topic_path(project, &rel, false, false)?;
    let dir = path.parent().unwrap_or(project).to_path_buf();
    let failed = |e: std::io::Error| WorkError::Failed(format!("{rel}: {e}"));

    let lock = File::open(&dir).map_err(failed)?;
    lock.lock().map_err(failed)?;
    let src = scan::read_insight(&path).map_err(failed)?;
    let mut doc: Value = serde_json::from_str(&src).map_err(|e| invalid(format!("{rel}: {e}")))?;
    if !doc.is_object() {
        return Err(invalid(format!("{rel}: not a JSON object")));
    }
    let result = change(&mut doc)?;
    let text = sorted_pretty(doc);
    let parsed = validate::validate_source(&path, &text).map_err(|diags| {
        let errors: Vec<String> = diags
            .iter()
            .filter(|d| d.is_error())
            .map(|d| format!("[{}] {} {}", d.rule, d.pointer, d.message))
            .collect();
        invalid(format!(
            "the change breaks {rel}, nothing was written: {}",
            errors.join("; ")
        ))
    })?;
    let tmp = dir.join(format!(".{INSIGHT_FILE}.{}.tmp", std::process::id()));
    let write = || -> std::io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        fs::rename(&tmp, &path)
    };
    if let Err(e) = write() {
        let _ = fs::remove_file(&tmp);
        return Err(failed(e));
    }
    drop(lock);
    let warnings: Vec<String> = parsed.warnings.iter().map(Diagnostic::to_string).collect();
    Ok(json!({"written": format!("{DEFAULT_ROOT}/{rel}"), "result": result, "warnings": warnings}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_context_over_budget_keeps_a_few_missing_lines_and_counts_the_rest() {
        let lines: Vec<Value> = (0..16)
            .map(|n| json!({"rule": "r", "message": "m".repeat(500), "ids": [n]}))
            .collect();
        let mut out = json!({"brief": {"goal": "g"}, "flow": {"step": "build", "missing": lines}});
        fit(&mut out);
        fit(&mut out);
        assert_eq!(
            out["flow"]["missing"].as_array().unwrap().len(),
            MISSING_KEPT
        );
        assert_eq!(out["flow"]["missing_more"], 13);
        assert_eq!(out["brief"]["goal"], "g");
    }
}
