//! `insight.json` v1 types. The JSON Schema (`schema/insight.schema.json`) and the TypeScript
//! types (`schema/ts/*.ts`) are generated from these types by `seamdeck schema` (BR-X11, D11).
//! Never edit the generated files by hand.
//!
//! Reading is lenient (S5, `docs/spec/05`): the structs do NOT use `deny_unknown_fields`. Unknown
//! fields are reported as `unknown-field` warnings by [`crate::validate::parse_source`], and the
//! generated JSON Schema does not set `additionalProperties: false`, so the schema accepts exactly
//! what the reader accepts. Optional fields can be omitted but never `null` (S9): the schema is
//! generated without the `null` type (see [`crate::schema`]) and the validator rejects `null`.
//!
//! Why the schema is permissive instead of keeping `additionalProperties: false` (S5):
//! - JSON Schema can only accept or reject, it cannot warn. A strict schema would reject files the
//!   reader accepts, so schema-only consumers (editors, other languages) and `seamdeck validate`
//!   would disagree about the same file. The test `schema_and_validator_agree_on_lenient_inputs_s5`
//!   pins that they agree.
//! - A strict schema cannot accept a newer `version` either, which S5 says must stay readable.
//! - The strictness is not lost, it moved: the reader reports every unknown key as
//!   `unknown-field` (via `serde_ignored`, so the "known" list is the types themselves, never a
//!   hand-kept copy). The cost is that a typo in an optional key is a warning, not an error.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The newest `version` this build understands. Greater is read with a `newer-version`
/// warning, smaller than 1 (or not an integer) is an error (S5).
pub const SUPPORTED_VERSION: u64 = 1;

/// Topic id pattern. Mirrored by the `regex` attribute on [`Insight::topic`]; a test keeps them in sync.
pub const TOPIC_PATTERN: &str = "^[A-Z][A-Z0-9]{1,5}$";
/// Check id pattern `CHK-<TOPIC>-NN` (NN = 2 or more digits).
pub const CHECK_ID_PATTERN: &str = "^CHK-[A-Z][A-Z0-9]{1,5}-[0-9]{2,}$";

/// One topic = one unit of work with a stable trust ledger: `docs/insights/<dir>/insight.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Insight {
    /// Schema version, an integer >= 1. This build writes 1; a greater number is still read.
    #[schemars(range(min = 1))]
    #[ts(type = "number")]
    pub version: u64,
    /// Short topic id, unique in the repo (BR-Q02). Prefix of every check id.
    #[schemars(regex(pattern = r"^[A-Z][A-Z0-9]{1,5}$"))]
    pub topic: String,
    /// Tracker references, e.g. `crm#12`, `app!1500`. Used to match issue/MR comments.
    pub refs: Vec<String>,
    pub brief: Brief,
    pub checks: Vec<Check>,
    pub open_items: Vec<OpenItem>,
    pub decisions: Vec<Decision>,
    /// Language the human-readable text is written in: `vi`, `en` or `zh`. A topic that has it
    /// follows the writing rules (long lines and unsourced decisions warn, `affects` is required).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// What happens step by step on screen. Not test steps: a check never carries steps (BR-N10).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flows: Option<Vec<Flow>>,
    /// How this work moves from spec to release. A topic without it has no steps or approvals.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery: Option<Delivery>,
}

/// The project flow of a topic. The current step is derived, never stored
/// ([`crate::delivery::steps`]).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Delivery {
    pub level: Level,
    /// One sentence: why this level.
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<DeliveryPlan>,
    /// Append-only; the last one of each gate counts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approvals: Option<Vec<Approval>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub review: Option<Review>,
    /// Every session that ever recorded a verdict here. A reviewer must not be one of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub builders: Option<Vec<String>>,
    /// Where the result was delivered: a link or a commit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release: Option<String>,
}

/// `full` adds an approved plan, a proof of the riskiest part and a release record.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Standard,
    Full,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
pub struct DeliveryPlan {
    /// The approach and the choices that are costly to change.
    pub summary: String,
    pub tasks: Vec<DeliveryTask>,
    /// Checks that prove the part most likely to fail. Built and approved first.
    pub riskiest: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
pub struct DeliveryTask {
    pub id: String,
    pub text: String,
    /// Check ids this task makes true.
    pub checks: Vec<String>,
}

/// A person said yes. A trace, not a lock: whoever can edit the file can forge one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Approval {
    pub gate: ApprovalGate,
    /// What was approved: `sha256:...` of the content, or the commit for `final`.
    pub subject: String,
    pub via: ApprovalVia,
    /// The person's exact words. Required when `via` is `quote`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    /// RFC 3339 date-time or a `YYYY-MM-DD` date (S2).
    #[schemars(extend("anyOf" = [{"format": "date-time"}, {"format": "date"}]))]
    pub at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalGate {
    Direction,
    Plan,
    Proof,
    Final,
}

impl ApprovalGate {
    pub fn name(self) -> &'static str {
        match self {
            Self::Direction => "direction",
            Self::Plan => "plan",
            Self::Proof => "proof",
            Self::Final => "final",
        }
    }
}

