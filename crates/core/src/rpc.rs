//! Command router for the host ↔ core contract (spec 4.4). `seamdeck call` and `seamdeck serve`
//! only parse JSON and print it; what a command may do is decided here (BR-X08).
//!
//! Every call carries the id of the host it comes from (`omp`, `codex`, `hermes`, `web`, `cli`).
//! What a host may do comes from `work.json`, never from the request it sends (BR-W02). The
//! settings page changes it with `work.host.set`; every change is appended to the audit log so a
//! change the user did not make is visible.

use std::path::PathBuf;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde_json::{Value, json};

use crate::context::Selector;
use crate::language::{self, Language};
use crate::model::{Actor, ActorKind, ApprovalVia};
use crate::work::config::{self, WorkConfig};
use crate::work::guard::{Auth, HttpRequest};
use crate::work::{WorkError, list_cache, transport};
use crate::{compound, export, files, flow, gate, graph, insight, prompt};

/// Version of this contract (BR-X02). Adapters declare the range they speak, e.g. `>=1.0 <2`.
pub const API_VERSION: &str = "1.0.0";

/// Where a long-running transport (`serve`, `web`) reads its settings from.
#[derive(Debug, Clone)]
pub struct Settings {
    pub config_path: PathBuf,
    pub audit_path: Option<PathBuf>,
}

pub struct Context {
    pub host: String,
    pub config_path: PathBuf,
    /// Where capability changes are appended (one JSON line each). None: not recorded.
    pub audit_path: Option<PathBuf>,
    /// How the call arrived: `serve` (socket) or `call` (one-shot CLI).
    pub transport: &'static str,
}

/// JSON-RPC 2.0 error. `kind` is the stable name UIs switch on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcError {
    pub code: i64,
    pub kind: &'static str,
    pub message: String,
}

impl RpcError {
    fn params(m: impl Into<String>) -> Self {
        RpcError {
            code: -32602,
            kind: "InvalidParams",
            message: m.into(),
        }
    }
    fn config(m: impl Into<String>) -> Self {
        RpcError {
            code: -32004,
            kind: "ConfigError",
            message: m.into(),
        }
    }
    pub fn to_json(&self) -> Value {
        json!({"code": self.code, "message": self.message, "data": {"kind": self.kind}})
    }
}

impl From<WorkError> for RpcError {
    fn from(e: WorkError) -> Self {
        let code = match e {
            WorkError::Permission(_) => -32001,
            WorkError::Invalid(_) => -32003,
            WorkError::Failed(_) => -32002,
        };
        RpcError {
            code,
            kind: e.kind(),
            message: e.message().to_owned(),
        }
    }
}

pub const METHODS: [&str; 43] = [
    "ping",
    "os.notify",
    "os.copy",
    "files.get",
    "files.set",
    "files.pickDir",
    "files.save",
    "ui.state.get",
    "ui.state.set",
    "work.cli",
    "work.http",
    "work.upload",
    "work.config.get",
    "work.config.set",
    "work.config.import",
    "work.host.set",
    "work.check",
    "work.audit.list",
    "compound.list",
    "compound.forRef",
    "compound.why",
    "compound.path",
    "compound.arch",
    "compound.show",
    "compound.refresh",
    "compound.record",
    "compound.shipPrompt",
    "release.check",
    "release.repo",
    "insight.projects",
    "insight.stamp",
    "insight.read",
    "insight.file",
    "insight.stale",
    "insight.forRef",
    "insight.coverage",
    "insight.delete",
    "insight.gate",
    "insight.export",
    "insight.shipPrompt",
    "insight.flowPrompt",
    "insight.approve",
    "insight.language",
];

