//! `seamdeck mcp --app-html --full`: the Seamdeck app as an MCP App, run as a packaged pair
//! (binary + HTML copied next to each other) from a working directory unrelated to the project.
#![cfg(unix)]

use std::ffi::OsString;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::OnceLock;

use serde_json::{Value, json};

const UI_MIME: &str = "text/html;profile=mcp-app";
const APP_URI: &str = "ui://seamdeck/app.html";
const FULL: [&str; 3] = ["--full", "--host", "antigravity"];
const HTML: &str = "<!doctype html><title>Seamdeck</title><p>trusted \u{2713}</p>\n";

struct Packaged {
    _dir: tempfile::TempDir,
    project: PathBuf,
    bin: PathBuf,
    html: PathBuf,
    elsewhere: PathBuf,
    /// HOME, config and state for the server, so no test touches the real work.json.
    home: PathBuf,
}

/// One copy of the binary for the whole test run, made before any test starts a server: copying
/// an executable while another thread forks makes `exec` of the fresh copy fail with ETXTBSY.
/// It lives outside the repository's build output, like an installed package would.
fn copied_bin() -> &'static Path {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join("mcp-app-copy");
        fs::create_dir_all(&dir).unwrap();
        let staged = dir.join(format!("seamdeck.{}", std::process::id()));
        fs::copy(env!("CARGO_BIN_EXE_seamdeck"), &staged).unwrap();
        let bin = dir.join("seamdeck");
        fs::rename(&staged, &bin).unwrap();
        bin
    })
}

fn packaged() -> Packaged {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let (project, pkg, elsewhere) = (
        root.join("project"),
        root.join("pkg"),
        root.join("elsewhere"),
    );
    let home = root.join("home");
    for d in [&project, &pkg, &elsewhere, &home] {
        fs::create_dir_all(d).unwrap();
    }
    fs::write(project.join("quote.ts"), "export function quote() {}\n").unwrap();
    let bin = copied_bin().to_owned();
    let html = pkg.join("app.html");
    fs::write(&html, HTML).unwrap();
    Packaged {
        _dir: dir,
        project,
        bin,
        html,
        elsewhere,
        home,
    }
}

struct Client {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next: u64,
}

impl Client {
    fn start_with(p: &Packaged, extra: &[&str]) -> Self {
        let mut child = (0..20)
            .find_map(|attempt| {
                let spawned = Command::new(&p.bin)
                    .args(["mcp", "--project"])
                    .arg(&p.project)
                    .arg("--app-html")
                    .arg(&p.html)
                    .args(extra)
                    .env("HOME", &p.home)
                    .env("XDG_CONFIG_HOME", p.home.join("config"))
                    .env("XDG_STATE_HOME", p.home.join("state"))
                    .current_dir(&p.elsewhere)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::inherit())
                    .spawn();
                match spawned {
                    // 26 = ETXTBSY: another thread's fork still holds the copy's write handle.
                    Err(e) if e.raw_os_error() == Some(26) && attempt < 19 => {
                        std::thread::sleep(std::time::Duration::from_millis(25));
                        None
                    }
                    other => Some(other.unwrap()),
                }
            })
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            stdin,
            stdout,
            next: 0,
        }
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let line = json!({"jsonrpc":"2.0","id":self.next,"method":method,"params":params});
        writeln!(self.stdin, "{line}").unwrap();
        let mut reply = String::new();
        assert!(
            self.stdout.read_line(&mut reply).unwrap() > 0,
            "server closed stdout"
        );
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["id"], self.next);
        reply
    }

    fn initialize(&mut self, extensions: Value) -> Value {
        self.call(
            "initialize",
            json!({"protocolVersion":"2025-11-25","capabilities":{"extensions":extensions},"clientInfo":{"name":"test","version":"0"}}),
        )
    }

    fn tool(&mut self, name: &str, arguments: Value) -> Value {
        self.call("tools/call", json!({"name":name,"arguments":arguments}))
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Every file under `dir` with its bytes, to prove a repository did not change.
fn snapshot(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_owned()];
    while let Some(d) = stack.pop() {
        for entry in fs::read_dir(&d).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else {
                out.push((path.clone(), fs::read(&path).unwrap()));
            }
        }
    }
    out.sort();
    out
}

