//! `seamdeck web`: loopback only, token on every RPC, Host/Origin checks, static files confined to
//! the bundle dir, strict CSP; the settings commands work through it.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};

use serde_json::{Value, json};

struct Web {
    child: Child,
    port: u16,
    token: String,
    dir: tempfile::TempDir,
}

impl Drop for Web {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn start() -> Web {
    let dir = tempfile::tempdir().unwrap();
    let ui = dir.path().join("ui");
    fs::create_dir_all(ui.join("assets")).unwrap();
    fs::write(ui.join("index.html"), "<!doctype html><title>t</title>").unwrap();
    fs::write(ui.join("seamdeck.js"), "console.log(1)").unwrap();
    fs::write(ui.join(".secret.js"), "x").unwrap();
    fs::write(dir.path().join("outside.js"), "x").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(dir.path().join("outside.js"), ui.join("link.js")).unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_seamdeck"))
        .env_clear()
        .env("HOME", dir.path())
        .env("XDG_CONFIG_HOME", dir.path().join("config"))
        .env("XDG_STATE_HOME", dir.path().join("state"))
        .env("PATH", dir.path().join("bin"))
        .args(["web", "--ui"])
        .arg(&ui)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    // seamdeck web: open http://127.0.0.1:PORT/#token=HEX
    let url = line.trim().rsplit(' ').next().unwrap().to_owned();
    let rest = url
        .strip_prefix("http://127.0.0.1:")
        .unwrap_or_else(|| panic!("{line}"));
    let (port, token) = rest.split_once("/#token=").unwrap();
    assert_eq!(token.len(), 64);
    Web {
        child,
        port: port.parse().unwrap(),
        token: token.to_owned(),
        dir,
    }
}

/// Raw HTTP/1.1 exchange: (status, headers, body).
fn http(port: u16, req: &str) -> (u16, String, String) {
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.write_all(req.as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap_or((&out, ""));
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    (status, head.to_owned(), body.to_owned())
}

fn get(port: u16, path: &str) -> (u16, String, String) {
    http(
        port,
        &format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
    )
}

fn rpc_with(w: &Web, extra: &str, token: &str, body: &Value) -> (u16, String) {
    let b = body.to_string();
    let (s, _, out) = http(
        w.port,
        &format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\n\
             Authorization: Bearer {token}\r\n{extra}Content-Length: {}\r\n\r\n{b}",
            w.port,
            b.len()
        ),
    );
    (s, out)
}

fn rpc(w: &Web, method: &str, params: Value) -> Value {
    let (s, out) = rpc_with(
        w,
        "",
        &w.token,
        &json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}),
    );
    assert_eq!(s, 200, "{out}");
    serde_json::from_str(&out).unwrap()
}

#[test]
fn static_files_stay_in_the_bundle_dir_and_pages_get_a_csp() {
    let w = start();
    let (s, head, body) = get(w.port, "/");
    assert_eq!(s, 200);
    assert!(body.contains("<title>t</title>"));
    assert!(
        head.contains("Content-Security-Policy: default-src 'none'; script-src 'self'"),
        "{head}"
    );
    assert!(head.contains("X-Content-Type-Options: nosniff"));
    assert_eq!(get(w.port, "/seamdeck.js").0, 200);
    for p in [
        "/../outside.js",
        "/.secret.js",
        "/link.js",
        "/%2e%2e/outside.js",
        "/assets",
        "/nope.js",
        "/index.exe",
    ] {
        assert_eq!(get(w.port, p).0, 404, "{p}");
    }
}

#[test]
fn rpc_needs_the_token_the_right_host_and_no_foreign_origin() {
    let w = start();
    let ping = json!({"jsonrpc": "2.0", "id": 1, "method": "ping"});
    assert_eq!(rpc_with(&w, "", "0".repeat(64).as_str(), &ping).0, 401);
    assert_eq!(rpc_with(&w, "", "", &ping).0, 401);
    assert_eq!(
        rpc_with(&w, "Origin: https://evil.example\r\n", &w.token, &ping).0,
        403
    );
    assert_eq!(
        rpc_with(
            &w,
            &format!("Origin: http://127.0.0.1:{}\r\n", w.port),
            &w.token,
            &ping
        )
        .0,
        200
    );
    // DNS rebinding: right token, wrong Host
    let b = ping.to_string();
    let (s, _, _) = http(
        w.port,
        &format!(
            "POST /rpc HTTP/1.1\r\nHost: evil.example:{}\r\nContent-Type: application/json\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\n\r\n{b}",
            w.port,
            w.token,
            b.len()
        ),
    );
    assert_eq!(s, 403);
    let (s, _, _) = http(
        w.port,
        &format!("GET /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", w.port),
    );
    assert_eq!(s, 405);

    let v = rpc(&w, "ping", json!({}));
    assert_eq!(
        (
            v["result"]["host"].clone(),
            v["result"]["transport"].clone()
        ),
        (json!("web"), json!("web"))
    );
    // hello is not part of the web endpoint: the host is fixed
    assert_eq!(
        rpc(&w, "hello", json!({"host": "codex"}))["error"]["code"],
        -32600
    );
}

