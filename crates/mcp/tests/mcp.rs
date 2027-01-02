//! Agent context over MCP (spec 04 §3.1, §4 context and record exits).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use seamdeck_core::context::MAX_CONTEXT_CHARS;
use seamdeck_mcp::Server;
use serde_json::{Value, json};

const RL: &str = "docs/insights/login-rate-limit/insight.json";

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap().flatten() {
        let dst = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &dst);
        } else {
            fs::copy(e.path(), dst).unwrap();
        }
    }
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
        .args(["-c", "commit.gpgsign=false"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

/// The demo fixture without its broken topic, as a git repo on `feat/12-login`.
fn repo() -> (tempfile::TempDir, PathBuf, String) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("app");
    let demo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/insight-demo");
    copy_dir(&demo, &root);
    fs::remove_dir_all(root.join("docs/insights/broken-draft")).unwrap();
    git(&root, &["init", "-q", "-b", "main"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "init"]);
    git(&root, &["checkout", "-qb", "feat/12-login"]);
    let head = git(&root, &["rev-parse", "HEAD"]);
    (tmp, root, head)
}

fn server(root: &Path) -> Server {
    let mut s = Server::legacy(root.to_path_buf());
    let init = json!({"jsonrpc": "2.0", "id": 0, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "clientInfo": {"name": "claude-code"}, "capabilities": {}}});
    s.handle_line(&init.to_string()).unwrap();
    s
}

fn call(s: &mut Server, name: &str, args: Value) -> (bool, Value, String) {
    let msg = json!({"jsonrpc": "2.0", "id": 9, "method": "tools/call",
        "params": {"name": name, "arguments": args}});
    let r = s.handle_line(&msg.to_string()).unwrap();
    let res = &r["result"];
    let text = res["content"][0]["text"].as_str().unwrap_or("").to_owned();
    (
        res["isError"] == true,
        res["structuredContent"].clone(),
        text,
    )
}

fn read(root: &Path) -> Value {
    serde_json::from_str(&fs::read_to_string(root.join(RL)).unwrap()).unwrap()
}

fn validate_ok(root: &Path) {
    let src = fs::read_to_string(root.join(RL)).unwrap();
    assert!(
        seamdeck_core::validate::validate_source(&root.join(RL), &src).is_ok(),
        "file no longer validates"
    );
}