fn refused(args: &[OsString], cwd: &Path) -> (Option<i32>, String, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_seamdeck"))
        .arg("mcp")
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    (
        out.status.code(),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

fn full_client(p: &Packaged) -> Client {
    let mut c = Client::start_with(p, &FULL);
    c.initialize(json!({
        "io.modelcontextprotocol/ui":{"mimeTypes":[UI_MIME]},
        "com.google.antigravity/ui":{"entrypoints":["aux_pane","global","file"]},
    }));
    c
}

/// The text block of a `seamdeck_rpc` reply, parsed: `{result}` or `{error}`.
fn rpc(c: &mut Client, method: &str, params: Value) -> (bool, Value) {
    let reply = c.tool("seamdeck_rpc", json!({"method":method,"params":params}));
    assert!(reply["error"].is_null(), "protocol error: {reply}");
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    (
        reply["result"]["isError"].as_bool().unwrap(),
        serde_json::from_str(text).unwrap(),
    )
}

#[test]
fn full_view_gets_its_own_resource_a_launcher_and_an_app_only_bridge() {
    let p = packaged();
    let mut c = full_client(&p);

    let tools = c.call("tools/list", json!({}));
    let tools = tools["result"]["tools"].as_array().unwrap();
    let names: Vec<_> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["seamdeck_open", "seamdeck_rpc"]);
    let removed = c.tool("seamdeck_map", json!({}));
    assert_eq!(removed["error"]["code"], -32602);
    assert_eq!(tools[0]["_meta"]["ui"]["resourceUri"], APP_URI);
    let entrypoints = tools[0]["_meta"]["com.google.antigravity/ui"]["entrypoints"].to_string();
    assert!(entrypoints.contains("global") && entrypoints.contains("aux_pane"));
    assert!(!entrypoints.contains("file"));
    assert_eq!(tools[1]["_meta"]["ui"]["visibility"], json!(["app"]));
    assert!(tools[1]["_meta"]["ui"]["resourceUri"].is_null());

    let read = c.call("resources/read", json!({"uri":APP_URI}));
    assert_eq!(read["result"]["contents"][0]["text"], HTML);
    // The page copies for the user, so the frame asks the host for clipboard-write.
    assert_eq!(
        read["result"]["contents"][0]["_meta"]["ui"]["permissions"],
        json!({"clipboardWrite":{}})
    );
    assert!(read["result"]["contents"][0]["_meta"]["ui"]["preferredDisplayMode"].is_null());
    for other in ["ui://seamdeck/insight.html", "file:///etc/passwd"] {
        assert!(c.call("resources/read", json!({"uri":other}))["error"].is_object());
    }
    let launch = c.tool("seamdeck_open", json!({}));
    assert_eq!(launch["result"]["_meta"]["ui"]["resourceUri"], APP_URI);
}

#[test]
fn full_bridge_runs_core_as_its_host_and_keeps_writes_off_until_turned_on() {
    let p = packaged();
    let mut c = Client::start_with(&p, &FULL);
    c.initialize(json!({"io.modelcontextprotocol/ui":{"mimeTypes":[UI_MIME]}}));

    let (err, info) = rpc(&mut c, "app.info", json!({}));
    assert!(!err);
    assert_eq!(info["result"]["host"], "antigravity");
    assert_eq!(info["result"]["project"], p.project.to_str().unwrap());

    let (err, pong) = rpc(&mut c, "ping", json!({}));
    assert!(!err);
    assert_eq!(pong["result"]["host"], "antigravity");
    assert_eq!(pong["result"]["transport"], "mcp");
    assert_eq!(pong["result"]["capabilities"]["write"], false);

    // Recording is a write: refused for this host until the user allows it.
    let (err, denied) = rpc(
        &mut c,
        "compound.record",
        json!({"project":p.project,"draft":{}}),
    );
    assert!(err);
    assert_eq!(denied["error"]["code"], -32001, "{denied}");
    assert!(!p.project.join("docs").exists());

    // Turning it on is itself recorded, and the next ping sees it (same work.json).
    let (err, set) = rpc(
        &mut c,
        "work.host.set",
        json!({"host":"antigravity","write":true}),
    );
    assert!(!err, "{set}");
    let (_, pong) = rpc(&mut c, "ping", json!({}));
    assert_eq!(pong["result"]["capabilities"]["write"], true);
    let audit = fs::read_to_string(p.home.join("state/seamdeck/audit.log")).unwrap();
    assert!(audit.contains("\"by\":\"antigravity\"") && audit.contains("\"write\":true"));
    assert!(p.home.join("config/seamdeck/work.json").exists());
}

#[test]
fn full_bridge_refuses_bad_calls_and_is_absent_for_a_plain_client() {
    let p = packaged();
    let mut c = full_client(&p);
    for (label, arguments) in [
        ("no arguments", Value::Null),
        ("empty", json!({})),
        ("method not a string", json!({"method":7})),
        (
            "params not an object",
            json!({"method":"ping","params":[1]}),
        ),
        ("extra key", json!({"method":"ping","cwd":"/"})),
    ] {
        let reply = c.tool("seamdeck_rpc", arguments);
        assert!(reply["error"].is_object(), "{label}: {reply}");
        assert!(reply["result"].is_null(), "{label}");
    }
    let (err, unknown) = rpc(&mut c, "no.such.method", json!({}));
    assert!(err, "{unknown}");
    assert!(unknown["error"]["message"].is_string());
    let (err, legacy) = rpc(&mut c, "insight.read", json!({"project":p.project}));
    assert!(err);
    assert_eq!(legacy["error"]["code"], -32601);

    let mut plain = Client::start_with(&p, &FULL);
    plain.initialize(json!({}));
    let tools = plain.call("tools/list", json!({}));
    assert!(
        tools["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["name"] != "seamdeck_rpc")
    );
    let reply = plain.tool("seamdeck_rpc", json!({"method":"ping"}));
    assert!(reply["error"].is_object(), "{reply}");
}

#[test]
fn the_app_offers_an_open_prompt() {
    let p = packaged();
    let mut c = full_client(&p);
    let listed = c.call("prompts/list", json!({}));
    assert_eq!(
        listed["result"]["prompts"][0]["name"], "seamdeck",
        "{listed}"
    );
    let got = c.call(
        "prompts/get",
        json!({"name":"seamdeck","arguments":{"cwd":"/tmp/x"}}),
    );
    let text = got["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap();
    assert!(
        text.contains("seamdeck_open") && text.contains("/tmp/x"),
        "{text}"
    );
    assert_eq!(
        c.call("prompts/get", json!({"name":"other"}))["error"]["code"],
        -32601
    );
}

#[test]
fn full_bridge_answers_calls_sent_back_to_back_each_under_its_own_id() {
    let p = packaged();
    let mut c = full_client(&p);
    let first = c.next + 1;
    for _ in 0..6 {
        c.next += 1;
        let line = json!({"jsonrpc":"2.0","id":c.next,"method":"tools/call",
            "params":{"name":"seamdeck_rpc","arguments":{"method":"ping"}}});
        writeln!(c.stdin, "{line}").unwrap();
    }
    let mut seen = Vec::new();
    for _ in 0..6 {
        let mut reply = String::new();
        assert!(c.stdout.read_line(&mut reply).unwrap() > 0);
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        seen.push(reply["id"].as_u64().unwrap());
    }
    seen.sort_unstable();
    assert_eq!(seen, (first..first + 6).collect::<Vec<_>>());
}

#[test]
fn full_mode_startup_refuses_misuse_with_exit_2_and_no_protocol_output() {
    let p = packaged();
    let big = p.html.with_file_name("big.html");
    fs::write(&big, vec![b'x'; 8 * 1024 * 1024 + 1]).unwrap();
    let ok_big = p.html.with_file_name("ok-big.html");
    fs::write(&ok_big, vec![b'x'; 6 * 1024 * 1024]).unwrap();

    let link = p.html.with_file_name("project-link");
    symlink(&p.project, &link).unwrap();
    let missing = p.html.with_file_name("nope.html");
    let folder = p.html.parent().unwrap();
    let app = |project: &Path, html: &Path| -> Vec<OsString> {
        vec![
            "--project".into(),
            project.into(),
            "--app-html".into(),
            html.into(),
        ]
    };
    let with = |flags: &[&str]| {
        let mut args = app(&p.project, &p.html);
        args.extend(flags.iter().map(OsString::from));
        args
    };
    let full = |project: &Path, html: &Path| {
        let mut args = app(project, html);
        args.push("--full".into());
        args
    };
    let cases = [
        ("--app-html without --full", with(&[])),
        (
            "--full without --app-html",
            vec![
                "--project".into(),
                p.project.clone().into(),
                "--full".into(),
            ],
        ),
        ("--host without --full", with(&["--host", "x"])),
        ("bad host id", with(&["--full", "--host", "Bad_Host"])),
        ("html over 8 MiB", full(&p.project, &big)),
        ("relative project", full(Path::new("rel"), &p.html)),
        ("relative html", full(&p.project, Path::new("rel.html"))),
        ("missing html", full(&p.project, &missing)),
        ("html is a directory", full(&p.project, folder)),
        ("symlinked project", full(&link, &p.html)),
        (
            "missing project",
            full(Path::new("/nonexistent/seamdeck-project"), &p.html),
        ),
    ];
    for (label, args) in cases {
        let (code, stdout, stderr) = refused(&args, &p.elsewhere);
        assert_eq!(code, Some(2), "{label}: {stderr}");
        assert!(stdout.is_empty(), "{label} wrote to stdout: {stdout}");
        assert!(!stderr.is_empty(), "{label} gave no reason");
    }
    let mut big_app = packaged();
    big_app.html = ok_big.clone();
    let mut c = Client::start_with(&big_app, &FULL);
    let init = c.initialize(json!({"io.modelcontextprotocol/ui":{"mimeTypes":[UI_MIME]}}));
    assert!(init["result"]["capabilities"]["resources"].is_object());
}

/// The launcher a host package ships loads the user's secrets file only when it is theirs and
/// private, then starts the server with the arguments the package gives it.
fn launcher_loads_secrets_env_only_when_private_and_owned(script: &str, flags: &str) {
    use std::os::unix::fs::PermissionsExt;
    assert!(script.contains(flags));

    let p = packaged();
    let stub = p.home.join("stub.sh");
    fs::write(
        &stub,
        "#!/bin/sh\nprintf '%s|%s\\n' \"${SD_LAUNCH_KEY-unset}\" \"$*\"\n",
    )
    .unwrap();
    fs::set_permissions(&stub, fs::Permissions::from_mode(0o755)).unwrap();
    let secrets = p.home.join(".config/seamdeck/secrets.env");
    fs::create_dir_all(secrets.parent().unwrap()).unwrap();
    let run = || {
        // A script just written can be "Text file busy" while a parallel test forks; retry that.
        for attempt in 0..20 {
            let out = Command::new("sh")
                .args(["-c", script, "seamdeck"])
                .arg(&stub)
                .args(["/app.html"])
                .env_remove("SD_LAUNCH_KEY")
                .env("HOME", &p.home)
                .output()
                .unwrap();
            let stderr = String::from_utf8_lossy(&out.stderr);
            if !out.status.success() && stderr.contains("Text file busy") && attempt < 19 {
                std::thread::sleep(std::time::Duration::from_millis(25));
                continue;
            }
            assert!(out.status.success(), "{stderr}");
            return String::from_utf8(out.stdout).unwrap();
        }
        unreachable!()
    };
    let expect = format!("mcp --app-html /app.html {flags}\n");
    assert_eq!(run(), format!("unset|{expect}"), "no file: nothing loaded");
    fs::write(&secrets, "# tokens\nSD_LAUNCH_KEY=\"abc123\"\n").unwrap();
    fs::set_permissions(&secrets, fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(
        run(),
        format!("unset|{expect}"),
        "readable by others: refused"
    );
    fs::set_permissions(&secrets, fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(run(), format!("abc123|{expect}"), "private file: loaded");
}

fn package_json(path: &str) -> Value {
    let file = format!("{}/../../{path}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap()
}

#[test]
fn antigravity_launcher_loads_secrets_env_only_when_private_and_owned() {
    let cfg = package_json("hosts/antigravity/mcp_config.json");
    let script = cfg["mcpServers"]["seamdeck"]["args"][1].as_str().unwrap();
    launcher_loads_secrets_env_only_when_private_and_owned(
        script,
        "--full --host antigravity --with-tools",
    );
}

#[test]
fn claude_desktop_launcher_loads_secrets_env_only_when_private_and_owned() {
    let manifest = package_json("hosts/claude-desktop/manifest.json");
    let server = &manifest["server"]["mcp_config"];
    assert_eq!(server["command"], "sh");
    let script = server["args"][1].as_str().unwrap();
    launcher_loads_secrets_env_only_when_private_and_owned(
        script,
        "--full --host claude-desktop --assume-ui",
    );
}

/// Claude Desktop connects with empty capabilities yet renders MCP Apps: `--assume-ui` serves it
/// the full page, the launcher binding and the app-only bridge anyway.
#[test]
fn assume_ui_gives_a_client_with_empty_capabilities_the_full_page() {
    let p = packaged();
    let mut c = Client::start_with(&p, &["--full", "--host", "claude-desktop", "--assume-ui"]);
    let init = c.call(
        "initialize",
        json!({"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"claude-ai","version":"0.1.0"}}),
    );
    assert!(init["result"]["capabilities"]["resources"].is_object());
    let tools = c.call("tools/list", json!({}));
    let tools = tools["result"]["tools"].as_array().unwrap();
    assert_eq!(tools[0]["_meta"]["ui"]["resourceUri"], APP_URI);
    assert_eq!(tools.len(), 2);
    assert_eq!(tools[1]["name"], "seamdeck_rpc");
    let listed = c.call("resources/list", json!({}));
    assert_eq!(listed["result"]["resources"][0]["uri"], APP_URI);
    let read = c.call("resources/read", json!({"uri":APP_URI}));
    assert_eq!(read["result"]["contents"][0]["text"], HTML);
    // Claude is asked to open the page in its side panel; no other host gets the preference.
    assert_eq!(
        read["result"]["contents"][0]["_meta"]["ui"]["preferredDisplayMode"],
        "fullscreen"
    );
    let (is_error, info) = rpc(&mut c, "app.info", json!({}));
    assert!(!is_error);
    assert_eq!(info["result"]["host"], "claude-desktop");
}

#[test]
fn antigravity_unified_server_dedups_tools_caches_and_bumps_revision() {
    let p = packaged();
    let status = Command::new("git")
        .args(["init", "-q"])
        .current_dir(&p.project)
        .status()
        .unwrap();
    assert!(status.success());

    let mut c = Client::start_with(&p, &["--full", "--host", "antigravity", "--with-tools"]);
    c.initialize(json!({
        "io.modelcontextprotocol/ui":{"mimeTypes":[UI_MIME]},
        "com.google.antigravity/ui":{"entrypoints":["aux_pane","global"]},
    }));

    // The unified tool list names each tool once and hides the floating composer.
    let tools = c.call("tools/list", json!({}));
    let tools = tools["result"]["tools"].as_array().unwrap();
    let names: Vec<_> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names.first(), Some(&"seamdeck_open"));
    assert_eq!(names.last(), Some(&"seamdeck_rpc"));
    assert_eq!(names.iter().filter(|n| **n == "seamdeck_map").count(), 1);
    assert!(names.contains(&"seamdeck_record"));
    let entrypoints = tools[0]["_meta"]["com.google.antigravity/ui"]["entrypoints"]
        .as_array()
        .unwrap();
    let aux = entrypoints
        .iter()
        .find(|e| e["type"] == "aux_pane")
        .expect("aux_pane entrypoint");
    assert_eq!(aux["hideFloatingComposer"], true);

    // seamdeck_rpc includes structuredContent matching content[0].text.
    let info_reply = c.tool("seamdeck_rpc", json!({"method":"app.info","params":{}}));
    let info_text: Value =
        serde_json::from_str(info_reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(info_reply["result"]["structuredContent"], info_text);
    let rev_before = info_text["result"]["revision"].as_u64().unwrap();

    // Persisted UI state works.
    let (is_err, saved) = rpc(
        &mut c,
        "ui.state.set",
        json!({"state": {"seamdeck.route": "/insight"}}),
    );
    assert!(!is_err && saved["result"]["saved"] == true, "{saved}");
    let (is_err, loaded) = rpc(&mut c, "ui.state.get", json!({}));
    assert!(!is_err, "{loaded}");
    assert_eq!(loaded["result"]["state"]["seamdeck.route"], "/insight");

    // An agent's record needs the host's write switch, then bumps the revision the panel polls.
    let draft = |title: &str| {
        json!({"kind":"lesson","title":title,"why":"A reopened quote already reached a customer.",
            "applies":"Reopening an approved quote","not_applies":"A new empty draft",
            "evidence":"Fixture recreates the reopen path","reference":"#1","by":"Fixture",
            "anchors":[{"path":"quote.ts","symbol":"quote"}]})
    };
    let first = json!({"cwd": p.project, "draft": draft("Keep approved totals")});
    let refused = c.tool("seamdeck_record", first.clone());
    assert_eq!(refused["result"]["isError"], true, "{refused}");
    let (is_err, set) = rpc(
        &mut c,
        "work.host.set",
        json!({"host":"antigravity","write":true}),
    );
    assert!(!is_err, "{set}");
    let rec = c.tool("seamdeck_record", first);
    assert_eq!(rec["result"]["isError"], false, "{rec}");
    let (is_err, info_after) = rpc(&mut c, "app.info", json!({}));
    assert!(!is_err, "{info_after}");
    let rev_after = info_after["result"]["revision"].as_u64().unwrap();
    assert!(
        rev_after > rev_before,
        "revision {rev_before} -> {rev_after}"
    );

    // An empty `cwd` means "the repository in view", not the one the server started in.
    let other = p.project.parent().unwrap().join("other");
    fs::create_dir_all(&other).unwrap();
    fs::copy(p.project.join("quote.ts"), other.join("quote.ts")).unwrap();
    let init = Command::new("git")
        .args(["init", "-q"])
        .current_dir(&other)
        .status()
        .unwrap();
    assert!(init.success());
    let before = snapshot(&p.project.join("docs"));
    for (cwd, title) in [
        (other.to_str().unwrap(), "First lesson"),
        ("", "Second lesson"),
    ] {
        let rec = c.tool(
            "seamdeck_record",
            json!({"cwd": cwd, "draft": draft(title)}),
        );
        assert_eq!(rec["result"]["isError"], false, "{rec}");
    }
    assert_eq!(
        before,
        snapshot(&p.project.join("docs")),
        "nothing may land in the start repository"
    );
    let written = snapshot(&other.join("docs"));
    assert!(
        written
            .iter()
            .any(|(_, bytes)| String::from_utf8_lossy(bytes).contains("Second lesson"))
    );
}
