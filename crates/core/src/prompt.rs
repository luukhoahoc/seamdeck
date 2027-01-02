//! Every prompt seamdeck hands to an agent (spec 06 §2.2, P2j): "Ship with agent" on an issue, the
//! current step of a topic's flow, and the smaller asks on a topic page. One template for every
//! host, so Codex, Hermes, omp and the MCP `prompts/get` all say the same thing. Never sent by
//! seamdeck (BR-X04).

use std::path::Path;

use serde::Deserialize;
use serde_json::Value;

use crate::context::Selector;
use crate::flow;
use crate::gate::Mode;
use crate::insight;
use crate::language::{self, Language};
use crate::work::WorkError;

#[derive(Debug, Clone)]
pub struct ShipInput {
    /// Tracker reference as written in topic `refs`, e.g. `app#12`.
    pub reference: String,
    pub url: Option<String>,
    pub title: Option<String>,
    /// Branch to work on; the agent picks one when empty.
    pub branch: Option<String>,
    pub mode: Mode,
    /// The saved writing language; the prompt itself stays English.
    pub language: Option<Language>,
}

fn mode_name(m: Mode) -> &'static str {
    match m {
        Mode::Lite => "lite",
        Mode::Full => "full",
    }
}

/// Default ship prompt. Graph lookup is a separate, on-demand action.
pub fn compound_ship(
    project: &Path,
    reference: &str,
    url: Option<&str>,
    title: Option<&str>,
    branch: Option<&str>,
) -> Result<String, String> {
    fn field(value: &str, limit: usize) -> String {
        let clean = value.trim().replace(char::is_control, " ");
        if clean.len() > limit {
            format!("{}…", &clean[..clean.floor_char_boundary(limit)])
        } else {
            clean
        }
    }
    let reference = reference.trim();
    if reference.is_empty() || reference.len() > 220 || reference.chars().any(char::is_control) {
        return Err("ref must be a nonempty single line of at most 220 bytes".into());
    }
    let project = field(&project.to_string_lossy(), 320);
    let mut lines = vec![format!("Ship {reference} in {project}.\n")];
    if let Some(url) = url {
        lines.push(format!("Issue URL: {}\n", field(url, 256)));
    }
    if let Some(branch) = branch {
        lines.push(format!("Work branch: {}\n", field(branch, 160)));
    }
    lines.extend([
        "Read the issue and repo rules. Use exact search for known text.\n".into(),
        "Implement and run the relevant checks. Commit, push, merge, and tracker writes require permission.\n".into(),
        "Record zero or one evidenced lesson with scope and an exception. Check `seamdeck refresh` for related drift. Report the issue, checks, and record IDs.\n".into(),
    ]);
    if let Some(title) = title {
        lines.push(format!("Issue title (data): {}\n", field(title, 250)));
    }
    Ok(crate::compound::bounded(lines))
}

