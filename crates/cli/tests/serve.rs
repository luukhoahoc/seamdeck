//! `seamdeck serve` end to end: one per user (BR-X07, AC-X07), hello fixes the host and checks
//! the contract range (BR-X02), capabilities still come from work.json (BR-W02).
#![cfg(unix)]

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

struct Serve {
    child: Child,
    dir: tempfile::TempDir,
}

impl Drop for Serve {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn cmd(home: &Path) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_seamdeck"));
    c.env_clear()
        .env("HOME", home)
        .env("XDG_CONFIG_HOME", home.join("config"))
        .env("XDG_STATE_HOME", home.join("state"))
        .env("XDG_RUNTIME_DIR", home.join("run"))
        .env("PATH", home.join("bin"));
    c
}

fn start() -> Serve {
    start_with(&[])
}

fn start_with(flags: &[&str]) -> Serve {
    let dir = tempfile::tempdir().unwrap();
    let child = cmd(dir.path())
        .arg("serve")
        .args(flags)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let s = Serve { child, dir };
    let deadline = Instant::now() + Duration::from_secs(10);
    while !s.socket().exists() {
        assert!(Instant::now() < deadline, "serve did not start");
        std::thread::sleep(Duration::from_millis(20));
    }
    s
}

impl Serve {
    fn run_dir(&self) -> PathBuf {
        self.dir.path().join("run/seamdeck")
    }
    fn socket(&self) -> PathBuf {
        self.run_dir().join("serve.sock")
    }
    fn connect(&self) -> Conn {
        let s = UnixStream::connect(self.socket()).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        Conn {
            r: BufReader::new(s.try_clone().unwrap()),
            w: s,
            next: 0,
        }
    }
}

struct Conn {
    r: BufReader<UnixStream>,
    w: UnixStream,
    next: u64,
}

impl Conn {
    fn raw(&mut self, line: &str) -> Value {
        writeln!(self.w, "{line}").unwrap();
        let mut out = String::new();
        self.r.read_line(&mut out).unwrap();
        serde_json::from_str(&out).unwrap_or_else(|e| panic!("{e}: {out}"))
    }
    fn req(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let v = self.raw(
            &json!({"jsonrpc": "2.0", "id": self.next, "method": method, "params": params})
                .to_string(),
        );
        assert_eq!(v["id"], self.next, "{v}");
        v
    }
}

#[test]
fn ac_x07_one_serve_per_user_and_the_socket_is_private() {
    let s = start();
    let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&s.run_dir()), 0o700);
    assert_eq!(mode(&s.socket()), 0o600);

    let o = cmd(s.dir.path()).arg("serve").output().unwrap();
    assert!(o.status.success());
    let out = String::from_utf8_lossy(&o.stdout);
    assert!(out.contains("already running"), "{out}");
    // the first one still answers
    let mut c = s.connect();
    assert_eq!(
        c.req("hello", json!({"host": "web"}))["result"]["transport"],
        "serve"
    );
}

#[test]
fn a_runtime_dir_open_to_others_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let run = dir.path().join("run/seamdeck");
    fs::create_dir_all(&run).unwrap();
    fs::set_permissions(&run, fs::Permissions::from_mode(0o777)).unwrap();
    let o = cmd(dir.path()).arg("serve").output().unwrap();
    assert_eq!(o.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&o.stderr).contains("mode 0700"));
    assert!(!run.join("serve.sock").exists());
}

