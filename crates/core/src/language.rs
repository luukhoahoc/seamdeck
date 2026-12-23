//! The language people read Insight in. Saved per machine in `writing.json` next to `work.json`: a
//! separate file, because older builds refuse unknown keys in `work.json`. Text written for an
//! agent (ship prompt, hand-off prompts) stays English; `writing_rules` tells the agent which
//! language to write the topic in.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::work::config;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Vi,
    En,
    Zh,
}

impl Language {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "vi" => Some(Self::Vi),
            "en" => Some(Self::En),
            "zh" => Some(Self::Zh),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Vi => "Vietnamese",
            Self::En => "English",
            Self::Zh => "Simplified Chinese",
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Writing {
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<Language>,
}

fn file(config_path: &Path) -> PathBuf {
    config_path.with_file_name("writing.json")
}

/// The saved language; `None` means "the language the user is chatting in".
pub fn load(config_path: &Path) -> Option<Language> {
    let text = std::fs::read_to_string(file(config_path)).ok()?;
    serde_json::from_str::<Writing>(&text).ok()?.language
}

/// [`load`] from the default config folder.
pub fn saved() -> Option<Language> {
    config::default_path().and_then(|p| load(&p))
}

pub fn save(config_path: &Path, language: Option<Language>) -> Result<(), String> {
    let path = file(config_path);
    let text = serde_json::to_string_pretty(&Writing { language }).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    std::fs::write(&path, text + "\n").map_err(|e| format!("{}: {e}", path.display()))
}

/// Which language to write a topic in, in English because the agent reads it.
pub fn language_line(language: Option<Language>) -> String {
    let language = language.map_or("the language the user is chatting in", Language::name);
    format!(
        "Write every human-readable field of insight.json in {language}; keep code identifiers, paths and commands as they are."
    )
}

/// How to write a topic. Sent once per agent session (MCP instructions) and with the ship prompt.
pub const WRITING_RULES: &str = "Set `language` (vi, en or zh) on a topic you create.
- Readers are developers and their agents. Short sentences. Line 1 is the conclusion or the question; details go on the following lines.
- `how`: 2 to 5 numbered lines.
- A business decision needs a link in `sources` or the person's exact words in `quote`, and `affects`: first search every place that reads or writes the same data or component, then list each as synced (with its check), todo, or not_affected (with the reason). Use [] only after searching.
- `flows`: what happens step by step on screen. A feature has a main flow and error flows; a bug has a broken flow (mark the failing step) and a fixed flow.";
