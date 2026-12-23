//! Reads and writes the project flow of a topic. The rules are in [`crate::delivery`]; this
//! module feeds them from git and records what people and agents decide.

use std::path::Path;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::context::{Selector, edit, now};
use crate::delivery::{self, Moved, Signals};
use crate::gate::{self, Facts, Mode};
use crate::insight::{git, is_sha};
use crate::model::{
    Actor, Approval, ApprovalGate, ApprovalVia, Delivery, DeliveryPlan, Insight, Level, Review,
    ReviewVerdict,
};
use crate::work::WorkError;

/// One change to the flow, as an agent or the CLI sends it.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Change {
    /// Start the flow, or change its level.
    Level {
        level: Level,
        reason: String,
    },
    Plan(DeliveryPlan),
    Approve {
        gate: ApprovalGate,
        quote: Option<String>,
        /// What the person was shown. Refused when the topic has changed since.
        subject: Option<String>,
    },
    Review {
        verdict: ReviewVerdict,
        #[serde(default)]
        findings: Vec<String>,
        commit: String,
        #[serde(default)]
        evidence: Vec<String>,
    },
    Release {
        release: String,
    },
}

fn invalid(m: impl Into<String>) -> WorkError {
    WorkError::Invalid(m.into())
}

/// Covered files whose content is not what it was at `commit`, in HEAD or on disk. HEAD is compared
/// too: restoring a file on disk must not hide a commit nobody reviewed. Content decides, not
/// history, so a rebase or squash merge of the same code keeps the review. A topic whose checks
/// cover nothing is held to every file the gate looks at.
fn moved(project: &Path, commit: &str, covers: &[String]) -> Moved {
    let spec = format!("{commit}^{{commit}}");
    if !is_sha(commit) || git(project, &["rev-parse", "--verify", "--quiet", &spec]).is_none() {
        return Moved::Unknown(format!("commit {commit:.7} is not in this repository"));
    }
    let covered = gate::globs(covers);
    let ignored = gate::globs(&gate::DEFAULT_IGNORE.map(str::to_owned));
    let diff = ["diff", "--name-only", "--no-renames", commit, "HEAD", "--"];
    let Some(in_head) = git(project, &diff) else {
        return Moved::Unknown(format!("commit {commit:.7} cannot be compared with HEAD"));
    };
    let mut files: Vec<String> = gate::local_changes(project, commit)
        .into_iter()
        .chain(in_head.lines().map(str::to_owned))
        .filter(|f| !ignored.is_match(f) && (covers.is_empty() || covered.is_match(f)))
        .collect();
    files.sort();
    files.dedup();
    if files.is_empty() {
        Moved::No
    } else {
        Moved::Files(files)
    }
}

/// `violations` are those of the full gate, before the flow adds its own.
pub(crate) fn signals(
    project: &Path,
    doc: &Insight,
    facts: &Facts,
    violations: Vec<Value>,
) -> Signals {
    let covers: Vec<String> = doc
        .checks
        .iter()
        .filter(|c| c.retired != Some(true))
        .flat_map(|c| c.covers.iter().flatten().cloned())
        .collect();
    let since = |commit: Option<&str>| commit.map_or(Moved::No, |c| moved(project, c, &covers));
    let d = doc.delivery.as_ref();
    Signals {
        gate: violations,
        changed: facts.changed.len(),
        stale: facts.stale.iter().map(|(id, _)| id.clone()).collect(),
        head: git(project, &["rev-parse", "HEAD"]).map(|s| s.trim().to_owned()),
        since_review: since(d.and_then(|d| Some(d.review.as_ref()?.commit.as_str()))),
        since_final: since(
            d.and_then(|d| delivery::last_approval(d, ApprovalGate::Final))
                .map(|a| a.subject.as_str()),
        ),
    }
}

/// The flow state of one topic: `null` when the topic has none.
pub fn state(project: &Path, selector: Selector) -> Result<Value, WorkError> {
    let report = gate::gate(
        project,
        &gate::Request {
            selector,
            base: None,
            mode: Mode::Full,
            ignore: Vec::new(),
            description: None,
            files: None,
        },
    )?;
    if report["topic"].is_null() {
        return Err(invalid(report["reason"].as_str().unwrap_or("no topic")));
    }
    Ok(report["flow"].clone())
}

pub fn topic_state(project: &Path, topic: &str) -> Result<Value, WorkError> {
    let selector = Selector {
        topic: Some(topic.to_owned()),
        ..Selector::default()
    };
    state(project, selector)
}

