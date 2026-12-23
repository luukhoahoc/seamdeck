#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{Value, json};

pub fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap()
}

pub fn fixtures_root() -> PathBuf {
    repo_root().join("fixtures/insight-demo")
}

/// A minimal valid document with one verified check and one unverified check.
pub fn base() -> Value {
    json!({
        "version": 1,
        "topic": "AB",
        "refs": ["demo#1"],
        "brief": {"goal": "g"},
        "checks": [
            {
                "id": "CHK-AB-01", "text": "t1", "layer": "be", "how": "API",
                "status": "pass",
                "evidence": ["https://example.com/e.png"],
                "checked_at": "2026-12-08T10:00:00+07:00",
                "by": {"kind": "agent"},
                "covers": ["src/**"]
            },
            {
                "id": "CHK-AB-02", "text": "t2", "layer": "fe", "how": "UI",
                "status": "not_verified", "evidence": []
            }
        ],
        "open_items": [],
        "decisions": []
    })
}

/// Every field of every type, optional ones included. `optional_fields_are_exactly_the_ones_the_schema_says`
/// keeps it in step with the model, so the `null` tests (S9) cannot silently skip a new field.
pub fn full() -> Value {
    let actor = json!({"kind": "agent", "name": "n", "harness": "omp", "session": "s"});
    json!({
        "version": 1,
        "topic": "AB",
        "refs": ["demo#1"],
        "brief": {
            "goal": "g", "actors": ["a"], "in_scope": ["i"], "out_of_scope": ["o"],
            "sources": ["https://example.com/s"]
        },
        "checks": [{
            "id": "CHK-AB-01", "text": "t1", "layer": "be", "how": "API", "status": "pass",
            "evidence": ["https://example.com/e.png"], "commit": "3f2a9c1",
            "checked_at": "2026-12-08T10:00:00+07:00", "by": actor, "covers": ["src/**"],
            "automated": "tests/a.rs", "retired": false
        }],
        "open_items": [{
            "id": "OI-01", "kind": "blocker", "text": "x", "owner": "BE", "status": "resolved",
            "blocks": ["CHK-AB-01"], "resolution": "done"
        }],
        "decisions": [{
            "id": "D-01", "decision": "d", "why": "w", "by": actor, "at": "2026-12-07",
            "supersedes": "D-00", "sources": ["https://example.com/d"], "quote": "q",
            "affects": [{"place": "p", "status": "todo"}]
        }]
    })
}

/// Run `git` in `dir`, committing with a fixed identity, panicking on failure.
pub fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}