/// `panel`: the person pressed the button. `quote`: an agent wrote down what they said.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalVia {
    Panel,
    Quote,
}

/// The last independent review.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
pub struct Review {
    pub verdict: ReviewVerdict,
    /// What still has to be fixed. Empty when `verdict` is `pass`.
    pub findings: Vec<String>,
    /// Commit the review looked at.
    pub commit: String,
    /// Links (http/https) to what the reviewer looked at or wrote.
    pub evidence: Vec<String>,
    /// `session` is required: it is how the review is told apart from the build.
    pub by: Actor,
    /// RFC 3339 date-time or a `YYYY-MM-DD` date (S2).
    #[schemars(extend("anyOf" = [{"format": "date-time"}, {"format": "date"}]))]
    pub at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum ReviewVerdict {
    Pass,
    Changes,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Flow {
    pub title: String,
    /// `main` and `error` branches of a feature; a bug is `broken` (now) and `fixed` (after).
    pub kind: FlowKind,
    pub steps: Vec<Step>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum FlowKind {
    Main,
    Error,
    Broken,
    Fixed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Step {
    pub screen: String,
    pub action: String,
    pub result: String,
    /// The step where a `broken` flow goes wrong.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub broken: Option<bool>,
    /// Screenshot link (http/https).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
}

/// What the agent understood about the job. Keep it to about one screen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Brief {
    pub goal: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actors: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_scope: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub out_of_scope: Option<Vec<String>>,
    /// Source links (spec, ticket, chat).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sources: Option<Vec<String>>,
}

/// One thing that must be true, provable pass/fail. Never carries steps (BR-N10).
/// There is no QC verdict here: QC receipts are read from tracker comments (BR-Q03).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Check {
    /// `CHK-<TOPIC>-NN`. Never renumbered or reused (BR-Q01).
    #[schemars(regex(pattern = r"^CHK-[A-Z][A-Z0-9]{1,5}-[0-9]{2,}$"))]
    pub id: String,
    pub text: String,
    pub layer: Layer,
    /// One line: UI, API, unit test, number reconciliation...
    pub how: String,
    /// The `self` verdict (dev or agent). `pass`/`fail` need evidence, `checked_at` and `by.kind`.
    pub status: Status,
    /// Evidence URLs (http/https).
    pub evidence: Vec<String>,
    /// Git commit the verdict was made at.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    /// RFC 3339 date-time or a `YYYY-MM-DD` date (S2).
    #[schemars(extend("anyOf" = [{"format": "date-time"}, {"format": "date"}]))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub by: Option<Actor>,
    /// Repo-relative globs this check covers. Missing or empty means unknown, not "everything".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub covers: Option<Vec<String>>,
    /// The test behind the check, in full: a test file, suite or class. `seamdeck verify --junit`
    /// records a test report's result on the checks that name it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automated: Option<String>,
    /// Set `true` instead of deleting a check; the id stays reserved (BR-Q01).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retired: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum Layer {
    Fe,
    Be,
    Qc,
    Data,
    Any,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    NotVerified,
    Pass,
    Fail,
}

/// Who made a verdict or a decision. Replaces the plain-string `by` of the older spec (D8, S10).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Actor {
    pub kind: ActorKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Free text: `omp`, `codex`, `claude-code`, `hermes`, `antigravity`...
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
    /// Host session id, if the host provides one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum ActorKind {
    Agent,
    Human,
}

/// A question, assumption, blocker or risk that someone has to handle (BR-N06).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct OpenItem {
    pub id: String,
    pub kind: OpenItemKind,
    pub text: String,
    /// BE / BA / QC / PO / a name.
    pub owner: String,
    /// Check ids this item blocks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocks: Option<Vec<String>>,
    pub status: OpenItemStatus,
    /// Required when `status` is `resolved`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolution: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum OpenItemKind {
    Question,
    Assumption,
    Blocker,
    Risk,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum OpenItemStatus {
    Open,
    Resolved,
}

/// An agreed decision. Append-only: to change one, add a new decision with `supersedes` (BR-N07).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Decision {
    pub id: String,
    pub decision: String,
    pub why: String,
    /// Same shape as `check.by` (S10); `kind` is required.
    pub by: Actor,
    /// RFC 3339 date-time or a `YYYY-MM-DD` date (S2).
    #[schemars(extend("anyOf" = [{"format": "date-time"}, {"format": "date"}]))]
    pub at: String,
    /// Id of the decision this one replaces.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supersedes: Option<String>,
    /// Source links (tracker comment, chat).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sources: Option<Vec<String>>,
    /// The exact words of the person who decided, when there is no link.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    /// Every other place this decision touches. Absent: not searched. Empty: searched, none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affects: Option<Vec<Affect>>,
}

/// A place a decision touches: a screen, a module, a consumer of the same data.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(optional_fields)]
pub struct Affect {
    pub place: String,
    pub status: AffectStatus,
    /// Repo-relative globs of the place; an agent touching them is shown this decision.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paths: Option<Vec<String>>,
    /// The check that proves it is in sync. Required when `synced`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub check: Option<String>,
    /// Required when `not_affected`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "snake_case")]
pub enum AffectStatus {
    Synced,
    Todo,
    NotAffected,
}
