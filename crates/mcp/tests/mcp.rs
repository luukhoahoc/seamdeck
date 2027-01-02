//! The agent tools over MCP (spec 04 §3.1).

use std::fs;
use std::path::PathBuf;
use std::process::Command;

use seamdeck_mcp::Server;
use serde_json::{Value, json};

fn repo() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("app");
    fs::create_dir(&root).unwrap();
    let init = Command::new("git")
        .args(["init", "-q"])
        .current_dir(&root)
        .status();
    assert!(init.unwrap().success());
    (tmp, root)
}

fn call(s: &mut Server, name: &str, args: Value) -> (bool, String) {
    let msg = json!({"jsonrpc": "2.0", "id": 9, "method": "tools/call",
        "params": {"name": name, "arguments": args}});
    let r = s.handle_line(&msg.to_string()).unwrap();
    let res = &r["result"];
    let text = res["content"][0]["text"].as_str().unwrap_or("").to_owned();
    (res["isError"] == true, text)
}

#[test]
fn protocol_basics() {
    let (_t, root) = repo();
    let mut s = Server::new(root);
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
        .handle_line(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"seamdeck_gate"}}"#,
        )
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
            "seamdeck_map"
        ]
    );
    let (err, text) = call(&mut s, "seamdeck_map", json!({"cwd": "relative/path"}));
    assert!(err && text.contains("absolute"), "{text}");
}

#[test]
fn map_over_mcp_is_plain_text_and_reads_only() {
    let (_t, root) = repo();
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname = \"demo\"\ndescription = \"A demo.\"\n",
    )
    .unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
    let mut s = Server::new(root.clone());
    let (err, text) = call(&mut s, "seamdeck_map", json!({}));
    assert!(!err, "{text}");
    assert!(text.starts_with("repo "), "plain text, not JSON: {text}");
    assert!(
        text.contains("- . [rust] 1/1: A demo. · entry src/main.rs"),
        "{text}"
    );
    assert!(!root.join("docs").exists(), "nothing is written");
    let (err, text) = call(&mut s, "seamdeck_map", json!({"module": "."}));
    assert!(!err && text.contains("- src/main.rs"), "{text}");
    let (err, text) = call(&mut s, "seamdeck_map", json!({"module": "nope"}));
    assert!(err && text.contains("modules:"), "{text}");
}

#[test]
fn ship_prompt_over_mcp() {
    let (_t, root) = repo();
    let mut s = Server::new(root);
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
