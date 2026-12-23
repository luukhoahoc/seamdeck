//! The ship prompt (spec 06 §2.2, P2j): what a host puts in the agent's composer when the user
//! presses "Ship with agent" on an issue. One template for every host, so Codex, Hermes, omp and
//! the MCP `prompts/get` all say the same thing. Never sent by seamdeck (BR-X04).

use std::path::Path;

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
        (None, 0) => format!(
            "1. There is no topic for {reference} in docs/insights/ yet. Create docs/insights/<topic>/insight.json from the issue (skill `insight-files`): brief, one check per acceptance criterion with `covers`, refs [\"{reference}\"]. Run `seamdeck validate` until it exits 0."
        ),
        (None, n) => format!(
            "1. {n} topics name {reference}: {}. Ask me which one, then call `seamdeck_context` with it.",
            topics.join(", ")
        ),
    };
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
    Ok((
        format!(
            "{head}

{branch}

{context_step}
2. When something is unclear and only a person can answer it, record it with `seamdeck_record_open_item` (action add, with the owner) and ask me. Do not guess. When I settle something, record it with `seamdeck_record_decision`.
3. Implement what the brief asks, nothing more.
4. Verify every check that covers your change. Record each verdict with `seamdeck_record_check`: an http(s) evidence link and the commit you checked.
5. Run `seamdeck_gate` (mode {mode}, ref \"{reference}\"), or `seamdeck gate --ref {reference} --mode {mode}`. Fix every violation and run it again until `ok` is true. Do not say you are done before that.
6. For the MR description: name {reference}, and paste the table from `seamdeck export --topic {topic_arg} --format mr`.

Do not push, merge, or post anything to the tracker unless I ask.

{writing}"
        ),
        topic,
    ))
}