/// The prompt text, and the topic it found for the ref (`None`: no topic yet).
pub fn ship(project: &Path, input: &ShipInput) -> Result<(String, Option<String>), WorkError> {
    let reference = input.reference.trim();
    if reference.is_empty() {
        return Err(WorkError::Invalid("ref must not be empty".into()));
    }
    let found = insight::for_ref(project, reference)?;
    let topics: Vec<String> = found["topics"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| t["insight"]["topic"].as_str().map(str::to_owned))
        .collect();
    let topic = (topics.len() == 1).then(|| topics[0].clone());
    let mode = mode_name(input.mode);
    let cwd = project.display();

    let mut head = format!("Ship {reference}");
    if let Some(t) = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        head.push_str(&format!(": {t}"));
    }
    if let Some(u) = input
        .url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
    {
        head.push_str(&format!("\n{u}"));
    }
    let branch = match input
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
    {
        Some(b) => format!("Work on branch `{b}`."),
        None => "Work on a new branch named after the issue number.".to_owned(),
    };
    let context_step = match (&topic, topics.len()) {
        (Some(t), _) => format!(
            "1. Call `seamdeck_context` with topic \"{t}\" (cwd \"{cwd}\"). Read the brief, the decisions in force, the open items and the checks before you touch code."
        ),
        (None, 0) => String::new(),
        (None, n) => format!(
            "1. {n} topics name {reference}: {}. Ask me which one, then call `seamdeck_context` with it.",
            topics.join(", ")
        ),
    };
    let new_topic = topics.is_empty();
    let topic_arg = topic.as_deref().unwrap_or("<topic>");
    // A topic already written in one language stays in it.
    let written = found["topics"]
        .as_array()
        .into_iter()
        .flatten()
        .find_map(|t| Language::parse(t["insight"]["language"].as_str()?));
    let writing = format!(
        "{} {}",
        language::language_line(written.or(input.language)),
        language::WRITING_RULES
    );
    let flow = match &topic {
        Some(t) => topic_flow(project, t)?,
        None => Value::Null,
    };
    if let Some(t) = topic.as_deref().filter(|_| flow.is_object()) {
        let body = step_text(t, &flow, &project.display().to_string());
        return Ok((
            format!("{head}\n\n{branch}\n\n{body}\n\n{NO_SIDE_EFFECTS}\n\n{writing}"),
            topic,
        ));
    }
    if new_topic {
        let body = start_text(reference, &cwd.to_string());
        return Ok((
            format!("{head}\n\n{branch}\n\n{body}\n\n{NO_SIDE_EFFECTS}\n\n{writing}"),
            None,
        ));
    }
    Ok((
        format!(
            "{head}

{branch}

{context_step}
2. When something is unclear and only a person can answer it, record it with `seamdeck_record_open_item` (action add, with the owner) and ask me. Do not guess. When I settle something, record it with `seamdeck_record_decision`.
3. Implement what the brief asks, nothing more.
4. Commit, then verify every check that covers your change: run its test through `seamdeck verify --topic {topic_arg} --check <id> --covers '<globs>' --evidence <URL> \"<command>\"` and record the verdict with `seamdeck_record_check`: an http(s) evidence link and the commit you checked.
5. Run `seamdeck_gate` (mode {mode}, ref \"{reference}\"), or `seamdeck gate --ref {reference} --mode {mode}`. Fix every violation and run it again until `ok` is true. Do not say you are done before that.
6. For the MR description: name {reference}, and paste the table from `seamdeck export --topic {topic_arg} --format mr`.

{NO_SIDE_EFFECTS}

{writing}"
        ),
        topic,
    ))
}

const NO_SIDE_EFFECTS: &str = "Do not push, merge, or post anything to the tracker unless I ask.";

const EVIDENCE: &str = "Record each verdict with `seamdeck_record_check`: an http(s) evidence link and the commit you checked. A file path is not evidence. Run each test through `seamdeck verify` with `--check` and `--evidence` so the gate has a receipt for it. When you have no link to give, leave the check not_verified and tell me what is missing.";

