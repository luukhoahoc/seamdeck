//! `seamdeck accounts`: the shared test-account pool, without any secret.
//!
//! The file holds only where an account may be used. Passwords stay in the team's existing
//! secret store; this tool never prints them.

use std::path::Path;

use serde_json::{Value, json};

use crate::work::WorkError;

pub fn list(path: &Path, env: Option<&str>, project: Option<&str>) -> Result<Value, WorkError> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| WorkError::Failed(format!("{}: {e}", path.display())))?;
    let doc: Value = serde_json::from_str(&text)
        .map_err(|e| WorkError::Invalid(format!("{}: {e}", path.display())))?;
    let accounts = doc["accounts"]
        .as_array()
        .ok_or_else(|| WorkError::Invalid("pool: missing accounts array".into()))?;
    let mut rows: Vec<Value> = Vec::new();
    for a in accounts {
        let item_env = a["env"].as_str().unwrap_or("");
        if env.is_some_and(|want| item_env != want) {
            continue;
        }
        if project.is_some_and(|want| a["project"].as_str().unwrap_or("") != want) {
            continue;
        }
        let is_prod = item_env == "prod";
        rows.push(json!({
            "id": a["id"].as_str().unwrap_or_default(),
            "project": a["project"].as_str().unwrap_or_default(),
            "env": item_env,
            "role": a["role"].as_str().unwrap_or_default(),
            "access": if is_prod { "ask first" } else { "read" },
            "requires_confirmation": is_prod,
        }));
    }
    rows.sort_by(|a, b| {
        (
            a["env"].as_str().unwrap_or(""),
            a["project"].as_str().unwrap_or(""),
            a["id"].as_str().unwrap_or(""),
        )
            .cmp(&(
                b["env"].as_str().unwrap_or(""),
                b["project"].as_str().unwrap_or(""),
                b["id"].as_str().unwrap_or(""),
            ))
    });
    Ok(json!({"path": path.display().to_string(), "count": rows.len(), "accounts": rows}))
}