#[test]
fn settings_round_trip_through_web() {
    let w = start();
    let draft = json!({
        "connections": [{"id": "c1", "name": "GL", "platform": "gitlab", "via": "token", "host": "", "tokenEnv": "GITLAB_TOKEN"}],
        "views": [{"id": "v1", "connId": "c1", "name": "P", "kind": "pipelines", "project": "g", "scope": "group",
                   "who": "", "members": "", "columns": "", "team": "", "branch": ""}],
        "active": "v1",
    });
    // dry run: problems come back, nothing written
    let mut dry = draft.clone();
    dry["dryRun"] = json!(true);
    let v = rpc(&w, "work.config.set", dry);
    let problems = v["result"]["problems"].to_string();
    assert!(problems.contains("pipelines need one project"), "{v}");
    assert!(!w.dir.path().join("config/seamdeck/work.json").exists());

    let mut ok = draft.clone();
    ok["views"][0]["scope"] = json!("project");
    assert_eq!(rpc(&w, "work.config.set", ok)["result"]["saved"], true);
    let got = rpc(&w, "work.config.get", json!({}));
    assert_eq!(got["result"]["views"][0]["scope"], "project");
    assert_eq!(got["result"]["hosts"], json!({}));

    rpc(&w, "work.host.set", json!({"host": "codex", "write": true}));
    rpc(
        &w,
        "work.host.set",
        json!({"host": "codex", "write": false}),
    );
    let a = rpc(&w, "work.audit.list", json!({"limit": 1}));
    let entries = a["result"]["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(
        (entries[0]["by"].clone(), entries[0]["write"].clone()),
        (json!("web"), json!(false))
    );
    assert_eq!(
        rpc(&w, "work.audit.list", json!({"limit": 0}))["error"]["code"],
        -32602
    );

    let check = rpc(&w, "work.check", json!({}));
    assert_eq!(check["result"]["connections"][0]["ready"], false);
}

/// AC-W01 + AC-W03 through the web host, the way the Work UI calls core: a write is refused while
/// `web` is read-only (glab never starts), runs once the user turns write on for `web`, and a
/// read always runs.
#[cfg(unix)]
#[test]
fn work_writes_through_web_follow_the_web_capability() {
    use std::os::unix::fs::PermissionsExt;
    let w = start();
    let bin = w.dir.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    let mark = w.dir.path().join("glab-ran");
    let glab = bin.join("glab");
    fs::write(
        &glab,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\necho '{{\"iid\":7}}'\n",
            mark.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&glab, fs::Permissions::from_mode(0o755)).unwrap();
    let move_card = json!({"tool": "glab", "args": ["api", "-X", "PUT", "projects/1/issues/7", "-f", "labels=Doing"]});

    assert_eq!(
        rpc(&w, "ping", json!({}))["result"]["capabilities"]["write"],
        false
    );
    let v = rpc(&w, "work.cli", move_card.clone());
    assert_eq!(v["error"]["data"]["kind"], "PermissionError", "{v}");
    assert!(!mark.exists(), "glab ran on a refused write");

    // write on for another host changes nothing here
    rpc(&w, "work.host.set", json!({"host": "codex", "write": true}));
    let v = rpc(&w, "work.cli", move_card.clone());
    assert_eq!(v["error"]["data"]["kind"], "PermissionError", "{v}");
    assert!(!mark.exists());

    rpc(&w, "work.host.set", json!({"host": "web", "write": true}));
    assert_eq!(
        rpc(&w, "ping", json!({}))["result"]["capabilities"]["write"],
        true
    );
    let v = rpc(&w, "work.cli", move_card);
    assert_eq!(v["result"]["output"], "{\"iid\":7}\n", "{v}");
    assert_eq!(
        fs::read_to_string(&mark).unwrap(),
        "api\n-X\nPUT\nprojects/1/issues/7\n-f\nlabels=Doing\n"
    );

    rpc(&w, "work.host.set", json!({"host": "web", "write": false}));
    fs::remove_file(&mark).unwrap();
    let v = rpc(
        &w,
        "work.cli",
        json!({"tool": "glab", "args": ["api", "projects/1/issues/7"]}),
    );
    assert!(v["result"].is_object(), "{v}");
    assert!(mark.exists(), "a read runs read-only");
}

#[test]
fn web_refuses_to_start_without_a_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let o = Command::new(env!("CARGO_BIN_EXE_seamdeck"))
        .env("XDG_CONFIG_HOME", dir.path())
        .args(["web", "--ui"])
        .arg(dir.path().join("missing"))
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&o.stderr).contains("no UI bundle"));
}