pub fn dispatch(ctx: &Context, method: &str, params: &Value) -> Result<Value, RpcError> {
    if !config::is_host_id(&ctx.host) {
        return Err(RpcError::params(format!(
            "unknown host id \"{}\"",
            ctx.host
        )));
    }
    if method.starts_with("insight.")
        && !matches!(method, "insight.projects" | "insight.language")
        && !crate::repo::legacy_insight_enabled()
    {
        return Err(RpcError { code: -32601, kind: "MethodNotFound", message: "legacy Insight RPC is disabled; use Compound or inspect old files with seamdeck migrate".into() });
    }
    match method {
        "ping" => {
            let cfg = load(ctx)?;
            let h = cfg.host(&ctx.host);
            Ok(json!({
                "version": API_VERSION,
                "seamdeck": env!("CARGO_PKG_VERSION"),
                "host": ctx.host,
                "transport": ctx.transport,
                "features": ["work", "insight", "compound", "release"],
                "capabilities": {"write": h.write, "insightDelete": h.insight_delete},
            }))
        }
        "os.notify" => {
            // A UI toast, shown by the OS (BR-X12). Failure is not fatal: the UI keeps it in-app.
            let body = str_param(params, "body")?;
            let title = opt_str(params, "title")?.unwrap_or("seamdeck");
            let kind = opt_str(params, "kind")?.unwrap_or("ok");
            let kind = crate::notify::Kind::parse(kind)
                .ok_or_else(|| RpcError::params("kind must be \"ok\" or \"error\""))?;
            crate::notify::send(title, body, kind).map_err(WorkError::Failed)?;
            Ok(json!({"shown": true}))
        }
        "os.copy" => {
            // The UI's own clipboard API is blocked in a sandboxed MCP App frame (BR-X14).
            let text = str_param(params, "text")?;
            crate::clipboard::copy(text).map_err(WorkError::Failed)?;
            Ok(json!({"copied": true}))
        }
        "ui.state.get" => {
            let path = ui_state_path(ctx)?;
            Ok(load_ui_state(&path)?)
        }
        "ui.state.set" => {
            let path = ui_state_path(ctx)?;
            let state = params
                .get("state")
                .filter(|v| v.is_object())
                .ok_or_else(|| RpcError::params("state must be an object"))?;
            save_ui_state(&path, state)?;
            Ok(json!({"saved": true}))
        }
        "files.get" => Ok(files_state(&load(ctx)?.files)),
        "files.set" => {
            // The download folder and whether to ask (BR-X13). `saveDir: null` = the OS default.
            let mut cfg = load(ctx)?;
            match params.get("saveDir") {
                None => {}
                Some(Value::Null) => cfg.files.save_dir = None,
                Some(Value::String(d)) => {
                    let p = std::path::Path::new(d);
                    if !p.is_absolute() || !p.is_dir() {
                        return Err(RpcError::params(format!("{d} is not a folder")));
                    }
                    cfg.files.save_dir = Some(d.clone());
                }
                Some(_) => return Err(RpcError::params("saveDir must be a folder path or null")),
            }
            match params.get("ask") {
                None | Some(Value::Null) => {}
                Some(Value::Bool(b)) => cfg.files.ask = *b,
                Some(_) => return Err(RpcError::params("ask must be true or false")),
            }
            config::save(&ctx.config_path, &cfg).map_err(RpcError::config)?;
            Ok(files_state(&cfg.files))
        }
        "files.pickDir" => {
            let cfg = load(ctx)?;
            let start = files::folder(cfg.files.save_dir.as_deref());
            let title = opt_str(params, "title")?.unwrap_or("Download folder");
            match files::pick(&files::Dialog::Folder { dir: &start }, title) {
                Ok(p) => Ok(json!({"path": p.map(|p| p.to_string_lossy().into_owned())})),
                Err(files::PickError::Unavailable) => {
                    Err(WorkError::Failed("no folder dialog on this machine".into()).into())
                }
                Err(files::PickError::Failed(m)) => Err(WorkError::Failed(m).into()),
            }
        }
        "files.save" => {
            let name = files::clean_name(str_param(params, "name")?);
            let data = str_param(params, "data")?;
            if data.len() > files::MAX_BYTES / 3 * 4 + 4 {
                return Err(RpcError::params("the file is bigger than 50 MiB"));
            }
            let bytes = B64
                .decode(data)
                .map_err(|_| RpcError::params("data must be base64"))?;
            let mut cfg = load(ctx)?;
            let dir = files::folder(cfg.files.save_dir.as_deref());
            let ask = match params.get("ask") {
                Some(Value::Bool(b)) => *b,
                _ => cfg.files.ask,
            };
            let title = opt_str(params, "title")?.unwrap_or("Save");
            let picked = if ask {
                match files::pick(
                    &files::Dialog::Save {
                        name: &name,
                        dir: &dir,
                    },
                    title,
                ) {
                    Ok(None) => return Ok(json!({"saved": false})),
                    Ok(Some(p)) => Some(p),
                    // No dialog here: straight to the folder, and say so.
                    Err(files::PickError::Unavailable) => None,
                    Err(files::PickError::Failed(m)) => return Err(WorkError::Failed(m).into()),
                }
            } else {
                None
            };
            let asked = picked.is_some();
            let path = match picked {
                Some(p) => {
                    files::write(&p, &bytes, true).map_err(WorkError::Failed)?;
                    // The next dialog starts where this file went.
                    if let Some(parent) = p.parent().filter(|d| d.is_dir()) {
                        let parent = parent.to_string_lossy().into_owned();
                        if cfg.files.save_dir.as_deref() != Some(parent.as_str()) {
                            cfg.files.save_dir = Some(parent);
                            config::save(&ctx.config_path, &cfg).map_err(RpcError::config)?;
                        }
                    }
                    p
                }
                None => {
                    std::fs::create_dir_all(&dir)
                        .map_err(|e| WorkError::Failed(format!("{}: {e}", files::display(&dir))))?;
                    let p = files::free_path(&dir, &name);
                    files::write(&p, &bytes, false).map_err(WorkError::Failed)?;
                    p
                }
            };
            Ok(json!({
                "saved": true,
                "asked": asked,
                "path": path.to_string_lossy(),
                "name": path.file_name().map(|n| n.to_string_lossy().into_owned()),
                "folder": path.parent().map(files::display),
            }))
        }
        "work.cli" => {
            let tool = str_param(params, "tool")?;
            let args: Vec<String> = match params.get("args") {
                Some(Value::Array(a)) => a
                    .iter()
                    .map(|x| x.as_str().map(str::to_owned))
                    .collect::<Option<_>>()
                    .ok_or_else(|| RpcError::params("args must be strings"))?,
                _ => return Err(RpcError::params("args must be an array of strings")),
            };
            let stdin = opt_str(params, "stdin")?;
            let access = load(ctx)?.access(&ctx.host);
            if base64_out(params)? {
                let bytes = transport::run_cli_bytes(tool, &args, access)?;
                return Ok(json!({"output": B64.encode(bytes)}));
            }
            let mode = opt_str(params, "listCache")?;
            Ok(tracker_reply(transport::cli_list(
                tool, &args, stdin, access, mode,
            )?))
        }
        "work.http" => {
            let req = HttpRequest {
                url: str_param(params, "url")?.to_owned(),
                method: opt_str(params, "method")?.unwrap_or("GET").to_owned(),
                auth: Auth::parse(opt_str(params, "auth")?.unwrap_or("bearer"))?,
                token_env: str_param(params, "tokenEnv")?.to_owned(),
                body: opt_str(params, "body")?.map(str::to_owned),
            };
            let cfg = load(ctx)?;
            if base64_out(params)? {
                let bytes = transport::run_http_bytes(&req, cfg.access(&ctx.host), &cfg)?;
                return Ok(json!({"output": B64.encode(bytes)}));
            }
            let mode = opt_str(params, "listCache")?;
            Ok(tracker_reply(transport::http_list(
                &req,
                cfg.access(&ctx.host),
                &cfg,
                mode,
            )?))
        }
        "work.upload" => {
            // An image for a comment (BR-W10): bytes in, Markdown out; core builds the request.
            let data = str_param(params, "data")?;
            if data.len() > crate::work::upload::MAX_BYTES / 3 * 4 + 4 {
                return Err(RpcError::params("the image is bigger than 10 MiB"));
            }
            let bytes = B64
                .decode(data)
                .map_err(|_| RpcError::params("data must be base64"))?;
            let cfg = load(ctx)?;
            let id = str_param(params, "connId")?;
            let conn = cfg
                .connections
                .iter()
                .find(|c| c.id == id)
                .ok_or_else(|| RpcError::params(format!("no saved connection \"{id}\"")))?;
            let up = crate::work::upload::upload(
                conn,
                cfg.access(&ctx.host),
                opt_str(params, "project")?.unwrap_or(""),
                opt_str(params, "name")?.unwrap_or("image"),
                &bytes,
            )?;
            list_cache::invalidate();
            Ok(json!({"markdown": up.markdown, "url": up.url}))
        }
        "work.config.get" => {
            let cfg = load(ctx)?;
            Ok(json!({
                "connections": cfg.connections,
                "views": cfg.views,
                "active": cfg.active,
                "hosts": cfg.hosts,
            }))
        }
        "work.host.set" => {
            let target = str_param(params, "host")?;
            let flag = |k: &str| match params.get(k) {
                None | Some(Value::Null) => Ok(None),
                Some(Value::Bool(b)) => Ok(Some(*b)),
                Some(_) => Err(RpcError::params(format!("{k} must be true or false"))),
            };
            let h = set_host(
                &ctx.config_path,
                ctx.audit_path.as_deref(),
                &ctx.host,
                target,
                flag("write")?,
                flag("insightDelete")?,
            )
            .map_err(RpcError::config)?;
            Ok(json!({"host": target, "write": h.write, "insightDelete": h.insight_delete}))
        }
        // Repositories the user's harnesses already know, to pick from (no `project` yet).
        "insight.projects" => {
            if params.get("project").is_some() {
                let root = project(params)?;
                let (roots, partial) =
                    crate::projects::nested_mode(&root, crate::repo::legacy_insight_enabled());
                return Ok(json!({"roots": roots, "partial": partial}));
            }
            let home = std::env::home_dir().unwrap_or_default();
            let refresh = params
                .get("refresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Ok(json!({"projects": crate::projects::discover_cached(&home, refresh)}))
        }
        "compound.list"
        | "compound.forRef"
        | "compound.why"
        | "compound.path"
        | "compound.arch"
        | "compound.show"
        | "compound.refresh"
        | "compound.record"
        | "compound.shipPrompt" => {
            let root = project(params)?;
            if method == "compound.record" && !load(ctx)?.host(&ctx.host).write {
                return Err(WorkError::Permission(
                    "this host may not record Compound entries; enable writes in Settings".into(),
                )
                .into());
            }
            compound_call(&root, method, params).map_err(|e| WorkError::Invalid(e).into())
        }
        // How much of each merged commit is in a branch. Reads git objects only.
        "release.check" => {
            let root = project(params)?;
            let commits: Vec<String> = serde_json::from_value(params["commits"].clone())
                .map_err(|_| RpcError::params("commits must be a list of commit ids"))?;
            let report = crate::release::check(
                &root,
                str_param(params, "target")?,
                str_param(params, "source")?,
                &commits,
            )
            .map_err(WorkError::Invalid)?;
            Ok(json!(report))
        }
        // The tracker project, branches and tags of a checkout; the remote's credentials stay out.
        "release.repo" => Ok(json!(crate::release::repo(&project(params)?))),
        "insight.stamp" => Ok(insight::stamp(&project(params)?)?),
        "insight.read" => Ok(insight::read(&project(params)?)?),
        "insight.file" => Ok(insight::file(
            &project(params)?,
            str_param(params, "path")?,
        )?),
        "insight.stale" => Ok(insight::stale(
            &project(params)?,
            str_param(params, "topic")?,
        )?),
        "insight.forRef" => Ok(insight::for_ref(
            &project(params)?,
            str_param(params, "ref")?,
        )?),
        "insight.coverage" => {
            let list = |k: &str| -> Result<Vec<String>, RpcError> {
                params[k]
                    .as_array()
                    .ok_or_else(|| RpcError::params(format!("{k} must be a list of strings")))?
                    .iter()
                    .map(|v| {
                        v.as_str().map(str::to_owned).ok_or_else(|| {
                            RpcError::params(format!("{k} must be a list of strings"))
                        })
                    })
                    .collect()
            };
            Ok(insight::coverage(
                &project(params)?,
                &list("refs")?,
                &list("files")?,
            )?)
        }
        "insight.gate" => {
            let mode = gate::Mode::parse(opt_str(params, "mode")?.unwrap_or("full"))
                .ok_or_else(|| RpcError::params("mode must be lite or full"))?;
            Ok(gate::gate(
                &project(params)?,
                &gate::Request {
                    selector: selector(params)?,
                    base: opt_str(params, "base")?.map(str::to_owned),
                    mode,
                    ignore: Vec::new(),
                    description: opt_str(params, "description")?.map(str::to_owned),
                    files: match &params["files"] {
                        Value::Null => None,
                        Value::Array(a) => Some(
                            a.iter()
                                .map(|v| {
                                    v.as_str().map(str::to_owned).ok_or_else(|| {
                                        RpcError::params("files must be a list of strings")
                                    })
                                })
                                .collect::<Result<_, _>>()?,
                        ),
                        _ => return Err(RpcError::params("files must be a list of strings")),
                    },
                },
            )?)
        }
        "insight.export" => {
            let format = export::Format::parse(opt_str(params, "format")?.unwrap_or("mr"))
                .ok_or_else(|| RpcError::params("format must be mr or csv"))?;
            let language = language::load(&ctx.config_path);
            let text = export::export(&project(params)?, &selector(params)?, format, language)?;
            Ok(json!({"text": text}))
        }
        "insight.shipPrompt" => {
            let mode = gate::Mode::parse(opt_str(params, "mode")?.unwrap_or("full"))
                .ok_or_else(|| RpcError::params("mode must be lite or full"))?;
            let (text, topic) = prompt::ship(
                &project(params)?,
                &prompt::ShipInput {
                    reference: str_param(params, "ref")?.to_owned(),
                    url: opt_str(params, "url")?.map(str::to_owned),
                    title: opt_str(params, "title")?.map(str::to_owned),
                    branch: opt_str(params, "branch")?.map(str::to_owned),
                    mode,
                    language: language::load(&ctx.config_path),
                },
            )?;
            Ok(json!({"text": text, "topic": topic}))
        }
        "insight.flowPrompt" => {
            let ask = str_param(params, "ask")?;
            let ask = prompt::Ask::parse(ask)
                .ok_or_else(|| RpcError::params(format!("unknown ask {ask}")))?;
            let ids: Vec<String> = match &params["ids"] {
                Value::Null => Vec::new(),
                v => serde_json::from_value(v.clone())
                    .map_err(|_| RpcError::params("ids must be a list of strings"))?,
            };
            let place: prompt::Place = serde_json::from_value(params.clone())
                .map_err(|e| RpcError::params(format!("env or mr: {e}")))?;
            let text = prompt::for_topic(
                &project(params)?,
                str_param(params, "topic")?,
                ask,
                &ids,
                &place,
                language::load(&ctx.config_path),
            )?;
            Ok(json!({"text": text}))
        }
        // The person pressed the button. `subject` is what they were shown, so a topic that has
        // changed since is refused (AC-9).
        "insight.approve" => {
            let gate = serde_json::from_value(params["gate"].clone())
                .map_err(|_| RpcError::params("gate must be direction, plan, proof or final"))?;
            let project = project(params)?;
            let topic = str_param(params, "topic")?;
            let change = flow::Change::Approve {
                gate,
                quote: None,
                subject: Some(str_param(params, "subject")?.to_owned()),
            };
            let by = Actor {
                kind: ActorKind::Human,
                name: None,
                harness: None,
                session: None,
            };
            flow::record(&project, topic, change, ApprovalVia::Panel, by)?;
            insight::invalidate(&project);
            Ok(json!({"flow": flow::topic_state(&project, topic)?}))
        }
        "insight.language" => {
            // The language Insight is written in; `language: null` follows the chat.
            if let Some(value) = params.get("language") {
                let language =
                    match value {
                        Value::Null => None,
                        v => Some(v.as_str().and_then(Language::parse).ok_or_else(|| {
                            RpcError::params("language must be vi, en, zh or null")
                        })?),
                    };
                language::save(&ctx.config_path, language).map_err(RpcError::config)?;
            }
            Ok(json!({"language": language::load(&ctx.config_path)}))
        }
        "insight.delete" => {
            let allowed = load(ctx)?.host(&ctx.host).insight_delete;
            Ok(insight::delete(
                &project(params)?,
                str_param(params, "path")?,
                allowed,
            )?)
        }
        "work.audit.list" => {
            let limit = match params.get("limit") {
                None | Some(Value::Null) => 20,
                Some(v) => v
                    .as_u64()
                    .filter(|n| (1..=500).contains(n))
                    .ok_or_else(|| RpcError::params("limit must be 1..500"))?
                    as usize,
            };
            let entries = match &ctx.audit_path {
                Some(p) => config::read_last_lines(p, limit).map_err(RpcError::config)?,
                None => Vec::new(),
            };
            let entries: Vec<Value> = entries
                .iter()
                .filter_map(|l| serde_json::from_str(l).ok())
                .collect();
            Ok(json!({"entries": entries}))
        }
        "work.check" => {
            // Presence only, never a value: is the CLI installed, is the token variable set.
            let cfg = load(ctx)?;
            let rows: Vec<Value> = cfg
                .connections
                .iter()
                .map(|c| {
                    let problem = match c.via {
                        config::Via::Cli => {
                            let tool = if c.platform == config::Platform::Github {
                                "gh"
                            } else {
                                "glab"
                            };
                            (!transport::on_path(tool))
                                .then(|| format!("{tool} is not on seamdeck's PATH"))
                        }
                        config::Via::Token => std::env::var(&c.token_env)
                            .map_or(true, |v| v.trim().is_empty())
                            .then(|| {
                                format!("{} is not set in seamdeck's environment", c.token_env)
                            }),
                    };
                    json!({"id": c.id, "ready": problem.is_none(), "problem": problem})
                })
                .collect();
            Ok(json!({"connections": rows}))
        }
        "work.config.set" => {
            // Connections, views and the active view only; capabilities stay as they are.
            let mut cfg = load(ctx)?;
            let pick = |k: &str| params.get(k).cloned().unwrap_or(Value::Array(vec![]));
            cfg.connections = serde_json::from_value(pick("connections"))
                .map_err(|e| RpcError::params(format!("connections: {e}")))?;
            cfg.views = serde_json::from_value(pick("views"))
                .map_err(|e| RpcError::params(format!("views: {e}")))?;
            cfg.active = opt_str(params, "active")?.map(str::to_owned);
            let problems = cfg.problems();
            // dryRun: the settings form asks core for problems while the user types (BR-X08:
            // the rules live here, not in the UI).
            if params.get("dryRun") == Some(&Value::Bool(true)) {
                return Ok(json!({"saved": false, "problems": problems}));
            }
            if !problems.is_empty() {
                return Err(RpcError::params(problems.join("; ")));
            }
            config::save(&ctx.config_path, &cfg).map_err(RpcError::config)?;
            list_cache::invalidate();
            Ok(json!({"saved": true}))
        }
        "work.config.import" => {
            // First run only (AC-W07): an existing work.json always wins.
            if std::fs::symlink_metadata(&ctx.config_path).is_ok() {
                return Ok(json!({"imported": false, "notes": []}));
            }
            let null = Value::Null;
            let (cfg, notes) = config::import_legacy(
                params.get("connections").unwrap_or(&null),
                params.get("views").unwrap_or(&null),
                params.get("active").unwrap_or(&null),
            );
            config::save(&ctx.config_path, &cfg).map_err(RpcError::config)?;
            Ok(json!({
                "imported": true,
                "connections": cfg.connections.len(),
                "views": cfg.views.len(),
                "notes": notes,
            }))
        }
        _ => Err(RpcError {
            code: -32601,
            kind: "MethodNotFound",
            message: format!("unknown method {method}"),
        }),
    }
}

/// Check an adapter's range (`">=1.0 <2"`, comparators separated by spaces or commas) against
/// [`API_VERSION`]. A mismatch is `IncompatibleVersion`, so the UI can say "update needed"
/// instead of running against a contract it does not speak (BR-X02).
pub fn check_requires(range: &str) -> Result<(), RpcError> {
    let mut parts: Vec<String> = Vec::new();
    let mut op = String::new();
    for tok in range.split([' ', ',']).filter(|t| !t.is_empty()) {
        if tok.chars().all(|c| "<>=~^".contains(c)) {
            op.push_str(tok);
        } else {
            parts.push(format!("{op}{tok}"));
            op.clear();
        }
    }
    let bad = || {
        RpcError::params(format!(
            "requires \"{range}\" is not a version range like \">=1.0 <2\""
        ))
    };
    if parts.is_empty() || !op.is_empty() {
        return Err(bad());
    }
    let req = semver::VersionReq::parse(&parts.join(", ")).map_err(|_| bad())?;
    let ours = semver::Version::parse(API_VERSION).expect("API_VERSION is SemVer");
    if req.matches(&ours) {
        Ok(())
    } else {
        Err(RpcError {
            code: -32005,
            kind: "IncompatibleVersion",
            message: format!(
                "this seamdeck speaks contract {API_VERSION}, the host needs {range}: update one of them"
            ),
        })
    }
}

/// Shared transport payloads. The caller owns project scoping and write permissions.
pub fn compound_call(
    root: &std::path::Path,
    method: &str,
    params: &Value,
) -> Result<Value, String> {
    let get = |key: &str| {
        params[key]
            .as_str()
            .ok_or_else(|| format!("{key} must be a string"))
    };
    let graph = || graph::Graph::load(root, graph::cache_dir().as_deref());
    let value = match method {
        "compound.list" => {
            let old = std::fs::symlink_metadata(root.join("docs/insights")).is_ok();
            return Ok(json!({"entries": compound::list(root)?, "legacy_found": old}));
        }
        "compound.forRef" => {
            let refs: Vec<String> = serde_json::from_value(params["refs"].clone())
                .map_err(|_| "refs must be a list of strings")?;
            if refs.len() > 8 {
                return Err("provide at most eight issue or MR references".into());
            }
            let records: Vec<_> = compound::list(root)?.into_iter()
                .filter(|e| e.status == compound::Status::Verified && refs.iter().any(|r|r.eq_ignore_ascii_case(&e.record.draft.reference)))
                .take(8).map(|e|json!({"id":e.record.id,"title":e.record.draft.title,"kind":e.record.draft.kind})).collect();
            return Ok(json!({"records":records}));
        }
        "compound.why" => {
            let selectors: Vec<String> = serde_json::from_value(params["selectors"].clone())
                .map_err(|_| "selectors must be a list of strings")?;
            if selectors.is_empty()
                || selectors.len() > 8
                || selectors
                    .iter()
                    .any(|q| q.trim().is_empty() || q.chars().any(char::is_control))
            {
                return Err("provide 1–8 nonempty file paths, keywords or issue references".into());
            }
            let memories = compound::list(root)?;
            let verified = compound::relevant(&memories, &selectors);
            let mut candidates = compound::candidate_ids(&memories, &selectors).peekable();
            let mut answer = match graph()?.navigation(&selectors) {
                Ok(answer) => answer,
                Err(_) if !verified.is_empty() || candidates.peek().is_some() => {
                    graph::GraphAnswer {
                        text: String::new(),
                        seeds: vec![],
                        links: vec![],
                    }
                }
                Err(e) => return Err(e),
            };
            if !verified.is_empty() || candidates.peek().is_some() {
                let references = verified
                    .into_iter()
                    .map(|e| format!("{} [verified] {}\n", e.record.id, e.record.draft.title));
                let pointers = candidates.map(|id| {
                    format!("{id} [candidate, unverified] Inspect with: seamdeck show {id}\n")
                });
                answer.text = compound::bounded(
                    references
                        .chain(pointers)
                        .chain(answer.text.lines().map(|line| format!("{line}\n"))),
                );
            }
            serde_json::to_value(answer)
        }
        "compound.path" => {
            serde_json::to_value(graph()?.path_with_records(root, get("from")?, get("to")?)?)
        }
        "compound.arch" => {
            let arch = graph()?.architecture(root)?;
            let text = arch.summary(params["module"].as_str())?;
            return Ok(
                json!({"text":text,"modules":arch.modules,"edges":arch.edges,"cycles":arch.cycles,"skipped_files":arch.skipped_files}),
            );
        }
        "compound.show" => serde_json::to_value(compound::show(root, get("id")?)?),
        "compound.refresh" => serde_json::to_value(compound::refresh(root)?),
        "compound.record" => {
            let draft =
                serde_json::from_value(params["draft"].clone()).map_err(|e| e.to_string())?;
            let record = compound::record(root, draft, None)?;
            return Ok(json!({"id":record.id,"status":"candidate"}));
        }
        "compound.shipPrompt" => {
            return Ok(
                json!({"text":prompt::compound_ship(root,get("ref")?,params["url"].as_str(),params["title"].as_str(),params["branch"].as_str())?,"topic":null}),
            );
        }
        _ => return Err("unknown Compound method".into()),
    };
    value.map_err(|e| e.to_string())
}

fn project(params: &Value) -> Result<PathBuf, RpcError> {
    Ok(crate::repo::project_dir(str_param(params, "project")?)?)
}

/// `topic` / `ref` / `branch`, as `seamdeck_context` reads them (BR-C01).
fn selector(params: &Value) -> Result<Selector, RpcError> {
    Ok(Selector {
        topic: opt_str(params, "topic")?.map(str::to_owned),
        reference: opt_str(params, "ref")?.map(str::to_owned),
        branch: opt_str(params, "branch")?.map(str::to_owned),
    })
}

fn files_state(s: &config::FileSettings) -> Value {
    let dir = files::folder(s.save_dir.as_deref());
    json!({
        "saveDir": s.save_dir,
        "ask": s.ask,
        "folder": dir.to_string_lossy(),
        "folderLabel": files::display(&dir),
        "defaultFolder": files::display(&files::default_dir()),
        "dialog": files::has_dialog(),
    })
}

const UI_STATE_MAX: u64 = 64 * 1024;

fn ui_state_path(ctx: &Context) -> Result<PathBuf, RpcError> {
    let base = ctx
        .audit_path
        .as_deref()
        .and_then(|p| p.parent())
        .or_else(|| ctx.config_path.parent())
        .ok_or_else(|| RpcError::config("cannot find state directory for ui state"))?;
    Ok(base.join(format!("ui-state-{}.json", ctx.host)))
}

fn load_ui_state(path: &std::path::Path) -> Result<Value, RpcError> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({"state": {}})),
        Err(e) => return Err(RpcError::config(format!("{}: {e}", path.display()))),
    };
    if !meta.file_type().is_file() || meta.len() > UI_STATE_MAX {
        return Ok(json!({"state": {}}));
    }
    let text = std::fs::read_to_string(path)
        .map_err(|e| RpcError::config(format!("{}: {e}", path.display())))?;
    let state: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
    if !state.is_object() {
        return Ok(json!({"state": {}}));
    }
    Ok(json!({"state": state}))
}

