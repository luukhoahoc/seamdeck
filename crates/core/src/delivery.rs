//! The project flow of one topic: spec, plan, build, verify, review, release, with the points
//! where a person approves. The current step is never stored: [`steps`] derives it from the topic
//! and from what git and the gate say ([`Signals`]), so it cannot drift from the work.

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::canonical::sorted_pretty;
use crate::model::{
    Approval, ApprovalGate, Check, Delivery, Insight, Layer, Level, OpenItemKind, OpenItemStatus,
    ReviewVerdict, Status,
};

/// Gate rules that ask for a new verdict, not for a code change.
const VERIFY_RULES: [&str; 7] = [
    "check.unverified",
    "check.stale",
    "evidence.missing_scope",
    "evidence.blocked",
    "evidence.missing",
    "evidence.unproven",
    "delivery.unverified",
];

/// What happened to the files the checks cover since a commit.
#[derive(Debug, Clone, Default, PartialEq)]
pub enum Moved {
    #[default]
    No,
    Files(Vec<String>),
    /// Git cannot tell, with the reason. Never read as "nothing moved".
    Unknown(String),
}

/// What [`steps`] needs from outside the topic file.
#[derive(Debug, Clone, Default)]
pub struct Signals {
    /// Violations of the full gate, without the ones this module adds.
    pub gate: Vec<Value>,
    /// Number of changed files the gate looked at.
    pub changed: usize,
    /// Ids of checks whose verdict is older than the code they cover.
    pub stale: Vec<String>,
    pub head: Option<String>,
    pub since_review: Moved,
    pub since_final: Moved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Spec,
    ApproveDirection,
    Plan,
    ApprovePlan,
    Proof,
    ApproveProof,
    Build,
    Verify,
    Review,
    ApproveFinal,
    Release,
    Done,
}

impl Step {
    pub fn name(self) -> &'static str {
        match self {
            Self::Spec => "spec",
            Self::ApproveDirection => "approve_direction",
            Self::Plan => "plan",
            Self::ApprovePlan => "approve_plan",
            Self::Proof => "proof",
            Self::ApproveProof => "approve_proof",
            Self::Build => "build",
            Self::Verify => "verify",
            Self::Review => "review",
            Self::ApproveFinal => "approve_final",
            Self::Release => "release",
            Self::Done => "done",
        }
    }

    /// Who has to act: `human`, `agent`, `other_agent` (one that did not build it, such as a fresh subagent) or `nobody`.
    pub fn turn(self) -> &'static str {
        match self.gate() {
            Some(_) => "human",
            None if self == Self::Review => "other_agent",
            None if self == Self::Done => "nobody",
            None => "agent",
        }
    }

    /// The approval this step waits for.
    pub fn gate(self) -> Option<ApprovalGate> {
        match self {
            Self::ApproveDirection => Some(ApprovalGate::Direction),
            Self::ApprovePlan => Some(ApprovalGate::Plan),
            Self::ApproveProof => Some(ApprovalGate::Proof),
            Self::ApproveFinal => Some(ApprovalGate::Final),
            _ => None,
        }
    }
}

/// One step and what is still missing from it, in the shape of a gate violation.
#[derive(Debug, Clone)]
pub struct StepReport {
    pub step: Step,
    pub missing: Vec<Value>,
}

fn problem(rule: &str, message: String, fix: &str, ids: &[&str]) -> Value {
    json!({"rule": rule, "message": message, "fix": fix, "ids": ids})
}

fn digest(v: Value) -> String {
    let hash = Sha256::digest(sorted_pretty(v).as_bytes());
    let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
    format!("sha256:{hex}")
}

fn live(doc: &Insight) -> impl Iterator<Item = &Check> {
    doc.checks.iter().filter(|c| c.retired != Some(true))
}

