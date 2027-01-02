//! AC-X01: every transport a host uses answers the same questions with the same data, for one
//! fixture repository and one mock tracker per platform. The page that counts topics, checks,
//! diagrams and issues is shared, so equal answers are equal numbers on every adapter.
//!
//! Not covered: omp, which links `seamdeck-core` in its own repository (P2e).
#![cfg(unix)]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};
use std::{fs, thread};

use serde_json::{Value, json};

const TOKEN_ENV: &str = "MOCK_TRACKER_TOKEN";
const GITLAB_ISSUES: &str =
    r#"[{"iid":1,"labels":["DOING"]},{"iid":2,"labels":["DOING"]},{"iid":3,"labels":["REVIEW"]}]"#;
const GITHUB_ISSUES: &str =
    r#"[{"number":7,"labels":[{"name":"DOING"}]},{"number":8,"labels":[]}]"#;

/// Answers every request on a loopback port with the issues of the platform in its path.
fn mock_tracker() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap() > 2 {
                line.clear();
            }
            let body = if first.contains("/api/v4/") {
                GITLAB_ISSUES
            } else {
                GITHUB_ISSUES
            };
            write!(
                stream,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    port
}

struct Env {
    dir: tempfile::TempDir,
    bin: PathBuf,
}

impl Env {
    fn new(port: u16) -> Self {
        let dir = tempfile::tempdir().unwrap();
        // `mcp --app-html` wants its pages beside the binary, like an installed package.
        let pkg = dir.path().join("pkg");
        fs::create_dir_all(&pkg).unwrap();
        let bin = pkg.join("seamdeck");
        fs::copy(env!("CARGO_BIN_EXE_seamdeck"), &bin).unwrap();
        for page in ["insight.html", "app.html"] {
            fs::write(pkg.join(page), "<!doctype html><title>t</title>").unwrap();
        }
        let connections = ["gitlab", "github"].map(|p| {
            json!({"id": p, "name": p, "platform": p, "via": "token",
                "host": format!("127.0.0.1:{port}"), "tokenEnv": TOKEN_ENV})
        });
        let config = dir.path().join("config/seamdeck");
        fs::create_dir_all(&config).unwrap();
        fs::write(
            config.join("work.json"),
            json!({"version": 1, "connections": connections}).to_string(),
        )
        .unwrap();
        Env { dir, bin }
    }

    fn cmd(&self, program: impl AsRef<std::ffi::OsStr>) -> Command {
        let home = self.dir.path();
        let mut c = Command::new(program);
        c.env_clear()
            .env("SEAMDECK_LEGACY_INSIGHT", "1")
            .env("HOME", home)
            .env("XDG_CONFIG_HOME", home.join("config"))
            .env("XDG_STATE_HOME", home.join("state"))
            .env("XDG_RUNTIME_DIR", home.join("run"))
            .env("PATH", std::env::var_os("PATH").unwrap())
            .env(TOKEN_ENV, "mock-token");
        c
    }
}

/// A child that speaks one JSON message per line on stdin and stdout.
struct Lines {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next: u64,
}

impl Lines {
    fn start(mut command: Command) -> Self {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Lines {
            child,
            stdin,
            stdout,
            next: 0,
        }
    }

    fn call(&mut self, method: &str, params: &Value) -> Value {
        self.next += 1;
        let line = json!({"jsonrpc": "2.0", "id": self.next, "method": method, "params": params});
        writeln!(self.stdin, "{line}").unwrap();
        let mut reply = String::new();
        self.stdout.read_line(&mut reply).unwrap();
        serde_json::from_str(&reply).unwrap_or_else(|e| panic!("{e}: {reply}"))
    }
}