fn save_ui_state(path: &std::path::Path, state: &Value) -> Result<(), RpcError> {
    let text = serde_json::to_string(state).map_err(|e| RpcError::params(e.to_string()))?;
    if text.len() as u64 > UI_STATE_MAX {
        return Err(RpcError::params("ui state exceeds 64 KiB"));
    }
    let dir = path
        .parent()
        .ok_or_else(|| RpcError::config("ui state path has no directory"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(|e| RpcError::config(format!("{}: {e}", dir.display())))?;
    }
    #[cfg(not(unix))]
    std::fs::create_dir_all(dir)
        .map_err(|e| RpcError::config(format!("{}: {e}", dir.display())))?;
    let tmp = dir.join(format!(".ui-state.{}.tmp", std::process::id()));
    let res = (|| -> std::io::Result<()> {
        let _ = std::fs::remove_file(&tmp);
        use std::io::Write;
        #[cfg(unix)]
        let mut f = {
            use std::os::unix::fs::OpenOptionsExt;
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)?
        };
        #[cfg(not(unix))]
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        std::fs::rename(&tmp, path)
    })();
    res.map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        RpcError::config(format!("{}: {e}", path.display()))
    })
}

fn load(ctx: &Context) -> Result<WorkConfig, RpcError> {
    config::load(&ctx.config_path).map_err(RpcError::config)
}

