//! `seamdeck` binary: a thin shell over `seamdeck-core`. No business logic here (BR-X08).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use seamdeck_core::work::config;
use seamdeck_core::{accounts, codemap, compound, graph, ladder, migration, prompt, rpc, schema};

/// The std print macros panic when the reader has gone (`seamdeck map | head -1`). These drop
/// the text instead and let the run finish, so the exit code still answers.
macro_rules! println {
    ($($t:tt)*) => { emit(std::io::stdout(), format_args!("{}\n", format_args!($($t)*))) };
}
macro_rules! print {
    ($($t:tt)*) => { emit(std::io::stdout(), format_args!($($t)*)) };
}
macro_rules! eprintln {
    ($($t:tt)*) => { emit(std::io::stderr(), format_args!("{}\n", format_args!($($t)*))) };
}

fn emit(mut to: impl Write, text: std::fmt::Arguments) {
    if let Err(e) = to.write_fmt(text)
        && e.kind() != std::io::ErrorKind::BrokenPipe
    {
        panic!("failed printing: {e}");
    }
}

/// Exit codes: 0 ok, 1 a host command failed, 2 usage or environment error.
#[derive(Parser)]
#[command(name = "seamdeck", version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Write schema/ts/*.ts from the Rust types.
    #[command(hide = true)]
    Schema {
        /// Output directory.
        #[arg(long, default_value = "schema")]
        out: PathBuf,
    },
    /// Run one command of the host contract and print its JSON result (exit 1 on a command error).
    Call {
        /// e.g. ping, work.cli, work.http, work.config.get
        method: String,
        /// Parameters as a JSON object.
        #[arg(default_value = "{}")]
        params: String,
        /// The host the call speaks for; its capabilities come from work.json.
        #[arg(long, default_value = "cli")]
        host: String,
    },
    /// Run the per-user JSON-RPC server that out-of-process hosts share (one per user).
    Serve {
        /// Use private stdin/stdout instead of a shared socket (for editor extensions).
        #[arg(long, conflicts_with_all = ["dir", "codex", "codex_port", "codex_ui", "codex_features"])]
        stdio: bool,
        /// Directory for serve.sock and serve.lock (default: $XDG_RUNTIME_DIR/seamdeck).
        #[arg(long)]
        dir: Option<PathBuf>,
        // Ignored: services written before 0.6 pass these to inject the UI into Codex desktop.
        // ChatGPT desktop now opens Seamdeck through the plugin.
        #[arg(long, hide = true)]
        codex: bool,
        #[arg(long, hide = true)]
        codex_port: Option<u16>,
        #[arg(long, hide = true)]
        codex_ui: Option<PathBuf>,
        #[arg(long, hide = true, value_delimiter = ',')]
        codex_features: Vec<String>,
    },
    /// Open the UI in a browser tab: serves ui/dist and a token-protected JSON-RPC endpoint on
    /// 127.0.0.1 (host id `web`).
    Web {
        /// Port on 127.0.0.1 (0: any free port).
        #[arg(long, default_value_t = 0)]
        port: u16,
        /// Directory with the built UI (index.html, seamdeck.js, seamdeck.css).
        #[arg(long, default_value = "ui/dist")]
        ui: PathBuf,
        /// Project the page opens first (default: the current directory when it is a Git
        /// checkout). The page can switch to another.
        #[arg(long)]
        project: Option<PathBuf>,
    },
    /// MCP server on stdin/stdout for graph navigation and scoped Compound records.
    Mcp {
        /// Project directory (default: current directory).
        #[arg(long)]
        project: Option<PathBuf>,
        /// Serve the Seamdeck app as an MCP App (needs --full). The repository is --project when
        /// given, else the one the agent names in `cwd`.
        #[arg(long, requires = "full")]
        app_html: Option<PathBuf>,
        /// With --app-html: serve the whole Seamdeck app. The view runs core
        /// commands as --host, under that host's write switches in work.json (off until turned on).
        #[arg(long, requires = "app_html")]
        full: bool,
        /// Host id the full view runs as (lowercase letters, digits, '-').
        #[arg(long, requires = "full", default_value = "mcp")]
        host: String,
        /// With --app-html: serve the app page to a client that does not announce MCP Apps
        /// support (Claude Desktop sends empty capabilities and still renders the page).
        #[arg(long, requires = "app_html")]
        assume_ui: bool,
        /// With --full: also serve the agent tools on this same MCP server so the UI
        /// panel and agent share one process, active repository and cache invalidation.
        #[arg(long, requires = "full")]
        with_tools: bool,
    },
    /// Rank files to read using structural links and Git history (up to 2 KB).
    Why {
        /// One or more paths, keywords, or issue references.
        #[arg(required = true, num_args = 1..=8)]
        selectors: Vec<String>,
    },
    /// Find a minimum-cost known route between two indexed files (up to 2 KB).
    Path { from: String, to: String },
    /// Show structural modules and linked, current business decisions.
    Arch {
        module: Option<String>,
        #[arg(long)]
        json: bool,
    },
    /// Say how much of each merged commit is really in a branch. Reads only.
    Landed {
        /// The branch or tag that ships.
        target: String,
        /// The branch the commits were merged into.
        #[arg(long)]
        from: String,
        #[arg(required = true)]
        commits: Vec<String>,
        #[arg(long)]
        json: bool,
    },
    /// Inspect one Compound record and its current status.
    Show {
        id: String,
        #[arg(long)]
        json: bool,
    },
    /// Record a scoped decision or lesson from JSON (- reads stdin). New claims are candidates.
    Record { input: PathBuf },
    /// Prepare a reviewed revision locally. It stays a candidate until published on the default branch.
    Attest {
        id: String,
        #[arg(long)]
        reviewer: String,
        #[arg(long)]
        source: String,
    },
    /// List candidates, conflicts, and records needing revalidation. Writes nothing.
    Refresh {
        #[arg(long)]
        json: bool,
    },
    /// List old files and command references. Deletion requires the reviewed checkout ID.
    Migrate {
        #[arg(long, value_name = "REVIEW_ID")]
        apply: Option<String>,
    },
    /// Scan the current code map without storing it. Filter to one module with --module.
    Map {
        #[arg(long, default_value = "compact", value_parser = ["compact", "tree", "md", "json"])]
        format: String,
        /// A module path or name from the map, e.g. crates/core.
        #[arg(long)]
        module: Option<String>,
        /// Folder levels for --format tree.
        #[arg(long, default_value_t = 2)]
        depth: usize,
    },
    /// Print the ship prompt for an issue: what "Ship with agent" puts in the composer.
    Prompt {
        /// Tracker reference as in the topic's refs, e.g. app#12.
        #[arg(long = "ref")]
        reference: String,
        #[arg(long)]
        url: Option<String>,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        branch: Option<String>,
    },
    /// Show or change what a host may do (off until turned on here or in the settings page).
    Host {
        /// Host id: omp, codex, hermes, web, cli...
        id: String,
        /// Let Work change the tracker from this host (move, edit, comment, merge...).
        #[arg(long, value_name = "on|off", value_parser = on_off)]
        write: Option<bool>,
    },
    /// Where a commit stands: branches and release tags that contain it.
    Ladder {
        /// Commit, branch or tag to resolve.
        rev: String,
        /// Repo path (default: current).
        #[arg(long, default_value = ".")]
        repo: PathBuf,
    },
    /// List the shared test-account pool. No secrets are read or printed.
    Accounts {
        /// Filter by environment: uat, staging or prod.
        #[arg(long)]
        env: Option<String>,
        /// Filter by project (GitLab group/project).
        #[arg(long)]
        project: Option<String>,
        /// Pool file (default: ~/.config/seamdeck/accounts.json).
        #[arg(long)]
        pool: Option<PathBuf>,
    },
}