#[test]
fn context_follows_the_branch_and_keeps_only_decisions_in_force() {
    let (_t, root, head) = repo();
    let (err, v, _) = call(&mut server(&root), "seamdeck_context", json!({}));
    assert!(!err);
    assert_eq!(
        v["match"],
        json!({"by": "branch", "value": "feat/12-login"})
    );
    assert_eq!(v["topic"], "RL");
    let ids: Vec<&str> = v["decisions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["D-02"], "D-01 was replaced by D-02");
    assert_eq!(v["decisions"][0]["replaces"], "D-01");
    let open: Vec<&str> = v["open_items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["id"].as_str().unwrap())
        .collect();
    assert_eq!(open, ["OI-01"], "resolved OI-02 is left out");
    assert_eq!(v["open_items"][0]["source"], format!("{RL}#OI-01"));
    // BR-C02: a decision without sources says so instead of inventing one.
    assert_eq!(v["decisions"][0]["source"], Value::Null);
    assert_eq!(v["decisions"][0]["at_file"], format!("{RL}#D-02"));
    assert_eq!(
        (
            v["checks"]["pass"].as_u64(),
            v["checks"]["fail"].as_u64(),
            v["checks"]["not_verified"].as_u64()
        ),
        (Some(3), Some(1), Some(2))
    );
    assert_eq!(v["checks"]["head"], head);
    assert_eq!(
        v["checks"]["need_recheck"].as_array().unwrap().len(),
        4,
        "the fixture commits are not in this repo"
    );
    assert_eq!(v["truncated"], false);
}

#[test]
fn context_from_a_sub_folder_and_by_topic_or_ref() {
    let (_t, root, _) = repo();
    let sub = root.join("docs");
    let mut s = server(&root);
    let (_, v, _) = call(
        &mut s,
        "seamdeck_context",
        json!({"cwd": sub.to_str().unwrap(), "topic": "csv-export"}),
    );
    assert_eq!(v["topic"], "EX");
    let (_, v, _) = call(&mut s, "seamdeck_context", json!({"ref": "demo!41"}));
    assert_eq!(v["topic"], "EX");
    assert_eq!(v["match"]["by"], "ref");
}

#[test]
fn no_match_returns_null_with_reason_and_the_topics() {
    let (_t, root, _) = repo();
    git(&root, &["checkout", "-qb", "fix/999-other"]);
    let (err, v, _) = call(&mut server(&root), "seamdeck_context", json!({}));
    assert!(!err);
    assert_eq!(v["topic"], Value::Null);
    assert!(v["reason"].as_str().unwrap().contains("fix/999-other"));
    assert_eq!(v["available"].as_array().unwrap().len(), 3);
    // #12 must not match a ref ending in #112 and vice versa.
    let (_, v, _) = call(
        &mut server(&root),
        "seamdeck_context",
        json!({"branch": "feat/112-x"}),
    );
    assert_eq!(v["topic"], Value::Null);
}

#[test]
fn record_decision_appends_and_replaces_once() {
    let (_t, root, _) = repo();
    let mut s = server(&root);
    let (err, v, text) = call(
        &mut s,
        "seamdeck_record_decision",
        json!({
        "topic": "RL", "decision": "Lockout is 30 minutes.", "why": "Security review.",
        "supersedes": "D-02", "sources": ["https://example.com/discussion/12#note_9"], "session": "s-1"}),
    );
    assert!(!err, "{text}");
    assert_eq!(v["result"]["id"], "D-03");
    let doc = read(&root);
    let d = doc["decisions"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(
        d["by"],
        json!({"kind": "agent", "harness": "claude-code", "session": "s-1"})
    );
    assert_eq!(d["supersedes"], "D-02");
    validate_ok(&root);
    // context now shows D-03 only
    let (_, v, _) = call(&mut s, "seamdeck_context", json!({}));
    assert_eq!(v["decisions"].as_array().unwrap().len(), 1);
    assert_eq!(v["decisions"][0]["id"], "D-03");
    // D-02 cannot be replaced twice; unknown id refused.
    let (err, _, text) = call(
        &mut s,
        "seamdeck_record_decision",
        json!({"topic": "RL", "decision": "x", "why": "y", "supersedes": "D-02"}),
    );
    assert!(err && text.contains("already replaced by D-03"), "{text}");
    let (err, _, text) = call(
        &mut s,
        "seamdeck_record_decision",
        json!({"topic": "RL", "decision": "x", "why": "y", "supersedes": "D-77"}),
    );
    assert!(err && text.contains("no decision D-77"), "{text}");
}

#[test]
fn record_check_refuses_without_evidence_or_when_blocked_and_leaves_the_file_alone() {
    let (_t, root, head) = repo();
    let before = fs::read(root.join(RL)).unwrap();
    let mut s = server(&root);
    let (err, _, text) = call(
        &mut s,
        "seamdeck_record_check",
        json!({"topic": "RL", "id": "CHK-RL-04", "status": "pass", "commit": head}),
    );
    assert!(err && text.contains("BR-N03"), "{text}");
    let (err, _, text) = call(
        &mut s,
        "seamdeck_record_check",
        json!({"topic": "RL", "id": "CHK-RL-04", "status": "pass", "evidence": ["https://ci.example.com/1"]}),
    );
    assert!(err && text.contains("commit"), "{text}");
    let (err, _, text) = call(
        &mut s,
        "seamdeck_record_check",
        json!({"topic": "RL", "id": "CHK-RL-05", "status": "pass", "evidence": ["https://ci.example.com/1"], "commit": head}),
    );
    assert!(
        err && text.contains("BR-N05") && text.contains("OI-01"),
        "{text}"
    );
    let (err, _, text) = call(
        &mut s,
        "seamdeck_record_check",
        json!({"topic": "RL", "id": "CHK-RL-07", "status": "not_verified"}),
    );
    assert!(err && text.contains("retired"), "{text}");
    assert_eq!(
        fs::read(root.join(RL)).unwrap(),
        before,
        "a refused call never writes"
    );
}

#[test]
fn record_check_writes_the_verdict_and_keeps_unknown_fields() {
    let (_t, root, head) = repo();
    let mut doc = read(&root);
    doc["x_team_note"] = json!("kept");
    fs::write(root.join(RL), serde_json::to_string_pretty(&doc).unwrap()).unwrap();
    let mut s = server(&root);
    let (err, v, text) = call(
        &mut s,
        "seamdeck_record_check",
        json!({"topic": "RL", "id": "CHK-RL-04", "status": "pass",
        "evidence": ["https://ci.example.com/job/7"], "commit": head, "agent": "gpt"}),
    );
    assert!(!err, "{text}");
    assert_eq!(
        v["result"],
        json!({"id": "CHK-RL-04", "was": "fail", "status": "pass"})
    );
    let doc = read(&root);
    let c = doc["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "CHK-RL-04")
        .unwrap();
    assert_eq!(c["commit"], head);
    assert_eq!(
        c["by"],
        json!({"kind": "agent", "name": "gpt", "harness": "claude-code"})
    );
    assert_eq!(c["evidence"], json!(["https://ci.example.com/job/7"]));
    assert_eq!(doc["x_team_note"], "kept");
    assert!(
        v["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w.as_str().unwrap().contains("x_team_note"))
    );
    // canonical output (BR-Q11): sorted keys, trailing newline
    let text = fs::read_to_string(root.join(RL)).unwrap();
    assert!(text.ends_with("}\n") && text.find("\"brief\"") < text.find("\"checks\""));
    // context: the check now passes at HEAD, so it does not need a new look
    let (_, v, _) = call(&mut s, "seamdeck_context", json!({}));
    assert!(
        !v["checks"]["need_recheck"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == "CHK-RL-04")
    );
    // not_verified clears the verdict
    let (err, _, text) = call(
        &mut s,
        "seamdeck_record_check",
        json!({"topic": "RL", "id": "CHK-RL-04", "status": "not_verified"}),
    );
    assert!(!err, "{text}");
    let doc = read(&root);
    let c = doc["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "CHK-RL-04")
        .unwrap();
    assert!(c.get("commit").is_none() && c.get("by").is_none() && c["status"] == "not_verified");
    validate_ok(&root);
}

#[test]
fn record_open_item_adds_the_next_id_and_blocks_checks() {
    let (_t, root, _) = repo();
    let mut s = server(&root);
    let (err, v, text) = call(
        &mut s,
        "seamdeck_record_open_item",
        json!({"topic": "RL", "action": "add", "kind": "question", "text": "  Lock per tenant or per account?  ",
               "owner": "BA", "blocks": ["CHK-RL-06"], "agent": "codex"}),
    );
    assert!(!err, "{text}");
    assert_eq!(v["result"], json!({"id": "OI-03", "status": "open"}));
    let doc = read(&root);
    let oi = &doc["open_items"][2];
    assert_eq!(
        oi,
        &json!({"id": "OI-03", "kind": "question", "text": "Lock per tenant or per account?",
                "owner": "BA", "status": "open", "blocks": ["CHK-RL-06"]})
    );
    validate_ok(&root);
    // The new item shows up in the context the next agent reads.
    let (_, ctx, _) = call(&mut s, "seamdeck_context", json!({"topic": "RL"}));
    let open: Vec<&str> = ctx["open_items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["id"].as_str().unwrap())
        .collect();
    assert_eq!(open, ["OI-01", "OI-03"]);
}

#[test]
fn record_open_item_refuses_bad_input_and_leaves_the_file_alone() {
    let (_t, root, _) = repo();
    let before = fs::read_to_string(root.join(RL)).unwrap();
    let mut s = server(&root);
    for (args, want) in [
        (
            json!({"topic": "RL", "action": "add", "kind": "question", "text": "x", "owner": " "}),
            "owner",
        ),
        (
            json!({"topic": "RL", "action": "add", "kind": "todo", "text": "x", "owner": "BE"}),
            "kind must be",
        ),
        (
            json!({"topic": "RL", "action": "add", "kind": "blocker", "text": "x", "owner": "BE", "blocks": ["CHK-RL-99"]}),
            "CHK-RL-99",
        ),
        // A blocker on a check that already passed: the validator refuses (BR-N05).
        (
            json!({"topic": "RL", "action": "add", "kind": "blocker", "text": "x", "owner": "BE", "blocks": ["CHK-RL-01"]}),
            "CHK-RL-01",
        ),
        (
            json!({"topic": "RL", "action": "resolve", "id": "OI-02", "resolution": "again"}),
            "already resolved",
        ),
        (
            json!({"topic": "RL", "action": "resolve", "id": "OI-09", "resolution": "x"}),
            "no open item OI-09",
        ),
        (
            json!({"topic": "RL", "action": "resolve", "id": "OI-01", "resolution": "  "}),
            "resolution",
        ),
        (
            json!({"topic": "RL", "action": "resolve", "id": "OI-01", "resolution": "Redis", "decision": "Use Redis"}),
            "`why` is required",
        ),
        (
            json!({"topic": "RL", "action": "close", "id": "OI-01"}),
            "add or resolve",
        ),
    ] {
        let (err, _, text) = call(&mut s, "seamdeck_record_open_item", args.clone());
        assert!(err, "{args}");
        assert!(text.contains(want), "{args}: {text}");
    }
    assert_eq!(fs::read_to_string(root.join(RL)).unwrap(), before);
}

#[test]
fn resolving_with_a_choice_records_the_decision_in_the_same_write() {
    let (_t, root, _) = repo();
    let mut s = server(&root);
    let (err, v, text) = call(
        &mut s,
        "seamdeck_record_open_item",
        json!({"topic": "RL", "action": "resolve", "id": "OI-01", "resolution": "Redis, shared by all instances",
               "decision": "Keep the counter in Redis", "why": "Already deployed for sessions",
               "sources": ["https://example.com/chat/1"]}),
    );
    assert!(!err, "{text}");
    assert_eq!(v["result"]["decision"], "D-03");
    let doc = read(&root);
    assert_eq!(doc["open_items"][0]["status"], "resolved");
    assert_eq!(
        doc["open_items"][0]["resolution"],
        "Redis, shared by all instances (D-03)"
    );
    let d = doc["decisions"].as_array().unwrap().last().unwrap();
    assert_eq!(d["id"], "D-03");
    assert_eq!(d["by"]["harness"], "claude-code");
    validate_ok(&root);
}

#[test]
fn two_agents_writing_at_once_lose_nothing() {
    let (_t, root, _) = repo();
    let threads: Vec<_> = (0..4)
        .map(|n| {
            let root = root.clone();
            std::thread::spawn(move || {
                let mut s = server(&root);
                for i in 0..5 {
                    let (err, _, text) = call(&mut s, "seamdeck_record_decision",
                        json!({"topic": "RL", "decision": format!("agent {n} decision {i}"), "why": "test"}));
                    assert!(!err, "{text}");
                }
            })
        })
        .collect();
    for t in threads {
        t.join().unwrap();
    }
    let doc = read(&root);
    let mut ids: Vec<String> = doc["decisions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids.len(), 22);
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 22, "ids are unique");
    validate_ok(&root);
}

#[test]
fn long_context_is_cut_to_the_budget() {
    let (_t, root, _) = repo();
    let mut doc = read(&root);
    doc["brief"]["in_scope"] = json!(vec!["a long scope line that keeps going and going"; 200]);
    doc["brief"]["goal"] = json!("g".repeat(9_000));
    fs::write(root.join(RL), serde_json::to_string_pretty(&doc).unwrap()).unwrap();
    let (_, v, _) = call(
        &mut server(&root),
        "seamdeck_context",
        json!({"topic": "RL"}),
    );
    assert_eq!(v["truncated"], true);
    assert!(
        v.to_string().len() <= MAX_CONTEXT_CHARS + 8,
        "{}",
        v.to_string().len()
    );
    assert!(v["brief"].get("in_scope").is_none());
    assert_eq!(
        v["decisions"].as_array().unwrap().len(),
        1,
        "decisions are never cut"
    );
}

#[test]
fn defaults_expose_only_compound_tools() {
    let (_dir, root, _) = repo();
    let mut server = Server::new(root);
    let reply = server
        .handle_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
        .unwrap();
    let names: Vec<_> = reply["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "seamdeck_why",
            "seamdeck_path",
            "seamdeck_arch",
            "seamdeck_show",
            "seamdeck_refresh",
            "seamdeck_record",
            "seamdeck_map"
        ]
    );
    let reply = server
        .handle_line(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"seamdeck_gate"}}"#,
        )
        .unwrap();
    assert_eq!(reply["error"]["code"], -32602);
}

#[test]
fn default_prompt_refuses_legacy_modes() {
    let (_dir, root, _) = repo();
    let mut server = Server::new(root);
    let requested = json!({"jsonrpc":"2.0","id":4,"method":"prompts/get","params":{"name":"seamdeck_ship","arguments":{"ref":"#12","mode":"full"}}});
    let reply = server.handle_line(&requested.to_string()).unwrap();
    assert_eq!(reply["error"]["code"], -32602);
    assert!(
        reply["error"]["message"]
            .as_str()
            .unwrap()
            .contains("modes are disabled")
    );
}

#[test]
fn protocol_basics() {
    let (_t, root, _) = repo();
    let mut s = Server::legacy(root.clone());
    let r = s.handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"1999-01-01","clientInfo":{"name":"x"}}}"#).unwrap();
    assert_eq!(
        r["result"]["protocolVersion"],
        seamdeck_mcp::PROTOCOL_VERSIONS[0]
    );
    assert!(
        s.handle_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
            .is_none()
    );
    let r = s
        .handle_line(r#"{"jsonrpc":"2.0","id":2,"method":"resources/list"}"#)
        .unwrap();
    assert_eq!(r["error"]["code"], -32601);
    let r = s
        .handle_line(r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"rm_rf"}}"#)
        .unwrap();
    assert_eq!(r["error"]["code"], -32602);
    let r = s.handle_line("{not json").unwrap();
    assert_eq!(r["error"]["code"], -32700);
    let r = s
        .handle_line(r#"{"jsonrpc":"2.0","id":4,"method":"tools/list"}"#)
        .unwrap();
    let names: Vec<&str> = r["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "seamdeck_why",
            "seamdeck_path",
            "seamdeck_arch",
            "seamdeck_show",
            "seamdeck_refresh",
            "seamdeck_record",
            "seamdeck_context",
            "seamdeck_record_decision",
            "seamdeck_record_affect",
            "seamdeck_record_check",
            "seamdeck_record_open_item",
            "seamdeck_record_flow",
            "seamdeck_map",
            "seamdeck_gate"
        ]
    );
    let (err, _, text) = call(&mut s, "seamdeck_context", json!({"cwd": "relative/path"}));
    assert!(err && text.contains("absolute"), "{text}");
}

#[test]
fn gate_over_mcp_reads_only_and_names_the_blocker() {
    let (_t, root, _) = repo();
    let before = fs::read_to_string(root.join(RL)).unwrap();
    let mut s = server(&root);
    let (err, v, text) = call(&mut s, "seamdeck_gate", json!({"mode": "lite"}));
    assert!(!err, "{text}");
    assert_eq!(v["topic"], "RL");
    assert_eq!(v["base"], "main");
    assert_eq!(v["ok"], false);
    let rules: Vec<&str> = v["violations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["rule"].as_str().unwrap())
        .collect();
    assert_eq!(rules, ["open.blocker", "check.fail"], "OI-01 and CHK-RL-04");
    assert_eq!(fs::read_to_string(root.join(RL)).unwrap(), before);
    let (err, _, text) = call(&mut s, "seamdeck_gate", json!({"mode": "strict"}));
    assert!(err && text.contains("lite or full"), "{text}");
}

#[test]
fn map_over_mcp_is_plain_text_and_reads_only() {
    let (_t, root, _) = repo();
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname = \"demo\"\ndescription = \"A demo.\"\n",
    )
    .unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
    let mut s = server(&root);
    let (err, v, text) = call(&mut s, "seamdeck_map", json!({}));
    assert!(!err, "{text}");
    assert!(text.starts_with("repo "), "plain text, not JSON: {text}");
    assert!(
        text.contains("- . [rust] 1/1: A demo. · entry src/main.rs"),
        "{text}"
    );
    assert!(!text.contains("insight topics:"), "{text}");
    assert_eq!(
        v["base"],
        Value::Null,
        "no base.json: scanned, nothing written"
    );
    assert!(!root.join("docs/insights/base.json").exists());
    let (err, _, text) = call(&mut s, "seamdeck_map", json!({"module": "."}));
    assert!(!err && text.contains("- src/main.rs"), "{text}");
    let (err, _, text) = call(&mut s, "seamdeck_map", json!({"module": "nope"}));
    assert!(err && text.contains("modules:"), "{text}");
}

#[test]
fn ship_prompt_over_mcp() {
    let (_t, root, _) = repo();
    let mut s = server(&root);
    let r = s
        .handle_line(r#"{"jsonrpc":"2.0","id":5,"method":"prompts/list"}"#)
        .unwrap();
    assert_eq!(r["result"]["prompts"][0]["name"], "seamdeck_ship");
    let msg = json!({"jsonrpc": "2.0", "id": 6, "method": "prompts/get",
        "params": {"name": "seamdeck_ship", "arguments": {"ref": "demo#12", "branch": "feat/12-login"}}});
    let r = s.handle_line(&msg.to_string()).unwrap();
    let text = r["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap();
    assert!(text.starts_with("Ship demo#12"), "{text}");
    assert!(text.contains("Record zero or one"), "{text}");
    for hint in ["seamdeck_gate", "`arch`", "`why`", "`path`"] {
        assert!(!text.contains(hint), "unexpected {hint}: {text}");
    }
    let msg = json!({"jsonrpc": "2.0", "id": 7, "method": "prompts/get",
        "params": {"name": "seamdeck_ship", "arguments": {}}});
    let r = s.handle_line(&msg.to_string()).unwrap();
    assert_eq!(r["error"]["code"], -32602);
}

fn call_from(s: &mut Server, meta: Value, name: &str, args: Value) -> (bool, String) {
    let msg = json!({"jsonrpc": "2.0", "id": 9, "method": "tools/call",
        "params": {"name": name, "arguments": args, "_meta": meta}});
    let r = s.handle_line(&msg.to_string()).unwrap();
    let text = r["result"]["content"][0]["text"].as_str().unwrap_or("");
    (r["result"]["isError"] == true, text.to_owned())
}

fn pass(head: &str, id: &str) -> Value {
    json!({"topic": "RL", "id": id, "status": "pass", "commit": head,
           "evidence": ["https://ci.example.com/1"]})
}

fn review(head: &str) -> Value {
    json!({"topic": "RL", "action": "review", "verdict": "pass", "commit": head,
           "evidence": ["https://ci.example.com/review"]})
}

#[test]
fn a_builder_cannot_review_and_another_session_can() {
    let (_t, root, head) = repo();
    let mut s = server(&root);
    let level = json!({"topic": "RL", "action": "level", "level": "standard", "reason": "sign-in"});
    let (err, _, text) = call(&mut s, "seamdeck_record_flow", level);
    assert!(!err, "{text}");

    // No session anywhere: neither a verdict nor a review is written.
    let start = fs::read(root.join(RL)).unwrap();
    for (tool, args) in [
        ("seamdeck_record_check", pass(&head, "CHK-RL-04")),
        ("seamdeck_record_flow", review(&head)),
    ] {
        let (err, _, text) = call(&mut s, tool, args);
        assert!(err && text.contains("session"), "{text}");
        assert_eq!(fs::read(root.join(RL)).unwrap(), start);
    }

    // A verifies, B overwrites the same verdict: both built it.
    let from = |id: &str| json!({"threadId": id});
    for id in ["thread-a", "thread-b"] {
        let args = pass(&head, "CHK-RL-04");
        let (err, text) = call_from(&mut s, from(id), "seamdeck_record_check", args);
        assert!(!err, "{text}");
    }
    let built = fs::read(root.join(RL)).unwrap();
    for id in ["thread-a", "thread-b"] {
        // Claiming another session does not help: the host's answer wins.
        let mut args = review(&head);
        args["session"] = json!("thread-c");
        let (err, text) = call_from(&mut s, from(id), "seamdeck_record_flow", args);
        assert!(err && text.contains("not independent"), "{text}");
        assert_eq!(fs::read(root.join(RL)).unwrap(), built);
    }

    let (err, text) = call_from(
        &mut s,
        from("thread-c"),
        "seamdeck_record_flow",
        review(&head),
    );
    assert!(!err, "{text}");
    let doc = read(&root);
    assert_eq!(doc["delivery"]["review"]["by"]["session"], "thread-c");
    let builders = doc["delivery"]["builders"].as_array().unwrap();
    assert!(builders.contains(&json!("thread-a")) && builders.contains(&json!("thread-b")));
    validate_ok(&root);
}

#[test]
fn the_session_comes_from_the_variable_of_the_harness_in_use() {
    let (_t, root, head) = repo();
    // Claude Code started from inside Hermes sees both variables.
    let mut s = server(&root).with_env(|k| match k {
        "CLAUDE_CODE_SESSION_ID" => Some("claude-1".into()),
        "HERMES_SESSION_ID" => Some("hermes-1".into()),
        _ => None,
    });
    let mut args = pass(&head, "CHK-RL-04");
    args["session"] = json!("made-up");
    let (err, _, text) = call(&mut s, "seamdeck_record_check", args);
    assert!(!err, "{text}");
    let doc = read(&root);
    let checks = doc["checks"].as_array().unwrap();
    let c = checks.iter().find(|c| c["id"] == "CHK-RL-04").unwrap();
    assert_eq!(c["by"]["session"], "claude-1");
}

/// Build in one session, let a subagent ask for changes, then have another one pass the fix.
#[test]
fn a_fresh_subagent_reviews_and_another_one_passes_the_fix() {
    let (_t, root, head) = repo();
    // Claude Code: the agent and its subagents share one server and one session.
    let mut s =
        server(&root).with_env(|k| (k == "CLAUDE_CODE_SESSION_ID").then(|| "claude-1".to_owned()));
    let level = json!({"topic": "RL", "action": "level", "level": "standard", "reason": "sign-in"});
    call(&mut s, "seamdeck_record_flow", level);
    let (err, _, text) = call(&mut s, "seamdeck_record_check", pass(&head, "CHK-RL-04"));
    assert!(!err, "{text}");
    let named = |name: &str, verdict: &str, findings: Value| {
        let mut args = review(&head);
        args["subagent"] = json!(name);
        args["verdict"] = json!(verdict);
        args["findings"] = findings;
        args
    };
    let refused = |s: &mut Server, meta: Value, args: Value, why: &str| {
        let before = fs::read(root.join(RL)).unwrap();
        let (err, text) = call_from(s, meta, "seamdeck_record_flow", args);
        assert!(err && text.contains(why), "{text}");
        assert_eq!(fs::read(root.join(RL)).unwrap(), before);
    };

    refused(&mut s, json!({}), review(&head), "fresh subagent");
    let first = named("review-1", "changes", json!(["src/a.rs resets too early"]));
    let (err, _, text) = call(&mut s, "seamdeck_record_flow", first);
    assert!(!err, "{text}");
    let same = named("review-1", "pass", json!([]));
    refused(&mut s, json!({}), same, "asked for the changes");
    let second = named("review-2", "pass", json!([]));
    let (err, _, text) = call(&mut s, "seamdeck_record_flow", second);
    assert!(!err, "{text}");
    let doc = read(&root);
    assert_eq!(
        doc["delivery"]["review"]["by"]["session"],
        "claude-1/review-2"
    );
    validate_ok(&root);

    // Codex tells subagents apart itself, so a builder cannot pass for one by naming itself.
    let builder = json!({"threadId": "thread-a"});
    let args = pass(&head, "CHK-RL-04");
    let (err, text) = call_from(&mut s, builder.clone(), "seamdeck_record_check", args);
    assert!(!err, "{text}");
    let args = named("review-3", "pass", json!([]));
    refused(&mut s, builder, args, "not independent");
}

#[test]
fn a_context_over_budget_sheds_decision_extras_and_keeps_the_goal() {
    let (_t, root, _) = repo();
    let mut doc = read(&root);
    let goal = "Stop brute force on login without locking honest users out. ".repeat(3);
    doc["brief"]["goal"] = json!(goal);
    let mut d = doc["decisions"][0].clone();
    d["why"] = json!("because ".repeat(40));
    d["quote"] = json!("the user said ".repeat(40));
    let paths = vec!["apps/a/very/long/path/of/a/module/**"; 20];
    d["affects"] = json!([
        {"place": "Lockout mail", "status": "todo", "paths": paths},
        {"place": "Admin page", "status": "not_affected", "reason": "r"},
    ]);
    let many: Vec<Value> = (1..=12)
        .map(|n| {
            let mut d = d.clone();
            d["id"] = json!(format!("D-{n:02}"));
            let o = d.as_object_mut().unwrap();
            o.remove("supersedes");
            // The first one has only the person's words to show for it.
            if n == 1 {
                o.remove("sources");
            }
            d
        })
        .collect();
    doc["decisions"] = json!(many);
    fs::write(root.join(RL), serde_json::to_string_pretty(&doc).unwrap()).unwrap();
    let (_, v, text) = call(
        &mut server(&root),
        "seamdeck_context",
        json!({"topic": "RL"}),
    );
    assert_eq!(v["truncated"], true, "{text}");
    assert_eq!(
        v["brief"]["goal"],
        json!(goal),
        "the goal is not the thing to lose"
    );
    let sent = v["decisions"].as_array().unwrap();
    assert_eq!(sent.len(), 12, "decisions are never cut");
    for d in sent {
        assert!(d["decision"].is_string() && d["why"].is_string() && d.get("source").is_some());
        assert_eq!(
            d["affects"],
            json!([{"place": "Lockout mail", "status": "todo"}]),
            "work left stays"
        );
        assert_eq!(d.get("quote").is_some(), d["id"] == "D-01", "{d}");
    }
    assert!(
        !text.contains('\n'),
        "the agent reads what was measured: {text}"
    );
}