fn str_param<'a>(p: &'a Value, k: &str) -> Result<&'a str, RpcError> {
    p.get(k)
        .and_then(Value::as_str)
        .ok_or_else(|| RpcError::params(format!("{k} must be a string")))
}

fn tracker_reply((output, stale): (String, bool)) -> Value {
    if stale {
        json!({"output": output, "stale": true})
    } else {
        json!({"output": output})
    }
}

/// `encoding: "base64"`: a read returns its raw bytes, base64-encoded (an image upload).
fn base64_out(p: &Value) -> Result<bool, RpcError> {
    match opt_str(p, "encoding")? {
        None | Some("text") => Ok(false),
        Some("base64") => Ok(true),
        Some(e) => Err(RpcError::params(format!("unknown encoding {e}"))),
    }
}

fn opt_str<'a>(p: &'a Value, k: &str) -> Result<Option<&'a str>, RpcError> {
    match p.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(_) => Err(RpcError::params(format!("{k} must be a string"))),
    }
}

/// Change what a host may do, and record the change in the audit log. `by` is the host that
/// asked (`cli` for the `seamdeck host` command).
pub fn set_host(
    path: &std::path::Path,
    audit: Option<&std::path::Path>,
    by: &str,
    host: &str,
    write: Option<bool>,
    insight_delete: Option<bool>,
) -> Result<config::HostSettings, String> {
    if !config::is_host_id(host) {
        return Err(format!(
            "host id \"{host}\" must be lowercase letters, digits or '-'"
        ));
    }
    let mut cfg = config::load(path)?;
    let mut h = cfg.host(host);
    if write.is_none() && insight_delete.is_none() {
        return Ok(h);
    }
    if let Some(w) = write {
        h.write = w;
    }
    if let Some(d) = insight_delete {
        h.insight_delete = d;
    }
    if h == cfg.host(host) {
        return Ok(h);
    }
    cfg.hosts.insert(host.to_owned(), h);
    config::save(path, &cfg)?;
    if let Some(a) = audit {
        let line = json!({
            "at": std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_secs()),
            "by": by,
            "host": host,
            "write": h.write,
            "insightDelete": h.insight_delete,
        });
        config::append_line(a, &line.to_string())?;
    }
    Ok(h)
}