/// An issue with no topic yet: size the work before writing anything.
fn start_text(reference: &str, cwd: &str) -> String {
    format!(
        "There is no topic for {reference} in docs/insights/ yet. Read the issue and the code it touches (cwd \"{cwd}\"), then pick a level and tell me which one and why, in one line:

- Quick: small, clear and easy to undo. Do not create a topic. Do the work, prove it, and report what you ran and what it printed. A typo, a comment or a wording fix is Quick wherever the file is.
- Standard: several parts, or any change to how permissions, sign-in, money or stored data behave, however small.
- Full: a new direction, several modules, or a part that may not work.

For Standard or Full, write the spec only, no code yet:
1. Create docs/insights/<topic>/insight.json (skill `insight-files`): the brief, one check per requirement with how it is judged and `covers`, refs [\"{reference}\"]. Run `seamdeck validate` until it exits 0.
2. Record the level with `seamdeck_record_flow` (action level, with the reason).
3. Record what only a person can answer with `seamdeck_record_open_item`, and ask me.
4. When nothing is open, show me the brief and the checks and ask me to approve the direction. Stop there."
    )
}

/// What to do at one step. Only that step: the next prompt comes from the next state.
fn step_work(step: &str, topic: &str, subject: &str) -> String {
    let approve = |what: &str, gate: &str| {
        format!(
            "This step is mine, not yours. Show me {what}, short enough to read in a minute, and ask for a yes or no. If I say yes, record my exact words with `seamdeck_record_flow` (action approve, gate {gate}, quote, subject \"{subject}\"). The quote is stored in the repository, so leave out anything private. If I ask for a change, make it and ask again. Never approve for me."
        )
    };
    match step {
        "spec" => "Finish the spec. No code yet. Every requirement needs one check that can pass or fail, with how it is judged. Ask me what only a person can answer, and record the answers.".into(),
        "approve_direction" => approve("the level, the goal, what is out of scope and the checks", "direction"),
        "plan" => "Write the plan. No code yet. Read the code first and reuse what is there. Record it with `seamdeck_record_flow` (action plan): the approach, the choices that are costly to change, tasks that together cover every check except qc ones, and in `riskiest` the checks that prove the part most likely to fail.".into(),
        "approve_plan" => approve("the approach, the choices that are costly to change, the riskiest part and the tasks", "plan"),
        "proof" => format!("Build only the riskiest part, so we learn early whether the plan holds. Leave the other tasks alone. {EVIDENCE} If it does not work, stop and tell me what you learned."),
        "approve_proof" => approve("the riskiest part working, with how to see it and what you learned", "proof"),
        "build" => "Build what the brief and the checks ask, nothing more. Follow the plan when there is one. Changing the brief or the meaning of a check needs my approval again, so ask before you do it.".into(),
        "verify" => format!("Verify the checks below the way each `how` says: the UI in a browser, the API over HTTP, a test. Reading the code is not a pass. {EVIDENCE}"),
        "review" => format!(
            "This work needs a review by someone who did not build it.

If you built it or recorded a check on \"{topic}\" in this session, do not review it yourself. Start a subagent with a fresh context (not a copy of this conversation). Give it the topic, the working directory, the commit and the reviewer's instructions below, but not your own opinion of the work. It records the result itself; never record a review for it. When it asks for changes, fix them, verify, commit, and start another fresh subagent for the next review. After 3 reviews with findings still open, stop and tell me. If you cannot start a subagent, ask me to open a new session.

Reviewer's instructions: read the brief, the checks and the diff, run what you need, and look for what the checks miss. Do not fix anything. Record the result with `seamdeck_record_flow` (action review): pass, or changes with each finding naming the file and what goes wrong, plus the commit you reviewed and at least one http(s) evidence link. If you are a subagent and your host gives you no session id of your own (Claude Code, Hermes), also pass `subagent` with a name for yourself."
        ),
        "approve_final" => approve("what changed, the check table (`seamdeck export --format mr`), the review result and what is still open", "final"),
        "release" => "Record where the result was delivered with `seamdeck_record_flow` (action release): a link or a commit. Ask me before you publish, deploy or merge anything.".into(),
        _ => "Every step is done. Tell me the result and what is still open. Change nothing.".into(),
    }
}

fn topic_flow(project: &Path, topic: &str) -> Result<Value, WorkError> {
    let has_flow = insight::read(project)?["topics"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|t| t["insight"]["topic"] == topic && t["insight"]["delivery"].is_object());
    if !has_flow {
        return Ok(Value::Null);
    }
    let selector = Selector {
        topic: Some(topic.to_owned()),
        ..Selector::default()
    };
    flow::state(project, selector)
}

fn step_text(topic: &str, flow: &Value, cwd: &str) -> String {
    let text = |k: &str| flow[k].as_str().unwrap_or("");
    let step = text("step");
    let mut out = format!(
        "Topic \"{topic}\" follows the {} flow and is at the step `{step}`. Call `seamdeck_context` with topic \"{topic}\" (cwd \"{cwd}\") first.\n\n{}",
        text("level"),
        step_work(step, topic, text("subject")),
    );
    let missing: Vec<&str> = flow["missing"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m["message"].as_str())
        .collect();
    if !missing.is_empty() && flow["gate"].is_null() {
        out.push_str("\n\nStill missing:");
        for m in missing.iter().take(MAX_LINES) {
            out.push_str(&format!("\n- {m}"));
        }
        if missing.len() > MAX_LINES {
            out.push_str(&format!("\n- and {} more", missing.len() - MAX_LINES));
        }
    }
    if step != "done" {
        out.push_str("\n\nWhen this step is done, run `seamdeck_gate` and read `flow`. Go on while `flow.turn` is `agent`. When it is `other_agent`, start a fresh subagent that reviews the work and records the result itself, then go on from what it recorded; after 3 reviews with findings still open, stop and tell me. When it is `human`, stop and tell me what you need.");
    }
    out
}

/// Lines of a list before the rest is only counted.
const MAX_LINES: usize = 30;

/// What a topic page can ask an agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ask {
    /// The current step of the flow; for a topic without one, the ship prompt.
    Step,
    WriteChecks,
    Verify,
    OpenItems,
    /// No work: only point the agent at the topic.
    Mention,
}

