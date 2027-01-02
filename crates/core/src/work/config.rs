//! `work.json` (R2, entities in spec 4.2, lifecycle in 4.7): saved connections, views and the
//! capabilities of each host. It never holds a secret: a token connection only names the
//! environment variable that holds its token (BR-X03).
//!
//! Capabilities (`hosts`) are not part of `work.config.set`: they change through their own
//! command, which appends every change to the audit log (BR-W02).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::guard::{Access, check_host, is_env_name};

pub const VERSION: u32 = 1;
const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Gitlab,
    Github,
    Linear,
}

/// How a connection reaches its tracker: the signed-in `glab`/`gh`, or an API token.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Via {
    Cli,
    Token,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(optional_fields)]
pub struct Connection {
    pub id: String,
    pub name: String,
    pub platform: Platform,
    pub via: Via,
    /// Empty: the platform's public host.
    #[serde(default)]
    pub host: String,
    /// Name of the environment variable holding the token (`via: token` only).
    #[serde(default)]
    pub token_env: String,
}

impl Connection {
    /// The host (with port, if any) its API requests go to. A token only ever travels there.
    pub fn api_host(&self) -> &str {
        match (self.platform, self.host.as_str()) {
            (Platform::Linear, _) => "api.linear.app",
            (Platform::Gitlab, "") => "gitlab.com",
            (Platform::Github, "") => "api.github.com",
            (_, h) => h,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ViewKind {
    Issues,
    Mrs,
    Pipelines,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    #[default]
    Project,
    Group,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(optional_fields)]
pub struct View {
    pub id: String,
    pub conn_id: String,
    pub name: String,
    pub kind: ViewKind,
    /// GitLab project/group path or id, GitHub `owner/name`.
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub scope: Scope,
    /// issues: mine | team | all; mrs: mine | review | team | all.
    #[serde(default)]
    pub who: String,
    /// The team's usernames, comma or space separated.
    #[serde(default)]
    pub members: String,
    /// Board columns: label names in order (BR-W07).
    #[serde(default)]
    pub columns: String,
    /// Linear team key.
    #[serde(default)]
    pub team: String,
    /// Pipelines of one ref only.
    #[serde(default)]
    pub branch: String,
}

/// What one host may do. Everything off by default (D4, least privilege).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(optional_fields)]
pub struct HostSettings {
    #[serde(default)]
    pub write: bool,
    /// Retired. Files written by 0.10 and older still carry it, and unknown keys are refused.
    #[serde(default, skip_serializing)]
    #[ts(skip)]
    pub insight_delete: bool,
}

/// Where "Download" saves on this machine (BR-X13).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(optional_fields)]
pub struct FileSettings {
    /// Absolute folder; absent means the OS downloads folder. The save dialog starts here and
    /// sets it to the folder the user picked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save_dir: Option<String>,
    /// Open the save dialog on every download; off saves straight to `save_dir`.
    #[serde(default = "yes")]
    pub ask: bool,
}

fn yes() -> bool {
    true
}

impl Default for FileSettings {
    fn default() -> Self {
        FileSettings {
            save_dir: None,
            ask: true,
        }
    }
}

impl FileSettings {
    fn is_default(&self) -> bool {
        *self == FileSettings::default()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(optional_fields)]
pub struct WorkConfig {
    pub version: u32,
    #[serde(default)]
    pub connections: Vec<Connection>,
    #[serde(default)]
    pub views: Vec<View>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<String>,
    #[serde(default)]
    pub hosts: BTreeMap<String, HostSettings>,
    #[serde(default, skip_serializing_if = "FileSettings::is_default")]
    pub files: FileSettings,
}

impl Default for WorkConfig {
    fn default() -> Self {
        WorkConfig {
            version: VERSION,
            connections: Vec::new(),
            views: Vec::new(),
            active: None,
            hosts: BTreeMap::new(),
            files: FileSettings::default(),
        }
    }
}

impl WorkConfig {
    pub fn host(&self, id: &str) -> HostSettings {
        self.hosts.get(id).copied().unwrap_or_default()
    }

    pub fn access(&self, host: &str) -> Access {
        if self.host(host).write {
            Access::Write
        } else {
            Access::ReadOnly
        }
    }

    /// Every problem, as sentences the settings form can show.
    pub fn problems(&self) -> Vec<String> {
        let mut out = Vec::new();
        if self.version != VERSION {
            out.push(format!(
                "work.json version {} is not supported (this seamdeck reads {VERSION})",
                self.version
            ));
        }
        let mut ids = HashSet::new();
        for c in &self.connections {
            if !ids.insert(c.id.as_str()) {
                out.push(format!("connection id \"{}\" is used twice", c.id));
            }
            out.extend(connection_problems(c));
        }
        let mut vids = HashSet::new();
        for v in &self.views {
            if !vids.insert(v.id.as_str()) {
                out.push(format!("view id \"{}\" is used twice", v.id));
            }
            let conn = self.connections.iter().find(|c| c.id == v.conn_id);
            out.extend(view_problems(v, conn));
        }
        if let Some(a) = &self.active
            && !self.views.iter().any(|v| &v.id == a)
        {
            out.push(format!("active view \"{a}\" does not exist"));
        }
        if let Some(d) = &self.files.save_dir
            && !std::path::Path::new(d).is_absolute()
        {
            out.push(format!("download folder \"{d}\" must be an absolute path"));
        }
        for h in self.hosts.keys() {
            if !is_host_id(h) {
                out.push(format!(
                    "host id \"{h}\" must be lowercase letters, digits or '-'"
                ));
            }
        }
        out
    }
}

pub fn is_host_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 32
        && s.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn is_slug(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

pub fn connection_problems(c: &Connection) -> Vec<String> {
    let mut out = Vec::new();
    let who = format!("connection \"{}\"", c.name);
    if c.id.trim().is_empty() {
        out.push(format!("{who}: missing id"));
    }
    if c.name.trim().is_empty() {
        out.push("a connection needs a name".into());
    }
    if !c.host.is_empty() && check_host(&c.host).is_err() {
        out.push(format!(
            "{who}: host must be a host name like gitlab.example.com"
        ));
    }
    match c.via {
        Via::Token if !is_env_name(&c.token_env) => out.push(format!(
            "{who}: name the environment variable that holds the token, e.g. GITLAB_TOKEN"
        )),
        Via::Cli if !c.token_env.is_empty() => {
            out.push(format!("{who}: a CLI connection has no token variable"));
        }
        Via::Cli if c.platform == Platform::Linear => {
            out.push(format!("{who}: Linear has no CLI, use a token"));
        }
        _ => {}
    }
    out
}

pub fn view_problems(v: &View, conn: Option<&Connection>) -> Vec<String> {
    let mut out = Vec::new();
    let who = format!("view \"{}\"", v.name);
    if v.name.trim().is_empty() {
        out.push("a view needs a name".into());
    }
    let Some(conn) = conn else {
        out.push(format!("{who}: choose a connection"));
        return out;
    };
    if conn.platform == Platform::Linear && v.kind != ViewKind::Issues {
        out.push(format!(
            "{who}: Linear has issues only (merge requests and pipelines: GitLab or GitHub)"
        ));
    }
    if conn.platform != Platform::Gitlab && v.scope == Scope::Group {
        out.push(format!("{who}: only GitLab views can cover a whole group"));
    }
    match conn.platform {
        Platform::Linear if v.team.trim().is_empty() => {
            out.push(format!("{who}: Linear team key, e.g. ENG"));
        }
        Platform::Linear => {}
        Platform::Github => {
            let ok = v
                .project
                .split_once('/')
                .is_some_and(|(o, n)| is_slug(o) && is_slug(n));
            if !ok {
                out.push(format!("{who}: repository must be owner/name"));
            }
        }
        Platform::Gitlab if v.project.trim().is_empty() => {
            out.push(format!("{who}: GitLab project or group path"));
        }
        Platform::Gitlab => {}
    }
    // BR-W04: GitLab lists pipelines per project.
    if v.kind == ViewKind::Pipelines && v.scope == Scope::Group {
        out.push(format!(
            "{who}: pipelines need one project (GitLab lists them per project)"
        ));
    }
    let members = members(&v.members);
    if v.who == "team" && members.is_empty() {
        out.push(format!("{who}: list the team's usernames"));
    }
    // Linear members are display names; GitLab and GitHub ones are usernames.
    if conn.platform != Platform::Linear && members.iter().any(|u| !is_slug(u)) {
        out.push(format!(
            "{who}: usernames are letters, digits, '.', '_' or '-'"
        ));
    }
    out
}

pub fn members(s: &str) -> Vec<&str> {
    s.split([',', ' ', '\n', '\t'])
        .filter(|u| !u.is_empty())
        .collect()
}

/// `$XDG_CONFIG_HOME/seamdeck/work.json`, else `~/.config/…`; `%APPDATA%\seamdeck\` on Windows.
pub fn default_path() -> Option<PathBuf> {
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
    }?;
    Some(base.join("seamdeck").join("work.json"))
}

/// `$XDG_STATE_HOME/seamdeck/audit.log`, else `~/.local/state/…`; `%LOCALAPPDATA%` on Windows.
pub fn default_audit_path() -> Option<PathBuf> {
    let base = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
    } else {
        std::env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/state")))
    }?;
    Some(base.join("seamdeck").join("audit.log"))
}

/// Append one line to a user-only file (created 0600; a symlink is refused).
pub fn append_line(path: &Path, line: &str) -> Result<(), String> {
    let dir = path.parent().ok_or("log path has no directory")?;
    create_private_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    if let Ok(m) = fs::symlink_metadata(path)
        && !m.file_type().is_file()
    {
        return Err(format!(
            "{}: not a regular file (symlinks are refused)",
            path.display()
        ));
    }
    let mut o = fs::OpenOptions::new();
    o.append(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let mut f = o
        .open(path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    writeln!(f, "{line}").map_err(|e| format!("{}: {e}", path.display()))
}

/// The last `n` lines of a log written by [`append_line`], oldest first. Missing file: none.
pub fn read_last_lines(path: &Path, n: usize) -> Result<Vec<String>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    if !meta.file_type().is_file() {
        return Err(format!(
            "{}: not a regular file (symlinks are refused)",
            path.display()
        ));
    }
    let text = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    Ok(lines[lines.len().saturating_sub(n)..]
        .iter()
        .map(|s| (*s).to_owned())
        .collect())
}

#[derive(PartialEq, Eq)]
struct FileStamp {
    len: u64,
    #[cfg(unix)]
    ino: u64,
    #[cfg(unix)]
    mtime: i64,
    #[cfg(unix)]
    mtime_nsec: i64,
    #[cfg(unix)]
    ctime: i64,
    #[cfg(unix)]
    ctime_nsec: i64,
    #[cfg(not(unix))]
    modified: Option<std::time::SystemTime>,
}

impl FileStamp {
    fn of(m: &fs::Metadata) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Self {
                len: m.len(),
                ino: m.ino(),
                mtime: m.mtime(),
                mtime_nsec: m.mtime_nsec(),
                ctime: m.ctime(),
                ctime_nsec: m.ctime_nsec(),
            }
        }
        #[cfg(not(unix))]
        Self {
            len: m.len(),
            modified: m.modified().ok(),
        }
    }
}

static CONFIG_CACHE: LazyLock<Mutex<HashMap<PathBuf, (FileStamp, WorkConfig)>>> =
    LazyLock::new(Mutex::default);

/// Read `work.json`; a missing file is an empty config. Stat-cached in memory so frequent RPCs
/// (`ping`, `work.cli`, `work.http`) avoid re-parsing when the file has not changed.
pub fn load(path: &Path) -> Result<WorkConfig, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if let Ok(mut cache) = CONFIG_CACHE.lock() {
                cache.remove(path);
            }
            return Ok(WorkConfig::default());
        }
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    if !meta.file_type().is_file() {
        return Err(format!(
            "{}: not a regular file (symlinks are refused)",
            path.display()
        ));
    }
    if meta.len() > MAX_BYTES {
        return Err(format!("{}: larger than 1 MB", path.display()));
    }
    let stamp = FileStamp::of(&meta);
    if let Ok(cache) = CONFIG_CACHE.lock()
        && let Some((cached_stamp, cfg)) = cache.get(path)
        && cached_stamp == &stamp
    {
        return Ok(cfg.clone());
    }
    let text = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let de = &mut serde_json::Deserializer::from_str(&text);
    let cfg: WorkConfig = serde_path_to_error::deserialize(de)
        .map_err(|e| format!("{}: {} at {}", path.display(), e.inner(), e.path()))?;
    let p = cfg.problems();
    if !p.is_empty() {
        return Err(format!("{}: {}", path.display(), p.join("; ")));
    }
    if let Ok(mut cache) = CONFIG_CACHE.lock() {
        if cache.len() >= 16 && !cache.contains_key(path) {
            cache.clear();
        }
        cache.insert(path.to_path_buf(), (stamp, cfg.clone()));
    }
    Ok(cfg)
}