// ---- JSON-RPC envelope, shared by `serve` (socket) and `web` (HTTP) ----

pub fn error(id: Value, code: i64, kind: &str, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id,
        "error": {"code": code, "message": message, "data": {"kind": kind}}})
}

/// Maximum request size for both socket and stdio clients.
pub const MAX_LINE: usize = 8 * 1024 * 1024;

/// One private connection, with the same hello and host permissions on both transports.
pub fn serve_stream(
    mut reader: impl std::io::BufRead,
    mut out: impl std::io::Write,
    settings: &Settings,
) -> std::io::Result<()> {
    use std::io::{BufRead, Read};
    let mut host: Option<String> = None;
    loop {
        let mut line = Vec::new();
        let n = (&mut reader)
            .take(MAX_LINE as u64 + 1)
            .read_until(b'\n', &mut line)?;
        if n == 0 {
            return Ok(());
        }
        if line.len() > MAX_LINE {
            let e = error(
                Value::Null,
                -32600,
                "InvalidRequest",
                "request larger than 8 MB",
            );
            return writeln!(out, "{e}");
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        if let Some(reply) = respond(&line, &mut host, settings, "serve") {
            writeln!(out, "{reply}")?;
            out.flush()?;
        }
    }
}

/// Answer one request line. None for a notification (a request without `id`).
pub fn respond(
    line: &[u8],
    host: &mut Option<String>,
    settings: &Settings,
    transport: &'static str,
) -> Option<Value> {
    let req: Value = match serde_json::from_slice(line) {
        Ok(v) => v,
        Err(e) => return Some(error(Value::Null, -32700, "ParseError", &e.to_string())),
    };
    let Value::Object(o) = &req else {
        let m = "a request is one JSON object (batches are not supported)";
        return Some(error(Value::Null, -32600, "InvalidRequest", m));
    };
    let id = o.get("id").cloned();
    let reply_id = id.clone().unwrap_or(Value::Null);
    let method = match (o.get("jsonrpc"), o.get("method")) {
        (Some(Value::String(v)), Some(Value::String(m))) if v == "2.0" => m.as_str(),
        _ => {
            let m = "a request needs \"jsonrpc\": \"2.0\" and a method";
            return Some(error(reply_id, -32600, "InvalidRequest", m));
        }
    };
    let empty = json!({});
    let params = match o.get("params") {
        None | Some(Value::Null) => &empty,
        Some(p @ Value::Object(_)) => p,
        Some(_) => {
            return Some(error(
                reply_id,
                -32602,
                "InvalidParams",
                "params must be an object",
            ));
        }
    };
    let result = match (method, host.as_deref()) {
        ("hello", None) => hello(params, host, settings, transport),
        ("hello", Some(_)) => Err(RpcError {
            code: -32600,
            kind: "InvalidRequest",
            message: "hello was already sent on this connection".into(),
        }),
        (_, None) => Err(RpcError {
            code: -32000,
            kind: "HelloRequired",
            message: "send hello {host} first".into(),
        }),
        (m, Some(h)) => dispatch(&context(h, settings, transport), m, params),
    };
    let id = id?;
    Some(match result {
        Ok(v) => json!({"jsonrpc": "2.0", "id": id, "result": v}),
        Err(e) => json!({"jsonrpc": "2.0", "id": id, "error": e.to_json()}),
    })
}

fn context(host: &str, s: &Settings, transport: &'static str) -> Context {
    Context {
        host: host.to_owned(),
        config_path: s.config_path.clone(),
        audit_path: s.audit_path.clone(),
        transport,
    }
}

fn hello(
    params: &Value,
    host: &mut Option<String>,
    s: &Settings,
    transport: &'static str,
) -> Result<Value, RpcError> {
    let h = params.get("host").and_then(Value::as_str).unwrap_or("");
    if let Some(req) = params.get("requires") {
        let req = req.as_str().ok_or_else(|| RpcError {
            code: -32602,
            kind: "InvalidParams",
            message: "requires must be a string like \">=1.0 <2\"".into(),
        })?;
        check_requires(req)?;
    }
    let pong = dispatch(&context(h, s, transport), "ping", &json!({}))?;
    *host = Some(h.to_owned());
    Ok(pong)
}

#[cfg(test)]
mod files_rpc {
    use super::*;

    fn ctx(dir: &std::path::Path) -> Context {
        Context {
            host: "codex".into(),
            config_path: dir.join("work.json"),
            audit_path: None,
            transport: "call",
        }
    }

    #[test]
    fn explicit_v2_project_scan_finds_git_roots_not_old_topics() {
        let tmp = tempfile::tempdir().unwrap();
        let child = tmp.path().join("suite/module");
        let topic = child.join("docs/insights/login");
        std::fs::create_dir_all(&topic).unwrap();
        std::fs::write(topic.join("insight.json"), "{}").unwrap();
        let project = tmp.path().join("suite/v2-module");
        std::fs::create_dir_all(project.join(".git")).unwrap();
        let result = dispatch(
            &ctx(tmp.path()),
            "insight.projects",
            &json!({"project": tmp.path()}),
        )
        .unwrap();
        assert_eq!(result, json!({"roots": [project], "partial": false}));
    }

    #[test]
    fn download_folder_is_set_used_and_never_overwritten() {
        let t = tempfile::tempdir().unwrap();
        let out = t.path().join("out");
        std::fs::create_dir(&out).unwrap();
        let c = ctx(t.path());
        let st = dispatch(&c, "files.get", &json!({})).unwrap();
        assert_eq!(st["ask"], true, "asks by default");
        assert_eq!(st["saveDir"], Value::Null);

        let bad = dispatch(&c, "files.set", &json!({"saveDir": "relative/dir"})).unwrap_err();
        assert!(bad.message.contains("not a folder"), "{}", bad.message);
        let st = dispatch(
            &c,
            "files.set",
            &json!({"saveDir": out.to_string_lossy(), "ask": false}),
        )
        .unwrap();
        assert_eq!(st["ask"], false);
        assert_eq!(st["folder"], out.to_string_lossy().as_ref());

        let data = B64.encode(b"png");
        let a = dispatch(
            &c,
            "files.save",
            &json!({"name": "../../x/image.png", "data": data}),
        )
        .unwrap();
        assert_eq!(a["saved"], true);
        assert_eq!(a["asked"], false);
        assert_eq!(a["name"], "image.png");
        let b = dispatch(
            &c,
            "files.save",
            &json!({"name": "image.png", "data": data}),
        )
        .unwrap();
        assert_eq!(b["name"], "image (1).png");
        assert_eq!(std::fs::read(out.join("image.png")).unwrap(), b"png");

        assert!(dispatch(&c, "files.save", &json!({"name": "a", "data": "%%"})).is_err());
        // Back to the OS folder; the setting survives other config edits.
        let st = dispatch(&c, "files.set", &json!({"saveDir": null})).unwrap();
        assert_eq!(st["saveDir"], Value::Null);
        assert_eq!(st["ask"], false);
        dispatch(
            &c,
            "work.config.set",
            &json!({"connections": [], "views": []}),
        )
        .unwrap();
        assert_eq!(dispatch(&c, "files.get", &json!({})).unwrap()["ask"], false);
    }
}

#[cfg(test)]
mod clipboard_rpc {
    use super::*;

    #[test]
    fn os_copy_needs_text_and_is_a_listed_method() {
        let t = tempfile::tempdir().unwrap();
        let c = Context {
            host: "antigravity".into(),
            config_path: t.path().join("work.json"),
            audit_path: None,
            transport: "call",
        };
        assert!(METHODS.contains(&"os.copy"));
        let e = dispatch(&c, "os.copy", &json!({})).unwrap_err();
        assert!(e.message.contains("text"), "{}", e.message);
        let big = "a".repeat(crate::clipboard::MAX_BYTES + 1);
        let e = dispatch(&c, "os.copy", &json!({ "text": big })).unwrap_err();
        assert!(e.message.contains("KB"), "{}", e.message);
    }
}