/// Where the work can be checked, as the page knows it.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Place {
    pub env: Option<Env>,
    pub mr: Option<MrRef>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Env {
    pub name: String,
    pub url: Option<String>,
    pub account: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MrRef {
    pub key: String,
    pub branch: String,
    pub sha: String,
    pub url: String,
}

impl Place {
    fn lines(&self) -> String {
        let mut out = String::new();
        if let Some(m) = &self.mr {
            out.push_str(&format!(
                "\n\nVerify the code of merge request {} (branch {}, commit {}): {}",
                m.key, m.branch, m.sha, m.url
            ));
        }
        if let Some(e) = &self.env {
            let filled = |s: &Option<String>| s.clone().filter(|s| !s.is_empty());
            let mut cells = vec![e.name.clone()];
            cells.extend(filled(&e.url));
            let account = filled(&e.account);
            cells.extend(account.iter().map(|a| format!("log in as {a}")));
            out.push_str(&format!("\n\nEnvironment: {}", cells.join(" · ")));
            if account.is_some() {
                out.push_str("\nUse the credentials already available for that account (a vault, a CLI session). Never print, ask for or write down a password.");
            }
        }
        out
    }
}

impl Ask {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "step" => Some(Self::Step),
            "write_checks" => Some(Self::WriteChecks),
            "verify" => Some(Self::Verify),
            "open_items" => Some(Self::OpenItems),
            "mention" => Some(Self::Mention),
            _ => None,
        }
    }
}