/// Write `work.json` atomically (temp file + rename), readable by the user only.
pub fn save(path: &Path, cfg: &WorkConfig) -> Result<(), String> {
    let p = cfg.problems();
    if !p.is_empty() {
        return Err(p.join("; "));
    }
    let dir = path.parent().ok_or("work.json path has no directory")?;
    create_private_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    if let Ok(m) = fs::symlink_metadata(path)
        && !m.file_type().is_file()
    {
        return Err(format!(
            "{}: not a regular file (symlinks are refused)",
            path.display()
        ));
    }
    let mut text = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    text.push('\n');
    let tmp = dir.join(format!(".work.json.{}.tmp", std::process::id()));
    let write = || -> std::io::Result<()> {
        let _ = fs::remove_file(&tmp); // left by a crash; create_new below never follows a link
        let mut f = private_file(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        fs::rename(&tmp, path)
    };
    let res = write().map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("{}: {e}", path.display())
    });
    if res.is_ok()
        && let Ok(mut cache) = CONFIG_CACHE.lock()
    {
        cache.remove(path);
    }
    res
}

#[cfg(unix)]
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
}

#[cfg(not(unix))]
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)
}

#[cfg(unix)]
fn private_file(p: &Path) -> std::io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(p)
}

#[cfg(not(unix))]
fn private_file(p: &Path) -> std::io::Result<fs::File> {
    fs::OpenOptions::new().write(true).create_new(true).open(p)
}