/// What a direction approval is tied to: the level, the brief and the meaning of every check.
/// Verdicts and `covers` are left out, because building the work changes them.
pub fn direction_subject(doc: &Insight) -> String {
    let mut checks: Vec<&Check> = doc.checks.iter().collect();
    checks.sort_by(|a, b| a.id.cmp(&b.id));
    let checks: Vec<Value> = checks
        .into_iter()
        .map(|c| {
            json!({"id": c.id, "text": c.text, "layer": c.layer, "how": c.how,
                   "retired": c.retired == Some(true)})
        })
        .collect();
    let level = doc.delivery.as_ref().map(|d| d.level);
    digest(json!({"level": level, "brief": doc.brief, "checks": checks}))
}

/// What a plan or proof approval is tied to. `None` when there is no plan.
pub fn plan_subject(doc: &Insight) -> Option<String> {
    let plan = doc.delivery.as_ref()?.plan.as_ref()?;
    Some(digest(json!(plan)))
}

/// What approving `gate` now would be tied to.
pub fn subject(doc: &Insight, gate: ApprovalGate, head: Option<&str>) -> Option<String> {
    match gate {
        ApprovalGate::Direction => Some(direction_subject(doc)),
        ApprovalGate::Plan | ApprovalGate::Proof => plan_subject(doc),
        ApprovalGate::Final => head.map(str::to_owned),
    }
}

/// The last approval of `gate`; earlier ones are history.
pub fn last_approval(d: &Delivery, gate: ApprovalGate) -> Option<&Approval> {
    d.approvals.iter().flatten().rev().find(|a| a.gate == gate)
}

/// Every session that recorded a verdict on this topic, including overwritten ones.
pub fn builders(doc: &Insight) -> Vec<&str> {
    let recorded = doc
        .delivery
        .iter()
        .flat_map(|d| d.builders.iter().flatten());
    let current = doc
        .checks
        .iter()
        .filter_map(|c| c.by.as_ref()?.session.as_ref());
    recorded.chain(current).map(String::as_str).collect()
}

const ASK: &str = "show it to the user and record their answer; never approve on their behalf";

fn tied_approval(
    d: &Delivery,
    gate: ApprovalGate,
    what: &str,
    subject: Option<&str>,
) -> Option<Value> {
    let message = match last_approval(d, gate) {
        None => format!("the {what} is not approved yet"),
        Some(a) if Some(a.subject.as_str()) != subject => {
            format!("the {what} changed after it was approved at {}", a.at)
        }
        Some(_) => return None,
    };
    Some(problem("delivery.approval", message, ASK, &[gate.name()]))
}

fn moved_text(moved: &Moved) -> Option<String> {
    match moved {
        Moved::No => None,
        Moved::Files(f) => Some(format!("{} covered file(s) changed since", f.len())),
        Moved::Unknown(why) => Some(why.clone()),
    }
}

fn spec_missing(doc: &Insight) -> Vec<Value> {
    let mut out = Vec::new();
    if live(doc).next().is_none() {
        out.push(problem(
            "delivery.spec",
            "the topic has no check, so nothing says when it is done".into(),
            "add one check per requirement, each with how it is judged",
            &[],
        ));
    }
    for o in &doc.open_items {
        let asks = matches!(o.kind, OpenItemKind::Question | OpenItemKind::Blocker);
        if asks && o.status == OpenItemStatus::Open {
            out.push(problem(
                "delivery.spec",
                format!("{} is still open: {}", o.id, o.text),
                "get the answer from its owner and resolve it with seamdeck_record_open_item",
                &[&o.id],
            ));
        }
    }
    out
}

fn plan_missing(doc: &Insight, d: &Delivery) -> Vec<Value> {
    let fix = "record the plan with seamdeck_record_flow";
    let Some(plan) = &d.plan else {
        return vec![problem(
            "delivery.plan",
            "there is no plan".into(),
            fix,
            &[],
        )];
    };
    let mut out = Vec::new();
    for c in live(doc).filter(|c| c.layer != Layer::Qc) {
        if !plan.tasks.iter().any(|t| t.checks.contains(&c.id)) {
            out.push(problem(
                "delivery.plan",
                format!("no task covers {}", c.id),
                fix,
                &[&c.id],
            ));
        }
    }
    if plan.riskiest.is_empty() {
        out.push(problem(
            "delivery.plan",
            "the plan does not name the riskiest part".into(),
            "list the checks that prove the part most likely to fail in `riskiest`",
            &[],
        ));
    }
    out
}