fn on_off(s: &str) -> Result<bool, String> {
    match s {
        "on" => Ok(true),
        "off" => Ok(false),
        _ => Err("expected on or off".into()),
    }
}

fn main() -> ExitCode {
    let args = Cli::parse();
    match args.command {
        Command::Schema { out } => write_schema(out),
        Command::Call {
            method,
            params,
            host,
        } => call(&method, &params, host),
        Command::Serve { stdio: true, .. } => {
            let config_path = match work_json() {
                Ok(path) => path,
                Err(code) => return code,
            };
            let settings = rpc::Settings {
                config_path,
                audit_path: config::default_audit_path(),
            };
            match rpc::serve_stream(std::io::stdin().lock(), std::io::stdout().lock(), &settings) {
                Ok(()) => ExitCode::SUCCESS,
                Err(e) => usage_error(&format!("serve: {e}")),
            }
        }
        Command::Serve {
            stdio: false,
            dir,
            codex,
            ..
        } => {
            if codex {
                eprintln!(
                    "seamdeck serve: --codex is ignored. ChatGPT desktop opens Seamdeck through the seamdeck plugin."
                );
            }
            serve(dir)
        }
        Command::Web { port, ui, project } => web(port, &ui, project),
        Command::Host { id, write } => host(&id, write),
        Command::Mcp {
            project,
            app_html,
            full,
            host,
            assume_ui,
            with_tools,
        } => mcp(
            project,
            app_html,
            full.then_some(host),
            assume_ui,
            with_tools,
        ),
        Command::Map {
            format,
            module,
            depth,
        } => run_map(&format, module.as_deref(), depth),
        Command::Why { selectors } => run_graph(&selectors, false),
        Command::Path { from, to } => run_graph(&[from, to], true),
        Command::Arch { module, json } => from_root(|root| {
            let arch =
                graph::Graph::load(root, graph::cache_dir().as_deref())?.architecture(root)?;
            if json {
                json_output(serde_json::to_value(&arch))
            } else {
                arch.summary(module.as_deref())
            }
        }),
        Command::Landed {
            target,
            from,
            commits,
            json,
        } => from_root(|root| {
            let report = seamdeck_core::release::check(root, &target, &from, &commits)?;
            if json {
                json_output(serde_json::to_value(&report))
            } else {
                Ok(seamdeck_core::release::summary(&report))
            }
        }),
        Command::Show { id, json } => from_root(|root| {
            let entry = compound::show(root, &id)?;
            if json {
                json_output(serde_json::to_value(&entry))
            } else {
                Ok(compound::detail(&entry))
            }
        }),
        Command::Record { input } => from_root(|root| {
            let bytes = read_compound_input(&input)?;
            let draft = serde_json::from_slice(&bytes).map_err(|err| err.to_string())?;
            let record = compound::record(root, draft, None)?;
            Ok(format!("{} candidate\n", record.id))
        }),
        Command::Attest {
            id,
            reviewer,
            source,
        } => from_root(|root| {
            let entry = compound::show(root, &id)?;
            let mut revision = entry.record.draft;
            revision.supersedes = Some(id);
            let record = compound::record(
                root,
                revision,
                Some(compound::Attestation { reviewer, source }),
            )?;
            Ok(format!(
                "{} candidate until published on the remote default branch\n",
                record.id
            ))
        }),
        Command::Refresh { json } => from_root(|root| {
            let entries = compound::refresh(root)?;
            if json {
                json_output(serde_json::to_value(&entries))
            } else {
                let heading = format!("{} record(s) to review\n", entries.len());
                Ok(compound::bounded(std::iter::once(heading).chain(
                    entries.iter().map(|entry| {
                        format!(
                            "{} [{:?}] {}\n",
                            entry.record.id, entry.status, entry.record.draft.title
                        )
                    }),
                )))
            }
        }),
        Command::Migrate { apply } => from_root(|root| {
            let inventory = match apply {
                Some(id) => migration::apply(root, &id)?,
                None => migration::preview(root)?,
            };
            json_output(serde_json::to_value(&inventory))
        }),
        Command::Prompt {
            reference,
            url,
            title,
            branch,
        } => run_prompt(&reference, url, title, branch),
        Command::Ladder { rev, repo } => match ladder::report(&repo, &rev) {
            Ok(v) => {
                println!("{}", serde_json::to_string_pretty(&v).unwrap());
                ExitCode::SUCCESS
            }
            Err(e) => usage_error(&format!("ladder: {}", e.message())),
        },
        Command::Accounts { env, project, pool } => {
            let path = pool.unwrap_or_else(|| {
                let mut p = std::env::var_os("HOME")
                    .map(PathBuf::from)
                    .unwrap_or_default();
                p.push(".config/seamdeck/accounts.json");
                p
            });
            match accounts::list(&path, env.as_deref(), project.as_deref()) {
                Ok(v) => {
                    println!("{}", serde_json::to_string_pretty(&v).unwrap());
                    ExitCode::SUCCESS
                }
                Err(e) => usage_error(&format!("accounts: {}", e.message())),
            }
        }
    }
}