/// Record one change with the same locked, validated write as every other one. Nothing is
/// written when it is refused.
pub fn record(
    project: &Path,
    topic: &str,
    change: Change,
    via: ApprovalVia,
    by: Actor,
) -> Result<Value, WorkError> {
    // An approval only counts for the step the topic is waiting at.
    let head = match &change {
        Change::Approve { gate, .. } => {
            let now = topic_state(project, topic)?;
            if now["gate"] != gate.name() {
                return Err(invalid(format!(
                    "the topic is at step {}, not waiting for the {} approval; nothing was written",
                    now["step"].as_str().unwrap_or("none"),
                    gate.name()
                )));
            }
            git(project, &["rev-parse", "HEAD"]).map(|s| s.trim().to_owned())
        }
        Change::Review { commit, .. } => {
            if let Moved::Unknown(why) = moved(project, commit, &[]) {
                return Err(invalid(format!("{why}; nothing was written")));
            }
            None
        }
        _ => None,
    };
    edit(project, topic, |raw| {
        let doc: Insight =
            serde_json::from_value(raw.clone()).map_err(|e| WorkError::Failed(e.to_string()))?;
        let mut next = apply(&doc, change, via, by, head.as_deref())?;
        // Keep who built it even when the topic had verdicts before it had a flow.
        remember(&mut next, delivery::builders(&doc));
        merge(raw, &next)?;
        Ok(json!({"level": next.level}))
    })
}

/// Write the typed delivery back without dropping fields this version does not know.
fn merge(raw: &mut Value, next: &Delivery) -> Result<(), WorkError> {
    let typed = serde_json::to_value(next).map_err(|e| WorkError::Failed(e.to_string()))?;
    let slot = &mut raw["delivery"];
    if !slot.is_object() {
        *slot = json!({});
    }
    for (k, v) in typed.as_object().into_iter().flatten() {
        slot[k] = v.clone();
    }
    Ok(())
}

pub(crate) fn remember(d: &mut Delivery, sessions: Vec<&str>) {
    let list = d.builders.get_or_insert_default();
    for s in sessions {
        if !list.iter().any(|x| x == s) {
            list.push(s.to_owned());
        }
    }
    if list.is_empty() {
        d.builders = None;
    }
}

fn apply(
    doc: &Insight,
    change: Change,
    via: ApprovalVia,
    by: Actor,
    head: Option<&str>,
) -> Result<Delivery, WorkError> {
    if let Change::Level { level, reason } = change {
        let reason = reason.trim().to_owned();
        return Ok(match doc.delivery.clone() {
            Some(d) => Delivery { level, reason, ..d },
            None => Delivery {
                level,
                reason,
                plan: None,
                approvals: None,
                review: None,
                builders: None,
                release: None,
            },
        });
    }
    let mut d = doc.delivery.clone().ok_or_else(|| {
        invalid("this topic has no flow yet; record its level first (action level)")
    })?;
    match change {
        Change::Level { .. } => {}
        Change::Plan(plan) => d.plan = Some(plan),
        Change::Approve {
            gate,
            quote,
            subject,
        } => {
            let current = delivery::subject(doc, gate, head)
                .ok_or_else(|| invalid("there is nothing to approve"))?;
            if subject.is_some_and(|s| s != current) {
                return Err(invalid(format!(
                    "the {} changed after it was shown; show it again before asking",
                    gate.name()
                )));
            }
            d.approvals.get_or_insert_default().push(Approval {
                gate,
                subject: current,
                via,
                quote: quote.map(|q| q.trim().to_owned()),
                at: now(),
            });
        }
        Change::Review {
            verdict,
            findings,
            commit,
            evidence,
        } => {
            let session = by.session.as_deref().ok_or_else(|| {
                invalid(
                    "a review needs a session id and this host did not send one; pass `session` \
                     (the shell usually has it, e.g. $CODEX_THREAD_ID or $CLAUDE_CODE_SESSION_ID)",
                )
            })?;
            if delivery::builders(doc).contains(&session) {
                return Err(invalid(format!(
                    "session {session} recorded checks on this topic, so its review is not \
                     independent; start a fresh subagent and let it record the review itself (when \
                     the host gives it no session of its own, it passes `subagent`)"
                )));
            }
            let asked = d.review.as_ref().is_some_and(|r| {
                r.verdict == ReviewVerdict::Changes && r.by.session.as_deref() == Some(session)
            });
            if asked && verdict == ReviewVerdict::Pass {
                return Err(invalid(format!(
                    "session {session} asked for the changes, so it cannot pass them; start \
                     another fresh subagent for this review"
                )));
            }
            d.review = Some(Review {
                verdict,
                findings,
                commit,
                evidence,
                by,
                at: now(),
            });
        }
        Change::Release { release } => d.release = Some(release),
    }
    Ok(d)
}