fn proof_missing(doc: &Insight, d: &Delivery, stale: &[String]) -> Vec<Value> {
    let riskiest = d.plan.iter().flat_map(|p| &p.riskiest);
    riskiest
        .filter(|id| {
            let holds = live(doc).any(|c| c.id == **id && c.status == Status::Pass);
            !holds || stale.contains(id)
        })
        .map(|id| {
            problem(
                "delivery.proof",
                format!("{id} proves the riskiest part and does not pass at this code"),
                "build only that part, verify it, then record the verdict",
                &[id],
            )
        })
        .collect()
}

/// What is left of build and verify: the gate's own violations, plus approved checks nobody
/// judged (the gate alone only asks for those that cover the diff).
fn build_missing(doc: &Insight, s: &Signals) -> Vec<Value> {
    let mut out = s.gate.clone();
    for c in live(doc).filter(|c| c.layer != Layer::Qc && c.status == Status::NotVerified) {
        let listed = out
            .iter()
            .flat_map(|v| v["ids"].as_array().into_iter().flatten())
            .any(|id| *id == c.id.as_str());
        if !listed {
            out.push(problem(
                "delivery.unverified",
                format!("{} was approved but not verified: {}", c.id, c.text),
                "verify it and record the verdict with seamdeck_record_check",
                &[&c.id],
            ));
        }
    }
    out
}

fn review_missing(doc: &Insight, d: &Delivery, s: &Signals) -> Option<Value> {
    let fix = "start a fresh subagent (or a new session) that did not build this; have it review the diff and record the result itself with seamdeck_record_flow";
    let bad = |rule, message: String| Some(problem(rule, message, fix, &[]));
    let Some(r) = &d.review else {
        return bad(
            "delivery.review",
            "nobody reviewed the work independently".into(),
        );
    };
    match r.by.session.as_deref() {
        None => return bad("delivery.review", "the review names no session".into()),
        Some(by) if builders(doc).contains(&by) => {
            return bad(
                "delivery.review",
                "the reviewing session also recorded checks on this topic".into(),
            );
        }
        Some(_) => {}
    }
    if let Some(why) = moved_text(&s.since_review) {
        return bad(
            "delivery.review_stale",
            format!("the review at {:.7} no longer holds: {why}", r.commit),
        );
    }
    None
}

/// A review that still holds and asks for changes: the builder's turn, not the reviewer's.
fn findings_left(d: &Delivery) -> Option<Value> {
    let r = d
        .review
        .as_ref()
        .filter(|r| r.verdict == ReviewVerdict::Changes)?;
    Some(problem(
        "delivery.review",
        format!(
            "the review left {} finding(s) open: {}",
            r.findings.len(),
            r.findings.join("; ")
        ),
        "fix them, verify and commit, then start another fresh subagent to review again",
        &[],
    ))
}

fn final_missing(d: &Delivery, s: &Signals) -> Option<Value> {
    let gate = ApprovalGate::Final;
    let message = match last_approval(d, gate) {
        None => "the result is not approved yet".into(),
        Some(a) => format!(
            "the result approved at {} no longer holds: {}",
            a.at,
            moved_text(&s.since_final)?
        ),
    };
    Some(problem("delivery.approval", message, ASK, &[gate.name()]))
}