fn here() -> Result<PathBuf, ExitCode> {
    std::env::current_dir()
        .map(|d| seamdeck_core::repo::project_root(&d))
        .map_err(|e| usage_error(&format!("current directory: {e}")))
}

fn from_root(op: impl FnOnce(&Path) -> Result<String, String>) -> ExitCode {
    let root = match here() {
        Ok(root) => root,
        Err(code) => return code,
    };
    match op(&root) {
        Ok(text) => {
            print!("{text}");
            ExitCode::SUCCESS
        }
        Err(message) => usage_error(&message),
    }
}

fn json_output(value: serde_json::Result<serde_json::Value>) -> Result<String, String> {
    value
        .and_then(|v| serde_json::to_string_pretty(&v))
        .map(|s| format!("{s}\n"))
        .map_err(|e| e.to_string())
}

fn read_compound_input(input: &Path) -> Result<Vec<u8>, String> {
    use std::io::Read;
    const MAX: u64 = 24 * 1024;
    let reader: Box<dyn Read> = if input == Path::new("-") {
        Box::new(std::io::stdin())
    } else {
        Box::new(std::fs::File::open(input).map_err(|e| e.to_string())?)
    };
    let mut bytes = Vec::new();
    reader
        .take(MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX {
        return Err("record input exceeds 24 KiB".into());
    }
    Ok(bytes)
}

fn run_graph(selectors: &[String], route: bool) -> ExitCode {
    let cwd = std::env::current_dir().unwrap_or_default();
    let root = match here() {
        Ok(p) => p,
        Err(c) => return c,
    };
    // Accept a path relative to the current folder or to the repository root.
    let selectors: Vec<String> = selectors
        .iter()
        .map(|value| {
            let path = cwd.join(value);
            match path.strip_prefix(&root) {
                Ok(rel) if path.is_file() => rel.to_string_lossy().replace('\\', "/"),
                _ => value.trim_start_matches("./").to_owned(),
            }
        })
        .collect();
    let result = if route {
        rpc::compound_call(
            &root,
            "compound.path",
            &serde_json::json!({"from":selectors[0],"to":selectors[1]}),
        )
    } else {
        rpc::compound_call(
            &root,
            "compound.why",
            &serde_json::json!({"selectors":selectors}),
        )
    }
    .and_then(|answer| {
        answer["text"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| "graph response has no text".into())
    });
    match result {
        Ok(answer) => {
            print!("{answer}");
            ExitCode::SUCCESS
        }
        Err(e) => usage_error(&e),
    }
}

fn run_map(format: &str, module: Option<&str>, depth: usize) -> ExitCode {
    let root = match here() {
        Ok(p) => p,
        Err(c) => return c,
    };
    let base = codemap::scan(&root);
    let text = match (module, format) {
        (Some(m), _) => match codemap::render_module(&root, &base, m) {
            Ok(t) => t,
            Err(e) => return usage_error(&e),
        },
        (None, "tree") => codemap::render_tree(&root, &base, None, depth),
        (None, "md") => codemap::render_markdown(&base),
        (None, "json") => codemap::to_json(&base),
        _ => codemap::render_compact(&base),
    };
    print!("{text}");
    ExitCode::SUCCESS
}

fn run_prompt(
    reference: &str,
    url: Option<String>,
    title: Option<String>,
    branch: Option<String>,
) -> ExitCode {
    from_root(|project| {
        prompt::compound_ship(
            project,
            reference,
            url.as_deref(),
            title.as_deref(),
            branch.as_deref(),
        )
    })
}

#[cfg(unix)]
fn mcp_app(
    project: Option<PathBuf>,
    html: &Path,
    full: Option<String>,
    assume_ui: bool,
    with_tools: bool,
) -> ExitCode {
    if project.as_ref().is_some_and(|p| !p.is_absolute()) {
        return usage_error("app mode requires an absolute --project path");
    }
    let project = project.as_deref();
    if !html.is_absolute() {
        return usage_error("--app-html must be an absolute path");
    }
    let Some(host) = full else {
        return usage_error("--app-html needs --full");
    };
    let config_path = match work_json() {
        Ok(p) => p,
        Err(code) => return code,
    };
    let settings = rpc::Settings {
        config_path,
        audit_path: config::default_audit_path(),
    };
    let mut server = match seamdeck_mcp::AppServer::open(project, html, &host, settings) {
        Ok(s) => s,
        Err(e) => return usage_error(&format!("mcp app: {e}")),
    };
    if assume_ui {
        server = server.assume_ui();
    }
    if with_tools {
        let start = project
            .map(Path::to_path_buf)
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| PathBuf::from("."));
        server = server.with_tools(start);
    }
    match server.run(std::io::stdin().lock(), std::io::stdout()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => usage_error(&format!("mcp app: {e}")),
    }
}

