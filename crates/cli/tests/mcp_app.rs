//! `seamdeck mcp --app-html`: the isolated, read-only MCP App server, run as a packaged pair
//! (binary + HTML copied next to each other) from a working directory unrelated to the project.
#![cfg(unix)]

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::OnceLock;

use serde_json::{Value, json};

const UI_MIME: &str = "text/html;profile=mcp-app";
const URI: &str = "ui://seamdeck/insight.html";
const HTML: &str = "<!doctype html><title>Seamdeck</title><p>trusted \u{2713}</p>\n";

const BASE: &str = r#"{"version":1,"name":"packaged","roots":{"source":[],"tests":[],"docs":[]},"ignore":[],"totals":{"files":3,"source":2,"tests":1,"docs":0,"lines":9,"languages":[]},"modules":[],"docs":[],"topics":[{"dir":"AB","topic":"AB","goal":"ship it"}]}"#;
const TOPIC: &str = r#"{"version":1,"topic":"AB","refs":[],"brief":{"goal":"packaged goal"},"checks":[],"open_items":[],"decisions":[]}"#;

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

fn packaged(with_base: bool) -> Packaged {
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
    if with_base {
        fs::create_dir_all(project.join("docs/insights/AB")).unwrap();
        fs::write(project.join("docs/insights/base.json"), BASE).unwrap();
        fs::write(project.join("docs/insights/AB/insight.json"), TOPIC).unwrap();
    }
    let bin = copied_bin().to_owned();
    let html = pkg.join("insight.html");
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
    fn start(p: &Packaged) -> Self {
        Self::start_with(p, &[])
    }

    fn start_with(p: &Packaged, extra: &[&str]) -> Self {
        let mut child = (0..20)
            .find_map(|attempt| {
                let spawned = Command::new(&p.bin)
                    .args(["mcp", "--project"])
                    .arg(&p.project)
                    .arg("--app-html")
                    .arg(&p.html)
                    .args(extra.iter().filter(|&&flag| flag != "test-legacy-rpc"))
                    .env(
                        "SEAMDECK_LEGACY_INSIGHT",
                        if !extra.contains(&"--full")
                            || extra.contains(&"test-legacy-rpc")
                            || extra.contains(&"--legacy-insight")
                        {
                            "1"
                        } else {
                            "0"
                        },
                    )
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

fn ui_client(p: &Packaged) -> Client {
    let mut c = Client::start(p);
    c.initialize(json!({"io.modelcontextprotocol/ui":{"mimeTypes":[UI_MIME]}}));
    c
}

/// Every file under `dir` with its bytes, to prove the server wrote nothing.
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

#[test]
fn ui_client_reads_the_exact_packaged_asset_and_both_tools_from_an_unrelated_cwd() {
    let p = packaged(true);
    let mut c = ui_client(&p);

    let read = c.call("resources/read", json!({"uri":URI}));
    let content = &read["result"]["contents"][0];
    assert_eq!(content["uri"], URI);
    assert_eq!(content["mimeType"], UI_MIME);
    assert_eq!(
        content["text"].as_str().unwrap().as_bytes(),
        fs::read(&p.html).unwrap()
    );

    let map = c.tool("seamdeck_map", json!({}));
    assert_eq!(map["result"]["isError"], false);
    assert!(
        map["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Project: packaged")
    );
    // A host may omit `arguments` for a tool without parameters.
    let bare = c.call("tools/call", json!({"name":"seamdeck_map"}));
    assert_eq!(bare["result"], map["result"]);
    let ctx = c.tool("seamdeck_context", json!({}));
    assert!(
        ctx["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("packaged goal")
    );

    let launch = c.tool("seamdeck_open_insight", json!({}));
    assert_eq!(launch["result"]["_meta"]["ui"]["resourceUri"], URI);
}

#[test]
fn plain_client_gets_the_same_data_as_text_and_no_ui_surface() {
    let p = packaged(true);
    let mut c = Client::start(&p);
    let init = c.initialize(json!({}));
    assert!(init["result"]["capabilities"]["resources"].is_null());
    assert!(c.call("resources/list", json!({}))["error"].is_object());
    assert!(c.call("resources/read", json!({"uri":URI}))["error"].is_object());
    let tools = c.call("tools/list", json!({}));
    assert!(
        tools["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["_meta"].is_null())
    );
    let map = c.tool("seamdeck_map", json!({}));
    assert!(
        map["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Project: packaged")
    );
}

#[test]
fn writes_overrides_and_every_other_method_are_refused_and_nothing_changes() {
    let p = packaged(true);
    let before = snapshot(&p.project);
    let mut c = ui_client(&p);

    for (name, args) in [
        (
            "seamdeck_record_decision",
            json!({"topic":"AB","decision":"x","why":"y"}),
        ),
        ("seamdeck_record_check", json!({})),
        ("seamdeck_gate", json!({})),
        ("seamdeck_map", json!({"cwd":"/"})),
        ("seamdeck_map", json!({"path":"/etc"})),
        ("seamdeck_context", json!({"topic":"AB"})),
        ("seamdeck_map", Value::Null),
    ] {
        let reply = c.tool(name, args.clone());
        assert!(
            reply["error"].is_object(),
            "{name} {args} was not refused: {reply}"
        );
        assert!(reply["result"].is_null());
    }
    for method in [
        "prompts/list",
        "prompts/get",
        "resources/subscribe",
        "logging/setLevel",
        "completion/complete",
    ] {
        assert_eq!(
            c.call(method, json!({}))["error"]["code"],
            -32601,
            "{method}"
        );
    }
    assert!(
        c.call("resources/read", json!({"uri":"ui://seamdeck/other.html"}))["error"].is_object()
    );
    assert!(c.call("resources/read", json!({"uri":"file:///etc/passwd"}))["error"].is_object());

    // Still serving after all of that, and the repository is byte-identical.
    assert_eq!(c.call("ping", json!({}))["result"], json!({}));
    assert_eq!(before, snapshot(&p.project));
}

#[test]
fn a_repository_without_a_map_gets_an_init_hint_and_sees_it_once_created() {
    let p = packaged(false);
    let mut c = ui_client(&p);
    let map = c.tool("seamdeck_map", json!({}));
    assert_eq!(map["result"]["isError"], false);
    assert!(
        map["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("seamdeck init")
    );

    fs::create_dir_all(p.project.join("docs/insights/AB")).unwrap();
    fs::write(p.project.join("docs/insights/base.json"), BASE).unwrap();
    let map = c.tool("seamdeck_map", json!({}));
    assert!(
        map["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Project: packaged")
    );
}

#[test]
fn a_symlink_planted_in_the_repository_never_leaks_what_it_points_to() {
    let p = packaged(true);
    let outside = p.elsewhere.join("secret");
    fs::create_dir_all(&outside).unwrap();
    fs::write(
        outside.join("insight.json"),
        TOPIC.replace("packaged goal", "LEAKED-SENTINEL"),
    )
    .unwrap();
    let topic = p.project.join("docs/insights/AB");
    fs::remove_dir_all(&topic).unwrap();
    symlink(&outside, &topic).unwrap();

    let mut c = ui_client(&p);
    let ctx = c.tool("seamdeck_context", json!({}));
    assert!(
        ctx["error"].is_object() || ctx["result"]["isError"] == true,
        "{ctx}"
    );
    assert!(!ctx.to_string().contains("LEAKED-SENTINEL"));
}

fn refused(args: &[&std::ffi::OsStr], cwd: &Path) -> (Option<i32>, String, String) {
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

#[test]
fn startup_refuses_unsafe_or_missing_inputs_with_exit_2_and_no_protocol_output() {
    let p = packaged(true);
    let big = p.html.with_file_name("big.html");
    fs::write(&big, vec![b'x'; 512 * 1024 + 1]).unwrap();
    let link = p.html.with_file_name("project-link");
    symlink(&p.project, &link).unwrap();
    let missing = p.html.with_file_name("nope.html");
    let dir_as_html = p.html.parent().unwrap().to_owned();
    let project = p.project.as_os_str();
    let html = p.html.as_os_str();

    let cases: Vec<(&str, Vec<&std::ffi::OsStr>)> = vec![
        (
            "relative project",
            vec![
                "--project".as_ref(),
                "rel".as_ref(),
                "--app-html".as_ref(),
                html,
            ],
        ),
        (
            "relative html",
            vec![
                "--project".as_ref(),
                project,
                "--app-html".as_ref(),
                "rel.html".as_ref(),
            ],
        ),
        (
            "missing html",
            vec![
                "--project".as_ref(),
                project,
                "--app-html".as_ref(),
                missing.as_os_str(),
            ],
        ),
        (
            "oversized html",
            vec![
                "--project".as_ref(),
                project,
                "--app-html".as_ref(),
                big.as_os_str(),
            ],
        ),
        (
            "html is a directory",
            vec![
                "--project".as_ref(),
                project,
                "--app-html".as_ref(),
                dir_as_html.as_os_str(),
            ],
        ),
        (
            "symlinked project",
            vec![
                "--project".as_ref(),
                link.as_os_str(),
                "--app-html".as_ref(),
                html,
            ],
        ),
        (
            "missing project",
            vec![
                "--project".as_ref(),
                "/nonexistent/seamdeck-project".as_ref(),
                "--app-html".as_ref(),
                html,
            ],
        ),
    ];
    for (label, args) in cases {
        let (code, stdout, stderr) = refused(&args, &p.elsewhere);
        assert_eq!(code, Some(2), "{label}: {stderr}");
        assert!(stdout.is_empty(), "{label} wrote to stdout: {stdout}");
        assert!(!stderr.is_empty(), "{label} gave no reason");
    }
}

const APP_URI: &str = "ui://seamdeck/app.html";
const FULL: [&str; 3] = ["--full", "--host", "antigravity"];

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
    let p = packaged(true);
    let mut c = full_client(&p);

    let tools = c.call("tools/list", json!({}));
    let tools = tools["result"]["tools"].as_array().unwrap();
    let names: Vec<_> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["seamdeck_open", "seamdeck_rpc"]);
    let removed = c.tool("seamdeck_context", json!({}));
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
    assert!(c.call("resources/read", json!({"uri":URI}))["error"].is_object());
    let launch = c.tool("seamdeck_open", json!({}));
    assert_eq!(launch["result"]["_meta"]["ui"]["resourceUri"], APP_URI);
}

#[test]
fn full_bridge_runs_core_as_its_host_and_keeps_writes_off_until_turned_on() {
    let p = packaged(true);
    let mut c = Client::start_with(&p, &["--full", "--host", "antigravity", "test-legacy-rpc"]);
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

    let (err, read) = rpc(&mut c, "insight.read", json!({"project":p.project}));
    assert!(!err, "{read}");
    assert!(read["result"].is_object());

    // Deleting an insight file is a write: refused for this host until the user allows it.
    let target = "docs/insights/AB/insight.json";
    let (err, denied) = rpc(
        &mut c,
        "insight.delete",
        json!({"project":p.project,"path":target}),
    );
    assert!(err);
    assert_eq!(denied["error"]["code"], -32001, "{denied}");
    assert!(p.project.join(target).exists());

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
    let p = packaged(true);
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
fn full_view_offers_an_open_prompt_and_the_plain_one_does_not() {
    let p = packaged(true);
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
    let p = packaged(true);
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
    let p = packaged(true);
    let project = p.project.as_os_str();
    let html = p.html.as_os_str();
    let big = p.html.with_file_name("big.html");
    fs::write(&big, vec![b'x'; 8 * 1024 * 1024 + 1]).unwrap();
    let ok_big = p.html.with_file_name("ok-big.html");
    fs::write(&ok_big, vec![b'x'; 6 * 1024 * 1024]).unwrap();

    let cases: Vec<(&str, Vec<&std::ffi::OsStr>)> = vec![
        (
            "legacy panel without an opt-in",
            vec!["--project".as_ref(), project, "--app-html".as_ref(), html],
        ),
        (
            "--full without --app-html",
            vec!["--project".as_ref(), project, "--full".as_ref()],
        ),
        (
            "--host without --full",
            vec![
                "--project".as_ref(),
                project,
                "--app-html".as_ref(),
                html,
                "--host".as_ref(),
                "x".as_ref(),
            ],
        ),
        (
            "bad host id",
            vec![
                "--project".as_ref(),
                project,
                "--app-html".as_ref(),
                html,
                "--full".as_ref(),
                "--host".as_ref(),
                "Bad_Host".as_ref(),
            ],
        ),
        (
            "html over 8 MiB",
            vec![
                "--project".as_ref(),
                project,
                "--app-html".as_ref(),
                big.as_os_str(),
                "--full".as_ref(),
            ],
        ),
    ];
    for (label, args) in cases {
        let (code, stdout, stderr) = refused(&args, &p.elsewhere);
        assert_eq!(code, Some(2), "{label}: {stderr}");
        assert!(stdout.is_empty(), "{label} wrote to stdout: {stdout}");
        assert!(!stderr.is_empty(), "{label} gave no reason");
    }
    // The legacy mode keeps its 512 KiB cap; full mode takes the bigger app.
    let (code, _, _) = refused(
        &[
            "--project".as_ref(),
            project,
            "--app-html".as_ref(),
            ok_big.as_os_str(),
        ],
        &p.elsewhere,
    );
    assert_eq!(code, Some(2));
    let mut big_app = packaged(true);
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

    let p = packaged(true);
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
    let p = packaged(true);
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
    let p = packaged(true);
    let status = Command::new("git")
        .args(["init", "-q"])
        .current_dir(&p.project)
        .status()
        .unwrap();
    assert!(status.success());
    let mermaid_path = p.html.parent().unwrap().join("mermaid.js");
    fs::write(&mermaid_path, "/* stub mermaid */\n").unwrap();

    let mut c = Client::start_with(
        &p,
        &[
            "--full",
            "--host",
            "antigravity",
            "--with-tools",
            "--legacy-insight",
        ],
    );
    c.initialize(json!({
        "io.modelcontextprotocol/ui":{"mimeTypes":[UI_MIME]},
        "com.google.antigravity/ui":{"entrypoints":["aux_pane","global"]},
    }));

    // Unified tool list has no duplicate seamdeck_map/seamdeck_context and hides the floating composer.
    let tools = c.call("tools/list", json!({}));
    let tools = tools["result"]["tools"].as_array().unwrap();
    let names: Vec<_> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names.first(), Some(&"seamdeck_open"));
    assert_eq!(names.last(), Some(&"seamdeck_rpc"));
    assert_eq!(names.iter().filter(|n| **n == "seamdeck_map").count(), 1);
    assert_eq!(
        names.iter().filter(|n| **n == "seamdeck_context").count(),
        1
    );
    assert!(names.contains(&"seamdeck_record_decision"));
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
    assert_eq!(info_text["result"]["hasMermaid"], true);
    let rev_before = info_text["result"]["revision"].as_u64().unwrap();

    // Lazy mermaid bundle endpoint serves sibling mermaid.js.
    let (is_err, mermaid) = rpc(&mut c, "app.mermaid", json!({}));
    assert!(!is_err, "{mermaid}");
    assert_eq!(mermaid["result"]["code"], "/* stub mermaid */\n");

    // Lightweight insight.stamp and persisted UI state work.
    let (is_err, stamp1) = rpc(
        &mut c,
        "insight.stamp",
        json!({"project": p.project.to_str().unwrap()}),
    );
    assert!(!is_err, "{stamp1}");
    assert!(stamp1["result"]["stamp"].is_string());

    let (is_err, saved) = rpc(
        &mut c,
        "ui.state.set",
        json!({"state": {"seamdeck.route": "/insight"}}),
    );
    assert!(!is_err && saved["result"]["saved"] == true, "{saved}");
    let (is_err, loaded) = rpc(&mut c, "ui.state.get", json!({}));
    assert!(!is_err, "{loaded}");
    assert_eq!(loaded["result"]["state"]["seamdeck.route"], "/insight");

    // Agent write tool invalidates insight cache and bumps revision immediately.
    let rec = c.tool(
        "seamdeck_record_decision",
        json!({
            "cwd": p.project.to_str().unwrap(),
            "topic": "AB",
            "decision": "Use unified MCP server for Antigravity.",
            "why": "Eliminate duplicate tools and share live invalidation.",
            "affects": []
        }),
    );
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
    let init = std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(&other)
        .status()
        .unwrap();
    assert!(init.success());
    // Both repositories hold the topic, so a write can silently land in the wrong one.
    let topic = r#"{"version":1,"topic":"CD","refs":[],"brief":{"goal":"g"},"checks":[],"open_items":[],"decisions":[]}"#;
    for repo in [&p.project, &other] {
        fs::create_dir_all(repo.join("docs/insights/CD")).unwrap();
        fs::write(repo.join("docs/insights/CD/insight.json"), topic).unwrap();
    }
    for (cwd, decision) in [(other.to_str().unwrap(), "first"), ("", "second")] {
        let rec = c.tool(
            "seamdeck_record_decision",
            json!({"cwd": cwd, "topic": "CD", "decision": decision, "why": "w", "affects": []}),
        );
        assert_eq!(rec["result"]["isError"], false, "{rec}");
    }
    let start = fs::read_to_string(p.project.join("docs/insights/CD/insight.json")).unwrap();
    assert_eq!(start, topic, "nothing may land in the start repository");
    let written = fs::read_to_string(other.join("docs/insights/CD/insight.json")).unwrap();
    assert!(written.contains("second"), "{written}");
}
