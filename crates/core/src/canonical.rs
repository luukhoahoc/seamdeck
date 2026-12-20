//! Stable file output (BR-Q11): keys sorted at every level, 2-space indent, one object per
//! check, no `null` placeholders (absent optionals are omitted), trailing newline.

use serde_json::{Map, Value};

use crate::model::Insight;

/// The canonical text of a document. Writing, re-reading and writing again is the identity.
pub fn to_canonical_string(doc: &Insight) -> String {
    let value = serde_json::to_value(doc).expect("Insight always serializes");
    sorted_pretty(value)
}

/// Canonical text for any JSON value (sorted keys, 2-space indent, trailing newline).
pub fn to_sorted_string(value: Value) -> String {
    sorted_pretty(value)
}

/// Pretty-print with sorted keys regardless of how `serde_json` was feature-unified.
pub(crate) fn sorted_pretty(value: Value) -> String {
    let mut s = serde_json::to_string_pretty(&sort_keys(value)).expect("Value always serializes");
    s.push('\n');
    s
}

fn sort_keys(v: Value) -> Value {
    match v {
        Value::Object(map) => {
            let mut entries: Vec<_> = map.into_iter().collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Object(
                entries
                    .into_iter()
                    .map(|(k, v)| (k, sort_keys(v)))
                    .collect::<Map<_, _>>(),
            )
        }
        Value::Array(items) => Value::Array(items.into_iter().map(sort_keys).collect()),
        other => other,
    }
}