#[cfg(not(unix))]
fn mcp_app(_: Option<PathBuf>, _: &Path, _: Option<String>, _: bool, _: bool) -> ExitCode {
    usage_error(
        "--app-html needs Linux or macOS: the app reads the repository through directory handles",
    )
}

fn mcp(
    project: Option<PathBuf>,
    app_html: Option<PathBuf>,
    full: Option<String>,
    assume_ui: bool,
    with_tools: bool,
) -> ExitCode {
    if let Some(html) = app_html {
        return mcp_app(project, &html, full, assume_ui, with_tools);
    }
    let start = match project.map_or_else(std::env::current_dir, |p| p.canonicalize()) {
        Ok(p) => p,
        Err(e) => return usage_error(&format!("project: {e}")),
    };
    let mut server = seamdeck_mcp::Server::new(start);
    match server.run(std::io::stdin().lock(), std::io::stdout().lock()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => usage_error(&format!("mcp: {e}")),
    }
}

fn write_schema(out: PathBuf) -> ExitCode {
    match schema::write_all(&out) {
        Ok(files) => {
            for f in files {
                println!("wrote {}", f.display());
            }
            ExitCode::SUCCESS
        }
        Err(e) => usage_error(&format!("cannot write {}: {e}", out.display())),
    }
}

