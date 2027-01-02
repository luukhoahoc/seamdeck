//! The prompt "Ship with agent" puts in the composer. One template for every host; seamdeck never
//! sends it (BR-X04).

use std::path::Path;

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