/// Every step of the topic's level in order. Empty when the topic does not use the flow.
pub fn steps(doc: &Insight, s: &Signals) -> Vec<StepReport> {
    let Some(d) = &doc.delivery else {
        return Vec::new();
    };
    let full = d.level == Level::Full;
    let mut out = Vec::new();
    let mut add = |step, missing| out.push(StepReport { step, missing });

    let subject = direction_subject(doc);
    let direction = tied_approval(d, ApprovalGate::Direction, "direction", Some(&subject));
    // Once approved, a question found while building is the gate's business, not a new spec.
    let spec = match direction {
        Some(_) => spec_missing(doc),
        None => Vec::new(),
    };
    add(Step::Spec, spec);
    add(Step::ApproveDirection, direction.into_iter().collect());

    if full {
        let subject = plan_subject(doc);
        let approval = |gate, what| tied_approval(d, gate, what, subject.as_deref());
        add(Step::Plan, plan_missing(doc, d));
        let plan = approval(ApprovalGate::Plan, "plan");
        add(Step::ApprovePlan, plan.into_iter().collect());
        let proof = approval(ApprovalGate::Proof, "riskiest part");
        let unproven = match proof {
            Some(_) => proof_missing(doc, d, &s.stale),
            None => Vec::new(),
        };
        add(Step::Proof, unproven);
        add(Step::ApproveProof, proof.into_iter().collect());
    }

    let mut left = build_missing(doc, s);
    let review = review_missing(doc, d, s);
    if review.is_none() {
        left.extend(findings_left(d));
    }
    let verify_only = s.changed > 0
        && left
            .iter()
            .all(|v| VERIFY_RULES.iter().any(|r| v["rule"] == *r));
    let (build, verify) = if verify_only {
        (Vec::new(), left)
    } else {
        (left, Vec::new())
    };
    add(Step::Build, build);
    add(Step::Verify, verify);
    add(Step::Review, review.into_iter().collect());
    add(
        Step::ApproveFinal,
        final_missing(d, s).into_iter().collect(),
    );
    if full {
        let release = d.release.is_none().then(|| {
            problem(
                "delivery.release",
                "nothing says where the result was delivered".into(),
                "record the release link or commit with seamdeck_record_flow",
                &[],
            )
        });
        add(Step::Release, release.into_iter().collect());
    }
    out
}

/// The first step with something missing.
pub fn current(steps: &[StepReport]) -> Step {
    steps
        .iter()
        .find(|r| !r.missing.is_empty())
        .map_or(Step::Done, |r| r.step)
}

/// The state a person or an agent reads. `null` when the topic does not use the flow.
pub fn state(doc: &Insight, s: &Signals) -> Value {
    let Some(d) = &doc.delivery else {
        return Value::Null;
    };
    let all = steps(doc, s);
    let now = current(&all);
    let at = all.iter().position(|r| r.step == now).unwrap_or(all.len());
    let list: Vec<Value> = all
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let status = match i.cmp(&at) {
                std::cmp::Ordering::Less => "done",
                std::cmp::Ordering::Equal => "current",
                std::cmp::Ordering::Greater => "todo",
            };
            json!({"id": r.step.name(), "status": status})
        })
        .collect();
    json!({
        "level": d.level,
        "reason": d.reason,
        "step": now.name(),
        "turn": now.turn(),
        "missing": all.get(at).map(|r| r.missing.clone()).unwrap_or_default(),
        "gate": now.gate(),
        "subject": now.gate().and_then(|g| subject(doc, g, s.head.as_deref())),
        "steps": list,
    })
}

/// What the gate adds for this topic. The full gate blocks on every missing approval, plan and
/// review; the lite one only looks at what must come before building.
pub fn gate_rules(steps: &[StepReport], full: bool) -> Vec<Value> {
    let before_build = steps.iter().take_while(|r| r.step != Step::Build).count();
    steps
        .iter()
        .take(if full { steps.len() } else { before_build })
        .filter(|r| r.step != Step::Release)
        .flat_map(|r| &r.missing)
        .filter(|v| {
            v["rule"]
                .as_str()
                .is_some_and(|r| r.starts_with("delivery."))
        })
        .cloned()
        .collect()
}