/// Build a config from the views a host kept before seamdeck (omp `omp.work.connections`,
/// `omp.work.views`, `omp.work.active`; AC-W07). Only known fields are copied, so nothing else
/// that sat in localStorage can reach `work.json`. Entries that do not validate are dropped and
/// reported. `views` not being an array is the oldest shape: one issues view per connection.
pub fn import_legacy(conns: &Value, views: &Value, active: &Value) -> (WorkConfig, Vec<String>) {
    let s = |v: &Value, k: &str| {
        v.get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned()
    };
    let mut notes = Vec::new();
    let mut cfg = WorkConfig::default();
    let raw_conns = conns.as_array().cloned().unwrap_or_default();

    for c in &raw_conns {
        let platform = match s(c, "platform").as_str() {
            "gitlab" => Platform::Gitlab,
            "github" => Platform::Github,
            "linear" => Platform::Linear,
            other => {
                notes.push(format!(
                    "skipped connection \"{}\": platform \"{other}\"",
                    s(c, "name")
                ));
                continue;
            }
        };
        let via = if s(c, "via") == "cli" {
            Via::Cli
        } else {
            Via::Token
        };
        let conn = Connection {
            id: s(c, "id"),
            name: s(c, "name"),
            platform,
            via,
            host: s(c, "host"),
            token_env: if via == Via::Token {
                s(c, "tokenEnv")
            } else {
                String::new()
            },
        };
        let p = connection_problems(&conn);
        if p.is_empty() && !cfg.connections.iter().any(|x| x.id == conn.id) {
            cfg.connections.push(conn);
        } else {
            notes.push(format!(
                "skipped connection \"{}\": {}",
                conn.name,
                p.join("; ")
            ));
        }
    }

    let legacy_views: Vec<Value> = match views.as_array() {
        Some(v) => v.clone(),
        None => raw_conns
            .iter()
            .map(|c| {
                serde_json::json!({
                    "id": format!("v{}", s(c, "id")), "connId": s(c, "id"), "name": s(c, "name"),
                    "kind": "issues", "project": s(c, "project"), "team": s(c, "team"),
                    "columns": s(c, "columns"), "scope": s(c, "scope"),
                    "who": if c.get("mine").and_then(Value::as_bool) == Some(true) { "mine" } else { "all" },
                })
            })
            .collect(),
    };
    for v in &legacy_views {
        let kind = match s(v, "kind").as_str() {
            "issues" | "" => ViewKind::Issues,
            "mrs" => ViewKind::Mrs,
            "pipelines" => ViewKind::Pipelines,
            other => {
                notes.push(format!(
                    "skipped view \"{}\": kind \"{other}\"",
                    s(v, "name")
                ));
                continue;
            }
        };
        let view = View {
            id: s(v, "id"),
            conn_id: s(v, "connId"),
            name: s(v, "name"),
            kind,
            project: s(v, "project"),
            scope: if s(v, "scope") == "group" {
                Scope::Group
            } else {
                Scope::Project
            },
            who: s(v, "who"),
            members: s(v, "members"),
            columns: s(v, "columns"),
            team: s(v, "team"),
            branch: s(v, "branch"),
        };
        let conn = cfg.connections.iter().find(|c| c.id == view.conn_id);
        let mut p = view_problems(&view, conn);
        if view.id.is_empty() || cfg.views.iter().any(|x| x.id == view.id) {
            p.push("missing or repeated id".into());
        }
        if p.is_empty() {
            cfg.views.push(view);
        } else {
            notes.push(format!("skipped view \"{}\": {}", view.name, p.join("; ")));
        }
    }
    let active = active.as_str().unwrap_or("");
    if cfg.views.iter().any(|v| v.id == active) {
        cfg.active = Some(active.to_owned());
    }
    (cfg, notes)
}