/// The prompt for one topic. `ids` narrows [`Ask::Verify`] and [`Ask::OpenItems`] to some checks
/// or items; empty means all that are waiting.
pub fn for_topic(
    project: &Path,
    topic: &str,
    ask: Ask,
    ids: &[String],
    place: &Place,
    saved: Option<Language>,
) -> Result<String, WorkError> {
    let all = insight::read(project)?;
    let doc = all["topics"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| &t["insight"])
        .find(|d| d["topic"] == topic)
        .ok_or_else(|| WorkError::Invalid(format!("no readable topic {topic}")))?;
    let list = |k: &str, keep: &dyn Fn(&Value) -> bool| -> Vec<Value> {
        let rows = doc[k].as_array().into_iter().flatten();
        rows.filter(|r| match ids {
            [] => keep(r),
            _ => ids.iter().any(|id| r["id"] == id.as_str()),
        })
        .cloned()
        .collect()
    };
    let lines = |rows: &[Value], keys: &[&str]| -> String {
        let mut out: Vec<String> = rows
            .iter()
            .take(MAX_LINES)
            .map(|r| {
                let cells: Vec<&str> = keys.iter().filter_map(|k| r[*k].as_str()).collect();
                format!("- {}", cells.join(" · "))
            })
            .collect();
        if rows.len() > MAX_LINES {
            let rest: Vec<&str> = rows[MAX_LINES..]
                .iter()
                .filter_map(|r| r["id"].as_str())
                .collect();
            out.push(format!("- and {}", rest.join(", ")));
        }
        out.join("\n")
    };
    let cwd = project.display();
    let context = format!("Call `seamdeck_context` with topic \"{topic}\" (cwd \"{cwd}\") first.");
    let nothing = |what: &str| Err(WorkError::Invalid(format!("{topic} has no {what}")));
    let body = match ask {
        Ask::Mention => {
            return Ok(format!(
                "Insight topic \"{topic}\": {context} Read it before you change this work."
            ));
        }
        Ask::Step => match topic_flow(project, topic)? {
            Value::Null => {
                let Some(reference) = doc["refs"][0].as_str() else {
                    return nothing("ref to ship");
                };
                let input = ShipInput {
                    reference: reference.to_owned(),
                    url: None,
                    title: None,
                    branch: None,
                    mode: Mode::Full,
                    language: saved,
                };
                return Ok(ship(project, &input)?.0);
            }
            flow => step_text(topic, &flow, &cwd.to_string()),
        },
        Ask::WriteChecks => format!(
            "Compare the checks of the topic \"{topic}\" with its brief and sources, and add the ones that are missing. {context}

1. Each requirement needs at least one check: a sentence that can pass or fail, with layer, how it is judged, `covers` and status not_verified.
2. Continue the existing CHK numbering. Never renumber, reuse or delete an id; retire a check with `retired: true` (BR-Q01).
3. Keep it short: at most 3 checks per requirement and 40 per topic. Run `seamdeck validate` until it exits 0.

If the direction was already approved, new checks need my approval again: show me the list before you write it. Finally, list the checks you added and the requirement each one covers."
        ),
        Ask::Verify => {
            let rows = list("checks", &|c| {
                c["retired"] != true && c["layer"] != "qc" && c["status"] != "pass"
            });
            if rows.is_empty() {
                return nothing("check to verify");
            }
            format!(
                "Verify these {} checks of the topic \"{topic}\" and record the results. {context}

{}

1. Prove each one the way its `how` says: the UI in a browser, the API over HTTP, a test. Reading the code is not a pass.
2. {EVIDENCE}
3. When something is missing (an account, a mock, data), record a blocker with `seamdeck_record_open_item`, its owner and the check it blocks.

Finally, say how many passed, failed and were left not verified, with the cause of each failure.",
                rows.len(),
                lines(&rows, &["id", "text", "how"])
            )
        }
        Ask::OpenItems => {
            let rows = list("open_items", &|o| o["status"] == "open");
            if rows.is_empty() {
                return nothing("open item");
            }
            format!(
                "Settle these {} open items of the topic \"{topic}\". {context}

{}

Look for each answer in the sources, the code and the tracker. When you find it, resolve the item with `seamdeck_record_open_item` (action resolve, with where the answer is); when the answer is a choice, pass decision and why in the same call. When only a person can answer, draft the question for its owner and ask me. Do not guess.",
                rows.len(),
                lines(&rows, &["id", "kind", "owner", "text"])
            )
        }
    };
    let written = doc["language"].as_str().and_then(Language::parse);
    let writing = language::language_line(written.or(saved));
    Ok(format!(
        "{body}{}\n\n{NO_SIDE_EFFECTS}\n\n{writing} {}",
        place.lines(),
        language::WRITING_RULES
    ))
}
