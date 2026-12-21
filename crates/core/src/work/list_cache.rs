//! Process-local tracker replies. The panel renders a stale hit, then requests `refresh`.
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::WorkError;
use super::guard::HttpRequest;

const FRESH: Duration = Duration::from_secs(30);
const MAX_AGE: Duration = Duration::from_secs(300);
const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_ENTRIES: usize = 128;

#[derive(PartialEq)]
pub(crate) enum Key {
    Cli(String, Vec<String>),
    Http(HttpRequest),
}

struct Entry {
    key: Key,
    started: Instant,
    at: Instant,
    output: String,
    size: usize,
}

#[derive(Default)]
struct Cache {
    entries: VecDeque<Entry>,
    generation: u64,
}

static LISTS: Mutex<Cache> = Mutex::new(Cache {
    entries: VecDeque::new(),
    generation: 0,
});

pub(crate) fn invalidate() {
    let mut cache = LISTS.lock().unwrap();
    cache.entries.clear();
    cache.generation += 1;
}

impl Cache {
    fn get(&self, key: &Key) -> Option<(String, bool)> {
        let entry = self.entries.iter().find(|e| &e.key == key)?;
        let age = entry.at.elapsed();
        (age < MAX_AGE).then(|| (entry.output.clone(), age >= FRESH))
    }

    fn finish(&mut self, key: Key, generation: u64, started: Instant, output: Option<&String>) {
        // A write or a newer request may have completed while the tracker was answering.
        if self.generation != generation
            || self
                .entries
                .iter()
                .any(|e| e.key == key && e.started >= started)
        {
            return;
        }
        self.entries
            .retain(|e| e.key != key && e.at.elapsed() < MAX_AGE);
        let Some(output) = output else { return };
        let key_size = match &key {
            Key::Cli(tool, args) => {
                tool.len()
                    + args
                        .iter()
                        .map(|a| a.len() + size_of::<String>())
                        .sum::<usize>()
            }
            Key::Http(req) => {
                req.url.len()
                    + req.method.len()
                    + req.token_env.len()
                    + req.body.as_ref().map_or(0, String::len)
            }
        };
        let size = key_size + output.len();
        if size > MAX_BYTES {
            return;
        }
        let mut total = size + self.entries.iter().map(|e| e.size).sum::<usize>();
        while self.entries.len() >= MAX_ENTRIES || total > MAX_BYTES {
            total -= self.entries.pop_front().unwrap().size;
        }
        self.entries.push_back(Entry {
            key,
            started,
            at: Instant::now(),
            output: output.clone(),
            size,
        });
    }
}

/// Only called after capability and connection checks. Never hold the lock during I/O.
pub(crate) fn request(
    mode: Option<&str>,
    writes: bool,
    key: impl FnOnce() -> Key,
    fetch: impl FnOnce() -> Result<String, WorkError>,
) -> Result<(String, bool), WorkError> {
    if writes {
        let output = fetch()?;
        invalidate();
        return Ok((output, false));
    }
    if !matches!(mode, Some("prefer" | "refresh")) {
        return fetch().map(|out| (out, false));
    }
    let key = key();
    let (generation, started) = {
        let cache = LISTS.lock().unwrap();
        if mode == Some("prefer")
            && let Some(hit) = cache.get(&key)
        {
            return Ok(hit);
        }
        (cache.generation, Instant::now())
    };
    let result = fetch();
    // A successful process/HTTP status can still carry a GraphQL error or malformed JSON.
    let valid = result.as_ref().ok().filter(|out| {
        serde_json::from_str::<serde_json::Value>(out).is_ok_and(|v| {
            (v.is_array() || v.is_object()) && v.get("errors").is_none() && v.get("error").is_none()
        })
    });
    LISTS
        .lock()
        .unwrap()
        .finish(key, generation, started, valid);
    result.map(|out| (out, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn freshness_expiry_and_late_replies() {
        let mut cache = Cache::default();
        let key = || Key::Cli("glab".into(), vec!["api".into()]);
        let start = Instant::now();
        cache.finish(key(), 0, start, Some(&"[]".into()));
        cache.finish(key(), 0, start, Some(&"older".into()));
        assert_eq!(cache.get(&key()), Some(("[]".into(), false)));
        cache.entries[0].at -= FRESH;
        assert_eq!(cache.get(&key()), Some(("[]".into(), true)));
        cache.entries[0].at -= MAX_AGE;
        assert_eq!(cache.get(&key()), None);
        cache.generation += 1;
        cache.finish(key(), 0, Instant::now(), Some(&"before write".into()));
        assert_eq!(cache.get(&key()), None);
    }
}
