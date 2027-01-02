//! `seamdeck` binary: a thin shell over `seamdeck-core`. No business logic here (BR-X08).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use seamdeck_core::context::Selector;
use seamdeck_core::model::{Actor, ActorKind, ApprovalVia};
use seamdeck_core::work::config;
use seamdeck_core::{
    accounts, against, codemap, compound, export, flow, gate, graph, ladder, language, migration,
    prompt, report, rpc, scan, schema, verify,
};

/// The std print macros panic when the reader has gone (`seamdeck gate | head -1`). These drop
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

/// Exit codes: 0 ok (warnings allowed), 1 validation errors found, 2 usage or environment error.
/// Warnings go to stderr and never change the exit code.
#[derive(Parser)]
#[command(name = "seamdeck", version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Validate insight.json files (default: docs/insights/*/insight.json).
    #[command(hide = true)]
    Validate {
        /// An insight.json, a topic dir, a repo root, or an insights root.
        path: Option<PathBuf>,
        /// Also fail if a check id disappeared (or its topic file was deleted), compared with
        /// this git ref. An id whose text changed is a warning.
        #[arg(long, value_name = "GIT_REF")]
        against: Option<String>,
    },
    /// Write schema/insight.schema.json and schema/ts/*.ts from the Rust types.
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
        /// Project whose docs/insights/ the Insight page opens first (default: the current
        /// directory when it has one). The page can switch to another.
        #[arg(long)]
        project: Option<PathBuf>,
    },
    /// MCP server on stdin/stdout for graph navigation and scoped Compound records.
    Mcp {
        /// Project directory (default: current directory).
        #[arg(long)]
        project: Option<PathBuf>,
        /// Opt in to the isolated MCP App mode. Read-only Insight view unless --full is given. The
        /// repository is --project when given, else the one the agent names in `cwd`.
        #[arg(long)]
        app_html: Option<PathBuf>,
        /// With --app-html: serve the whole Seamdeck app (Work and Insight). The view runs core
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
        /// With --full: also serve all agent write/gate tools on this same MCP server so the UI
        /// panel and agent share one process, active repository and cache invalidation.
        #[arg(long, requires = "full")]
        with_tools: bool,
        #[arg(long, hide = true)]
        legacy_insight: bool,
    },
    /// May the agent say "done"? Compares the branch with its base and the topic. Exit 0 ok, 1
    /// violations, 2 usage or git error. Reads only.
    #[command(hide = true)]
    Gate {
        #[command(flatten)]
        topic: TopicArgs,
        /// Git ref to compare with (default: origin/HEAD, origin/main, origin/master,
        /// origin/develop, main, master; the first that exists).
        #[arg(long)]
        base: Option<String>,
        /// full: every changed file covered and every covering check passed; lite: only what is
        /// already broken (invalid files, removed ids, open blockers, failing checks).
        #[arg(long, default_value = "full", value_parser = ["lite", "full"])]
        mode: String,
        /// Extra glob to leave out of the diff (repeatable). Docs, markdown and lockfiles are
        /// already left out.
        #[arg(long, value_name = "GLOB")]
        ignore: Vec<String>,
        /// File with the MR/PR description, to check that it names the topic's ref (- = stdin).
        #[arg(long, value_name = "FILE")]
        description: Option<PathBuf>,
        /// Print the report as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Scan the repo's code and docs and write its source base for Insight: docs/insights/base.json
    /// (for tools) and docs/insights/MAP.md (for people). Running it again keeps the purposes and
    /// `ignore` you edited in base.json.
    #[command(hide = true)]
    Init {
        /// Repo folder (default: the git top level of the current directory).
        path: Option<PathBuf>,
        /// Print what it found and which files would change; write nothing.
        #[arg(long)]
        dry_run: bool,
        /// Exit 1 when modules, docs, topics or roots moved since base.json was written (for CI).
        #[arg(long, conflicts_with = "dry_run")]
        check: bool,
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
    /// Print the check table of a topic: `mr` (Markdown for the MR description) or `csv` (for
    /// QC's sheet; UTF-8 with BOM).
    #[command(hide = true)]
    Export {
        #[command(flatten)]
        topic: TopicArgs,
        #[arg(long, default_value = "mr", value_parser = ["mr", "csv"])]
        format: String,
    },
    /// Where a topic is in its project flow: current step, whose turn, what is missing. With
    /// --record, change it instead (same JSON as the MCP tool seamdeck_record_flow).
    #[command(hide = true)]
    Flow {
        #[command(flatten)]
        topic: TopicArgs,
        /// e.g. '{"action": "level", "level": "full", "reason": "..."}'. Needs --topic.
        #[arg(long, value_name = "JSON", requires = "topic")]
        record: Option<String>,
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
        #[arg(long, value_parser = ["lite", "full"], hide = true)]
        mode: Option<String>,
    },
    /// Show or change what a host may do (off until turned on here or in the settings page).
    Host {
        /// Host id: omp, codex, hermes, web, cli...
        id: String,
        /// Let Work change the tracker from this host (move, edit, comment, merge...).
        #[arg(long, value_name = "on|off", value_parser = on_off)]
        write: Option<bool>,
        /// Let this host delete insight files.
        #[arg(long, value_name = "on|off", value_parser = on_off)]
        insight_delete: Option<bool>,
    },
    /// Where a commit stands: branches and release tags that contain it.
    Ladder {
        /// Commit, branch or tag to resolve.
        rev: String,
        /// Repo path (default: current).
        #[arg(long, default_value = ".")]
        repo: PathBuf,
    },
    /// Run one guard, or record a test report, and keep a receipt for the commit.
    #[command(hide = true)]
    Verify {
        /// Shell command to run.
        #[arg(required_unless_present_any = ["junit", "ctrf"])]
        run: Option<String>,
        /// Topic id (its folder under docs/insights/).
        #[arg(long)]
        topic: String,
        /// Comma-separated globs the guard covers (default: *).
        #[arg(long, default_value = "*")]
        covers: Vec<String>,
        /// lite or full (recorded for display; it does not decide the verdict).
        #[arg(long, default_value = "lite")]
        mode: String,
        /// Check this receipt belongs to (CHK-<TOPIC>-NN).
        #[arg(long)]
        check: Option<String>,
        /// Stable source id (default: cli).
        #[arg(long, default_value = "cli")]
        source: String,
        /// Stable run id (default: hash of command/scope/check/commit).
        #[arg(long)]
        run_id: Option<String>,
        /// Evidence URL(s), comma-separated. Missing is allowed for a command; gate flags it.
        #[arg(long, value_delimiter = ',')]
        evidence: Vec<String>,
        /// JUnit XML report(s): record what they say about checks with `automated`.
        #[arg(long, value_name = "FILE", num_args = 1.., requires_all = ["commit", "evidence"],
              conflicts_with_all = ["run", "covers", "mode", "check", "source", "run_id"])]
        junit: Vec<PathBuf>,
        /// CTRF JSON report(s), like --junit.
        #[arg(long, value_name = "FILE", num_args = 1.., requires_all = ["commit", "evidence"],
              conflicts_with_all = ["run", "covers", "mode", "check", "source", "run_id"])]
        ctrf: Vec<PathBuf>,
        /// Commit the report's tests ran on.
        #[arg(long, value_name = "SHA", conflicts_with = "run")]
        commit: Option<String>,
        /// Folder the report's file paths start from (default: the repository root).
        #[arg(long, value_name = "DIR", conflicts_with = "run")]
        root: Option<PathBuf>,
    },
    /// List a topic's guard receipts and whether each is stale.
    #[command(hide = true)]
    Guards {
        #[arg(long)]
        topic: String,
    },
    /// Import offline evidence records (JSONL, seamdeck.evidence/1) into guard.json.
    /// Runs no command and changes no branch; duplicates are skipped.
    #[command(hide = true)]
    Evidence {
        #[arg(long)]
        topic: String,
        #[arg(long, value_name = "FILE")]
        file: PathBuf,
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

/// Which topic: by id, by tracker ref, or by branch (default: the current branch).
#[derive(clap::Args)]
struct TopicArgs {
    /// Topic id (e.g. RL) or its folder under docs/insights/.
    #[arg(long)]
    topic: Option<String>,
    /// Tracker reference as in the topic's refs, e.g. app#12.
    #[arg(long = "ref")]
    reference: Option<String>,
    /// Branch to match instead of the current one.
    #[arg(long)]
    branch: Option<String>,
}

impl TopicArgs {
    fn selector(self) -> Selector {
        Selector {
            topic: self.topic,
            reference: self.reference,
            branch: self.branch,
        }
    }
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
    if matches!(
        args.command,
        Command::Validate { .. }
            | Command::Schema { .. }
            | Command::Gate { .. }
            | Command::Init { .. }
            | Command::Export { .. }
            | Command::Flow { .. }
            | Command::Verify { .. }
            | Command::Guards { .. }
            | Command::Evidence { .. }
            | Command::Prompt { mode: Some(_), .. }
    ) && !seamdeck_core::repo::legacy_insight_enabled()
    {
        return usage_error(
            "legacy Insight commands are disabled in this build; use Compound or inspect old files with `seamdeck migrate`",
        );
    }
    match args.command {
        Command::Validate { path, against } => validate(path, against),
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
        Command::Host {
            id,
            write,
            insight_delete,
        } => host(&id, write, insight_delete),
        Command::Mcp {
            project,
            app_html,
            full,
            host,
            assume_ui,
            with_tools,
            legacy_insight,
        } => mcp(
            project,
            app_html,
            full.then_some(host),
            assume_ui,
            with_tools,
            legacy_insight,
        ),
        Command::Gate {
            topic,
            base,
            mode,
            ignore,
            description,
            json,
        } => run_gate(topic.selector(), base, &mode, ignore, description, json),
        Command::Flow { topic, record } => run_flow(topic, record.as_deref()),
        Command::Export { topic, format } => run_export(topic.selector(), &format),
        Command::Init {
            path,
            dry_run,
            check,
        } => run_init(path, dry_run, check),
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
            mode,
        } => run_prompt(reference, url, title, branch, mode.as_deref()),
        Command::Ladder { rev, repo } => match ladder::report(&repo, &rev) {
            Ok(v) => {
                println!("{}", serde_json::to_string_pretty(&v).unwrap());
                ExitCode::SUCCESS
            }
            Err(e) => usage_error(&format!("ladder: {}", e.message())),
        },
        Command::Verify {
            run,
            topic,
            covers,
            mode,
            check,
            source,
            run_id,
            evidence,
            junit,
            ctrf,
            commit,
            root,
        } => {
            let repo = match here() {
                Ok(p) => p,
                Err(c) => return c,
            };
            let Some(run) = run else {
                let reports = junit
                    .into_iter()
                    .map(|p| (report::Format::Junit, p))
                    .chain(ctrf.into_iter().map(|p| (report::Format::Ctrf, p)))
                    .collect();
                let root = root.and_then(|r| std::path::absolute(r).ok());
                return record_report(
                    &repo,
                    &report::Request {
                        topic,
                        reports,
                        commit: commit.unwrap_or_default(),
                        evidence,
                        root,
                    },
                );
            };
            match verify::record(
                &repo,
                &verify::Request {
                    topic,
                    run,
                    covers: covers.iter().flat_map(|c| verify::split_globs(c)).collect(),
                    mode,
                    check,
                    source,
                    run_id: run_id.unwrap_or_default(),
                    evidence,
                },
            ) {
                Ok(v) => {
                    println!("{}", serde_json::to_string_pretty(&v).unwrap());
                    // The receipt is kept either way; the exit code is the guard's verdict.
                    if v["exit"] == 0 {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::FAILURE
                    }
                }
                Err(e) => usage_error(&format!("verify: {}", e.message())),
            }
        }
        Command::Guards { topic } => {
            let repo = match here() {
                Ok(p) => p,
                Err(c) => return c,
            };
            match verify::list(&repo, &topic) {
                Ok(v) => {
                    println!("{}", serde_json::to_string_pretty(&v).unwrap());
                    ExitCode::SUCCESS
                }
                Err(e) => usage_error(&format!("guards: {}", e.message())),
            }
        }
        Command::Evidence { topic, file } => {
            let repo = match here() {
                Ok(p) => p,
                Err(c) => return c,
            };
            match verify::import(&repo, &topic, &file) {
                Ok(v) => {
                    println!("{}", serde_json::to_string_pretty(&v).unwrap());
                    ExitCode::SUCCESS
                }
                Err(e) => data_error(&format!("evidence import: {}", e.message())),
            }
        }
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

fn record_report(repo: &std::path::Path, req: &report::Request) -> ExitCode {
    match report::apply(repo, req) {
        Ok(v) => {
            println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
            if v["ok"] == true {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Err(e) => usage_error(&format!("verify: {}", e.message())),
    }
}

fn run_gate(
    selector: Selector,
    base: Option<String>,
    mode: &str,
    ignore: Vec<String>,
    description: Option<PathBuf>,
    as_json: bool,
) -> ExitCode {
    let project = match here() {
        Ok(p) => p,
        Err(c) => return c,
    };
    let description = match description {
        None => None,
        Some(p) if p.as_os_str() == "-" => {
            let mut s = String::new();
            if let Err(e) = std::io::Read::read_to_string(&mut std::io::stdin(), &mut s) {
                return usage_error(&format!("stdin: {e}"));
            }
            Some(s)
        }
        Some(p) => match std::fs::read_to_string(&p) {
            Ok(s) => Some(s),
            Err(e) => return usage_error(&format!("{}: {e}", p.display())),
        },
    };
    let req = gate::Request {
        selector,
        base,
        mode: gate::Mode::parse(mode).unwrap_or(gate::Mode::Full),
        ignore,
        description,
        files: None,
    };
    let report = match gate::gate(&project, &req) {
        Ok(r) => r,
        Err(e) => return usage_error(&e.to_string()),
    };
    if report["topic"].is_null() {
        if as_json {
            println!(
                "{}",
                serde_json::to_string_pretty(&report).unwrap_or_default()
            );
        }
        return usage_error(report["reason"].as_str().unwrap_or("no topic"));
    }
    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&report).unwrap_or_default()
        );
    } else {
        print_gate(&report);
    }
    if report["ok"] == true {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}

fn run_flow(topic: TopicArgs, record: Option<&str>) -> ExitCode {
    let project = match here() {
        Ok(p) => p,
        Err(c) => return c,
    };
    let out = match (record, &topic.topic) {
        (Some(text), Some(id)) => {
            let args: serde_json::Value = match serde_json::from_str(text) {
                Ok(v) => v,
                Err(e) => return usage_error(&format!("--record: {e}")),
            };
            let field = |k: &str| args[k].as_str().map(str::to_owned);
            let by = Actor {
                kind: ActorKind::Agent,
                name: field("agent"),
                harness: Some("cli".into()),
                session: field("session"),
            };
            match serde_json::from_value(args.clone()) {
                Ok(change) => flow::record(&project, id, change, ApprovalVia::Quote, by),
                Err(e) => return usage_error(&format!("--record: {e}")),
            }
        }
        _ => flow::state(&project, topic.selector()),
    };
    match out {
        Ok(v) => {
            println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
            ExitCode::SUCCESS
        }
        Err(e) => usage_error(&e.to_string()),
    }
}

fn print_gate(r: &serde_json::Value) {
    let s = |k: &str| r[k].as_str().unwrap_or("");
    let list = |k: &str| r[k].as_array().cloned().unwrap_or_default();
    println!(
        "gate {} · {} ({}) · base {} · {} changed file(s)",
        s("mode"),
        s("topic"),
        s("file"),
        s("base"),
        r["changed"]
    );
    for (label, key) in [("✗", "violations"), ("!", "warnings")] {
        for v in list(key) {
            println!(
                "{label} [{}] {}",
                v["rule"].as_str().unwrap_or(""),
                v["message"].as_str().unwrap_or("")
            );
            for f in v["files"].as_array().into_iter().flatten() {
                println!("    {}", f.as_str().unwrap_or(""));
            }
            println!("    fix: {}", v["fix"].as_str().unwrap_or(""));
        }
    }
    let proof = &r["checks"]["proof"];
    if proof.is_object() {
        println!(
            "pass proven by: ci {}, run {}, person {}, claimed {}, contradicted {}",
            proof["ci"], proof["run"], proof["person"], proof["claimed"], proof["contradicted"]
        );
    }
    for r in list("rerun") {
        println!(
            "  rerun {} [{}] {}\n    {}",
            r["check"].as_str().unwrap_or("?"),
            r["rule"].as_str().unwrap_or(""),
            r["reason"].as_str().unwrap_or(""),
            r["command"].as_str().unwrap_or("")
        );
    }
    println!(
        "{}: {} violation(s), {} warning(s)",
        if r["ok"] == true { "ok" } else { "not ok" },
        list("violations").len(),
        list("warnings").len()
    );
}

fn run_init(path: Option<PathBuf>, dry_run: bool, check: bool) -> ExitCode {
    let root = match path {
        Some(p) if p.is_dir() => seamdeck_core::repo::project_root(&p),
        Some(p) => return usage_error(&format!("{} is not a folder", p.display())),
        None => match here() {
            Ok(p) => p,
            Err(c) => return c,
        },
    };
    let rep = match codemap::init(&root, !(dry_run || check)) {
        Ok(r) => r,
        Err(e) => return usage_error(&e),
    };
    let b = &rep.base;
    println!(
        "{}: {} source + {} test files, {} lines; {} modules, {} docs, {} Insight topics",
        root.display(),
        b.totals.source,
        b.totals.tests,
        b.totals.lines,
        b.modules.len(),
        b.docs.len(),
        b.topics.len()
    );
    for m in &b.modules {
        println!("  {:<32} {:<11} {:>5} files", m.path, m.language, m.files);
    }
    if check {
        if rep.shape_ok {
            println!("base.json matches the repo");
            return ExitCode::SUCCESS;
        }
        eprintln!(
            "seamdeck: docs/insights/base.json is out of date (or missing); run `seamdeck init`"
        );
        return ExitCode::from(1);
    }
    let verb = if dry_run { "would write" } else { "wrote" };
    if rep.written.is_empty() {
        println!("up to date: nothing to write");
    } else {
        for f in &rep.written {
            println!("{verb} {f}");
        }
    }
    if !dry_run {
        println!(
            "next: edit module purposes and `ignore` in base.json if needed, run it again, then commit both files"
        );
    }
    ExitCode::SUCCESS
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
    let base = codemap::scan_current(&root);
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

fn run_export(selector: Selector, format: &str) -> ExitCode {
    let project = match here() {
        Ok(p) => p,
        Err(c) => return c,
    };
    let format = export::Format::parse(format).unwrap_or(export::Format::Mr);
    match export::export(&project, &selector, format, language::saved()) {
        Ok(text) => {
            print!("{text}");
            ExitCode::SUCCESS
        }
        Err(e) => usage_error(&e.to_string()),
    }
}

fn run_prompt(
    reference: String,
    url: Option<String>,
    title: Option<String>,
    branch: Option<String>,
    mode: Option<&str>,
) -> ExitCode {
    from_root(|project| {
        if let Some(mode) = mode {
            let input = prompt::ShipInput {
                reference,
                url,
                title,
                branch,
                mode: gate::Mode::parse(mode).unwrap_or(gate::Mode::Full),
                language: language::saved(),
            };
            return prompt::ship(project, &input)
                .map(|(text, _)| text)
                .map_err(|e| e.to_string());
        }
        prompt::compound_ship(
            project,
            &reference,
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
    legacy_insight: bool,
) -> ExitCode {
    if project.as_ref().is_some_and(|p| !p.is_absolute()) {
        return usage_error("app mode requires an absolute --project path");
    }
    let project = project.as_deref();
    if !html.is_absolute() {
        return usage_error("--app-html must be an absolute path");
    }
    let opened = match full {
        None if legacy_insight || seamdeck_core::repo::legacy_insight_enabled() => {
            seamdeck_mcp::AppServer::open(project, html)
        }
        None => {
            return usage_error(
                "the old read-only Insight app is disabled by default; use the full Compound app with --full",
            );
        }
        Some(host) => {
            let config_path = match work_json() {
                Ok(p) => p,
                Err(code) => return code,
            };
            let settings = rpc::Settings {
                config_path,
                audit_path: config::default_audit_path(),
            };
            seamdeck_mcp::AppServer::open_full(project, html, &host, settings)
        }
    };
    let mut server = match opened {
        Ok(mut s) => {
            if assume_ui {
                s = s.assume_ui();
            }
            if with_tools {
                let start = project
                    .map(Path::to_path_buf)
                    .or_else(|| std::env::current_dir().ok())
                    .unwrap_or_else(|| PathBuf::from("."));
                s = if legacy_insight {
                    s.with_legacy_tools(start, |k| std::env::var(k).ok())
                } else {
                    s.with_tools(start, |k| std::env::var(k).ok())
                };
            }
            s
        }
        Err(e) => return usage_error(&format!("mcp app: {e}")),
    };
    match server.run(std::io::stdin().lock(), std::io::stdout()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => usage_error(&format!("mcp app: {e}")),
    }
}

#[cfg(not(unix))]
fn mcp_app(_: Option<PathBuf>, _: &Path, _: Option<String>, _: bool, _: bool, _: bool) -> ExitCode {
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
    legacy_insight: bool,
) -> ExitCode {
    if let Some(html) = app_html {
        return mcp_app(project, &html, full, assume_ui, with_tools, legacy_insight);
    }
    let start = match project.map_or_else(std::env::current_dir, |p| p.canonicalize()) {
        Ok(p) => p,
        Err(e) => return usage_error(&format!("project: {e}")),
    };
    let mut server = if legacy_insight {
        seamdeck_mcp::Server::legacy(start)
    } else {
        seamdeck_mcp::Server::new(start)
    }
    .with_env(|k| std::env::var(k).ok());
    match server.run(std::io::stdin().lock(), std::io::stdout().lock()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => usage_error(&format!("mcp: {e}")),
    }
}

fn validate(path: Option<PathBuf>, against_ref: Option<String>) -> ExitCode {
    let found = match scan::discover_scope(path.as_deref()) {
        Ok(f) => f,
        Err(e) => return usage_error(&format!("{}: {e}", display(&path))),
    };
    // With `--against`, an empty scan can still be a finding: every topic may have been deleted.
    if found.files.is_empty() && path.is_some() && against_ref.is_none() {
        return usage_error(&format!("no insight.json found under {}", display(&path)));
    }

    let report = scan::validate_files(&found.files);
    let mut problems = report.diagnostics.clone();

    if let Some(git_ref) = &against_ref {
        match against::check_against(&found.files, found.root.as_deref(), git_ref) {
            Ok(d) => problems.extend(d),
            Err(e) => return usage_error(&e),
        }
    }

    for d in &problems {
        let level = if d.is_error() { "error" } else { "warning" };
        eprintln!("{level}: {d}");
    }
    let errors = problems.iter().filter(|d| d.is_error()).count();
    let retired = report.retired_count();
    println!(
        "topics: {}, checks: {} ({} retired), invalid files: {}, errors: {}, warnings: {}",
        report.topics.len(),
        report.check_count(),
        retired,
        report.invalid_files,
        errors,
        problems.len() - errors,
    );
    if errors == 0 {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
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
                .filter(|d| d.join("docs/insights").is_dir())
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

fn host(id: &str, write: Option<bool>, insight_delete: Option<bool>) -> ExitCode {
    let path = match work_json() {
        Ok(p) => p,
        Err(code) => return code,
    };
    let audit = config::default_audit_path();
    match rpc::set_host(&path, audit.as_deref(), "cli", id, write, insight_delete) {
        Ok(h) => {
            let on = |b: bool| if b { "on" } else { "off" };
            println!(
                "{id}: write {}, insight-delete {}",
                on(h.write),
                on(h.insight_delete)
            );
            ExitCode::SUCCESS
        }
        Err(e) => usage_error(&e),
    }
}

fn display(p: &Option<PathBuf>) -> String {
    p.as_deref()
        .map_or_else(|| "docs/insights".to_string(), |p| p.display().to_string())
}

fn usage_error(msg: &str) -> ExitCode {
    eprintln!("seamdeck: {msg}");
    ExitCode::from(2)
}

fn data_error(msg: &str) -> ExitCode {
    eprintln!("seamdeck: {msg}");
    ExitCode::from(1)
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