fn work_json() -> Result<PathBuf, ExitCode> {
    config::default_path().ok_or_else(|| usage_error("cannot find the config directory (set HOME)"))
}

fn call(method: &str, params: &str, host: String) -> ExitCode {
    let params: serde_json::Value = match serde_json::from_str(params) {
        Ok(v @ serde_json::Value::Object(_)) => v,
        _ => return usage_error("params must be a JSON object"),
    };
    let config_path = match work_json() {
        Ok(p) => p,
        Err(code) => return code,
    };
    let ctx = rpc::Context {
        host,
        config_path,
        audit_path: config::default_audit_path(),
        transport: "call",
    };
    match rpc::dispatch(&ctx, method, &params) {
        Ok(v) => {
            println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!(
                "{}",
                serde_json::to_string_pretty(&e.to_json()).unwrap_or_default()
            );
            ExitCode::from(1)
        }
    }
}

fn web(port: u16, ui: &std::path::Path, project: Option<PathBuf>) -> ExitCode {
    let config_path = match work_json() {
        Ok(p) => p,
        Err(code) => return code,
    };
    let w = match seamdeck_core::web::bind(port, ui) {
        Ok(w) => w,
        Err(e) => return usage_error(&e),
    };
    // stdout may be a pipe that closes early; the server keeps running either way
    let mut out = std::io::stdout();
    let project = project
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .filter(|d| d.join(".git").exists())
        })
        .and_then(|p| std::fs::canonicalize(p).ok());
    let link = match &project {
        Some(p) => format!("{}&project={}", w.url(), percent(&p.to_string_lossy())),
        None => w.url(),
    };
    let _ = writeln!(out, "seamdeck web: open {link}");
    let _ = out.flush();
    eprintln!("(the link holds a one-run token; anyone with it can act as the `web` host)");
    let settings = rpc::Settings {
        config_path,
        audit_path: config::default_audit_path(),
    };
    match w.run(settings) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => usage_error(&e),
    }
}

#[cfg(unix)]
fn serve(dir: Option<PathBuf>) -> ExitCode {
    use seamdeck_core::rpc::Settings;
    use seamdeck_core::serve::{self, Start};
    let Some(dir) = dir.or_else(serve::default_dir) else {
        return usage_error("cannot find a runtime directory (set XDG_RUNTIME_DIR or HOME)");
    };
    let config_path = match work_json() {
        Ok(p) => p,
        Err(code) => return code,
    };
    match serve::bind(&dir) {
        Ok(Start::AlreadyRunning(sock)) => {
            println!("seamdeck serve is already running on {}", sock.display());
            ExitCode::SUCCESS
        }
        Ok(Start::Serving(server)) => {
            println!("seamdeck serve listening on {}", server.socket().display());
            let settings = Settings {
                config_path,
                audit_path: config::default_audit_path(),
            };
            match server.run(settings) {
                Ok(()) => ExitCode::SUCCESS,
                Err(e) => usage_error(&e),
            }
        }
        Err(e) => usage_error(&e),
    }
}

#[cfg(not(unix))]
fn serve(_dir: Option<PathBuf>) -> ExitCode {
    usage_error("shared sockets require Unix; use seamdeck serve --stdio for a private connection")
}

fn host(id: &str, write: Option<bool>) -> ExitCode {
    let path = match work_json() {
        Ok(p) => p,
        Err(code) => return code,
    };
    let audit = config::default_audit_path();
    match rpc::set_host(&path, audit.as_deref(), "cli", id, write) {
        Ok(h) => {
            println!("{id}: write {}", if h.write { "on" } else { "off" });
            ExitCode::SUCCESS
        }
        Err(e) => usage_error(&e),
    }
}

fn usage_error(msg: &str) -> ExitCode {
    eprintln!("seamdeck: {msg}");
    ExitCode::from(2)
}

/// Percent-encode a path for the URL fragment (unreserved characters and `/` stay).
fn percent(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-._~/".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}