impl Drop for Lines {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Stopped(Child);

impl Drop for Stopped {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn parse(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .unwrap_or_else(|e| panic!("{e}: {}", String::from_utf8_lossy(bytes)))
}

fn result(reply: Value) -> Value {
    assert!(reply["error"].is_null(), "{reply}");
    reply["result"].clone()
}

#[test]
fn ac_x01_every_transport_gives_the_same_insight_and_issues() {
    let port = mock_tracker();
    let env = Env::new(port);
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let fixture = repo.join("fixtures/insight-demo").canonicalize().unwrap();
    let get = |url: &str, auth: &str| {
        let url = format!("http://127.0.0.1:{port}{url}");
        (
            "work.http",
            json!({"url": url, "auth": auth, "tokenEnv": TOKEN_ENV}),
        )
    };
    let questions = [
        ("insight.read", json!({"project": fixture})),
        get("/api/v4/issues", "private-token"),
        get("/repos/acme/web/issues", "bearer"),
    ];
    let mut answers: Vec<(String, Vec<Value>)> = Vec::new();

    // The command line, as each in-process host id.
    for host in ["web", "codex", "hermes", "omp"] {
        let said = questions.iter().map(|(method, params)| {
            let out = env
                .cmd(&env.bin)
                .args(["call", method, &params.to_string(), "--host", host])
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            parse(&out.stdout)
        });
        answers.push((format!("call --host {host}"), said.collect()));
    }

    // The private connection of the VS Code family.
    let mut command = env.cmd(&env.bin);
    command.args(["serve", "--stdio"]);
    let mut stdio = Lines::start(command);
    result(stdio.call("hello", &json!({"host": "vscode"})));
    let said = questions.iter().map(|(m, p)| result(stdio.call(m, p)));
    answers.push(("serve --stdio".into(), said.collect()));

    // The shared socket, through the bridge the Hermes plugin ships.
    let mut command = env.cmd(&env.bin);
    command.arg("serve").stdout(Stdio::null());
    let _serve = Stopped(command.spawn().unwrap());
    let socket = env.dir.path().join("run/seamdeck/serve.sock");
    let deadline = Instant::now() + Duration::from_secs(10);
    while !socket.exists() {
        assert!(Instant::now() < deadline, "serve did not start");
        thread::sleep(Duration::from_millis(20));
    }
    let said = questions.iter().map(|(method, params)| {
        let request = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
        let script = "import json, sys, plugin_api; print(json.dumps(plugin_api.dispatch(json.loads(sys.argv[1]))))";
        let out = env
            .cmd("python3")
            .env("PYTHONPATH", repo.join("hosts/hermes"))
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .args(["-c", script, &request.to_string()])
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        result(parse(&out.stdout))
    });
    answers.push(("hermes plugin".into(), said.collect()));

    // The browser page.
    let ui = env.dir.path().join("ui");
    fs::create_dir_all(&ui).unwrap();
    fs::write(ui.join("index.html"), "<!doctype html>").unwrap();
    fs::write(ui.join("seamdeck.js"), "").unwrap();
    let mut command = env.cmd(&env.bin);
    command.args(["web", "--ui"]).arg(&ui);
    let mut web = Lines::start(command);
    let mut line = String::new();
    web.stdout.read_line(&mut line).unwrap();
    let url = line.trim().rsplit(' ').next().unwrap();
    let (web_port, token) = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|rest| rest.split_once("/#token="))
        .unwrap_or_else(|| panic!("{line}"));
    let said = questions.iter().map(|(method, params)| {
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).to_string();
        let mut stream = TcpStream::connect(format!("127.0.0.1:{web_port}")).unwrap();
        write!(
            stream,
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{web_port}\r\nContent-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).unwrap();
        result(parse(reply.split_once("\r\n\r\n").unwrap().1.as_bytes()))
    });
    answers.push(("web".into(), said.collect()));

    // The MCP App of the desktop hosts.
    let mut command = env.cmd(&env.bin);
    command
        .args(["mcp", "--full", "--host", "antigravity", "--project"])
        .arg(&fixture)
        .arg("--app-html")
        .arg(env.bin.with_file_name("insight.html"));
    let mut mcp = Lines::start(command);
    mcp.call(
        "initialize",
        &json!({"protocolVersion": "2025-11-25", "clientInfo": {"name": "t", "version": "0"},
            "capabilities": {"extensions": {"io.modelcontextprotocol/ui":
                {"mimeTypes": ["text/html;profile=mcp-app"]}}}}),
    );
    let said = questions.iter().map(|(method, params)| {
        let call =
            json!({"name": "seamdeck_rpc", "arguments": {"method": method, "params": params}});
        let reply = result(mcp.call("tools/call", &call));
        reply["structuredContent"]["result"].clone()
    });
    answers.push(("mcp app".into(), said.collect()));

    // The numbers of the fixture (AC-X01): 3 topics, 20 checks, 2 diagrams, 1 broken file.
    let (_, first) = &answers[0];
    let topics = first[0]["topics"].as_array().unwrap();
    let count = |key: &str| -> usize {
        topics
            .iter()
            .map(|t| t.pointer(key).and_then(Value::as_array).map_or(0, Vec::len))
            .sum()
    };
    assert_eq!(
        (
            topics.len(),
            count("/insight/checks"),
            count("/diagrams"),
            first[0]["errors"].as_array().unwrap().len()
        ),
        (3, 20, 2, 1)
    );
    for (said, body) in [(&first[1], GITLAB_ISSUES), (&first[2], GITHUB_ISSUES)] {
        assert_eq!(said["output"], body);
    }
    for (name, said) in &answers[1..] {
        for ((method, _), (got, want)) in questions.iter().zip(said.iter().zip(first)) {
            assert_eq!(got, want, "{name}: {method} differs from the command line");
        }
    }
}