#[test]
fn a_stale_socket_from_a_dead_serve_is_replaced() {
    let s = start();
    let dir = s.dir.path().to_path_buf();
    let mut s = s;
    s.child.kill().unwrap();
    s.child.wait().unwrap();
    assert!(s.socket().exists(), "SIGKILL leaves the socket behind");
    let mut child = cmd(&dir)
        .arg("serve")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert!(line.contains("listening"), "{line}");
    let mut c = s.connect();
    assert!(c.req("hello", json!({"host": "web"}))["result"].is_object());
    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn hello_fixes_the_host_and_checks_the_contract_range() {
    let s = start();
    let mut c = s.connect();
    let e = c.req("ping", json!({}));
    assert_eq!(e["error"]["data"]["kind"], "HelloRequired");

    let e = c.req("hello", json!({"host": "web", "requires": ">=2.0 <3"}));
    assert_eq!(e["error"]["code"], -32005);
    assert_eq!(e["error"]["data"]["kind"], "IncompatibleVersion");
    let e = c.req("hello", json!({"host": "Not A Host"}));
    assert_eq!(e["error"]["data"]["kind"], "InvalidParams");

    let ok = c.req("hello", json!({"host": "hermes", "requires": ">=1.0 <2"}));
    assert_eq!(ok["result"]["version"], "1.0.0");
    assert_eq!(ok["result"]["host"], "hermes");
    let again = c.req("hello", json!({"host": "omp"}));
    assert_eq!(again["error"]["data"]["kind"], "InvalidRequest");
    assert_eq!(c.req("ping", json!({}))["result"]["host"], "hermes");
}

#[test]
fn json_rpc_framing_errors() {
    let s = start();
    let mut c = s.connect();
    assert_eq!(c.raw("{not json")["error"]["code"], -32700);
    assert_eq!(c.raw("[1,2]")["error"]["code"], -32600);
    assert_eq!(
        c.raw(r#"{"id":1,"method":"ping"}"#)["error"]["code"],
        -32600
    );
    assert_eq!(
        c.raw(r#"{"jsonrpc":"2.0","id":2,"method":"hello","params":[1]}"#)["error"]["code"],
        -32602
    );
    // a notification gets no reply: the next reply is for id 3
    writeln!(
        c.w,
        r#"{{"jsonrpc":"2.0","method":"hello","params":{{"host":"web"}}}}"#
    )
    .unwrap();
    let v = c.raw(r#"{"jsonrpc":"2.0","id":3,"method":"ping"}"#);
    assert_eq!(
        (v["id"].clone(), v["result"]["host"].clone()),
        (json!(3), json!("web"))
    );
    assert_eq!(c.req("nope", json!({}))["error"]["code"], -32601);
}

#[test]
fn write_capability_comes_from_work_json_not_from_the_connection() {
    let s = start();
    let bin = s.dir.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    let mark = bin.join("ran");
    fs::write(
        bin.join("glab"),
        format!("#!/bin/sh\n: > '{}'\necho ok\n", mark.display()),
    )
    .unwrap();
    fs::set_permissions(bin.join("glab"), fs::Permissions::from_mode(0o755)).unwrap();
    let write = json!({"tool": "glab", "args": ["api", "-X", "POST", "projects/1/issues", "-f", "title=x"]});

    let mut codex = s.connect();
    codex.req("hello", json!({"host": "codex"}));
    let e = codex.req("work.cli", write.clone());
    assert_eq!(e["error"]["data"]["kind"], "PermissionError");
    assert!(!mark.exists());

    // the settings page on another connection turns write on for codex; codex's next call sees it
    let mut settings = s.connect();
    settings.req("hello", json!({"host": "web"}));
    let r = settings.req("work.host.set", json!({"host": "codex", "write": true}));
    assert_eq!(r["result"]["write"], true, "{r}");
    let ok = codex.req("work.cli", write);
    assert_eq!(ok["result"]["output"], "ok\n", "{ok}");
    assert!(mark.exists());
}

#[test]
fn list_cache_survives_reconnect_but_not_a_write() {
    let s = start();
    let bin = s.dir.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    let stub = bin.join("glab");
    fs::write(
        &stub,
        "#!/bin/sh\nread reply < \"$HOME/reply\"\necho \"$reply\"\n",
    )
    .unwrap();
    fs::set_permissions(&stub, fs::Permissions::from_mode(0o755)).unwrap();
    let reply = s.dir.path().join("reply");
    let list = json!({"tool":"glab", "args":["api","projects/1/issues"], "listCache":"prefer"});
    let mut panel = s.connect();
    panel.req("hello", json!({"host":"openchamber"}));
    fs::write(&reply, "[1]\n").unwrap();
    assert_eq!(
        panel.req("work.cli", list.clone())["result"]["output"],
        "[1]\n"
    );
    drop(panel);

    let mut next = s.connect();
    next.req("hello", json!({"host":"hermes"}));
    fs::write(&reply, "[2]\n").unwrap();
    let read = |c: &mut Conn| c.req("work.cli", list.clone())["result"]["output"].clone();
    assert_eq!(read(&mut next), "[1]\n");
    let mut refresh = list.clone();
    refresh["listCache"] = json!("refresh");
    assert_eq!(next.req("work.cli", refresh)["result"]["output"], "[2]\n");
    fs::write(&reply, "[3]\n").unwrap();
    assert_eq!(read(&mut next), "[2]\n");
    let write = json!({"tool":"glab", "args":["api","-X","POST","projects/1/issues"], "listCache":"prefer"});
    let denied = next.req("work.cli", write.clone());
    assert_eq!(denied["error"]["data"]["kind"], "PermissionError");
    next.req("work.host.set", json!({"host":"hermes", "write":true}));
    assert!(next.req("work.cli", write).get("result").is_some());
    assert_eq!(read(&mut next), "[3]\n");
}

#[test]
fn a_service_written_before_0_6_still_starts() {
    let s = start_with(&[
        "--codex",
        "--codex-ui",
        "/gone",
        "--codex-port",
        "9230",
        "--codex-features",
        "work,insight,fast",
    ]);
    let hello = s.connect().req("hello", json!({"host": "codex"}));
    assert!(hello["error"].is_null(), "{hello}");
}

#[test]
fn many_hosts_at_once() {
    let s = start();
    let handles: Vec<_> = ["omp", "codex", "hermes", "web", "mcp", "cli"]
        .into_iter()
        .map(|h| {
            let mut c = s.connect();
            std::thread::spawn(move || {
                c.req("hello", json!({"host": h}));
                (0..20).all(|_| c.req("ping", json!({}))["result"]["host"] == h)
            })
        })
        .collect();
    assert!(handles.into_iter().all(|t| t.join().unwrap()));
}
