//! Run a checked request: `glab api` / `gh api` as argv without a shell (BR-W03), or one HTTP
//! request with the token read from the environment at request time (BR-X03).

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use super::WorkError;
use super::config::WorkConfig;
use super::guard::{self, Access, Auth, HttpRequest};
use super::list_cache::{self, Key};

/// A tracker reply larger than this is refused rather than half-parsed.
pub const OUTPUT_LIMIT: usize = 4 * 1024 * 1024;
const ERROR_LIMIT: usize = 1024;
pub const TIMEOUT: Duration = Duration::from_secs(30);

/// Run one `glab api …` / `gh api …` call. `stdin` is the body of a `--input -` call.
pub fn run_cli(
    tool: &str,
    args: &[String],
    stdin: Option<&str>,
    access: Access,
) -> Result<String, WorkError> {
    cli_list(tool, args, stdin, access, None).map(|r| r.0)
}

pub(crate) fn cli_list(
    tool: &str,
    args: &[String],
    stdin: Option<&str>,
    access: Access,
    mode: Option<&str>,
) -> Result<(String, bool), WorkError> {
    let call = guard::check_cli(tool, args, access)?;
    list_cache::request(
        mode.filter(|_| stdin.is_none()),
        call.writes,
        || Key::Cli(tool.into(), args.to_vec()),
        || run_checked(tool, args, stdin, &call).map(|b| String::from_utf8_lossy(&b).into_owned()),
    )
}

/// The raw bytes of a read (an upload behind the tracker's sign-in, shown as an image).
pub fn run_cli_bytes(tool: &str, args: &[String], access: Access) -> Result<Vec<u8>, WorkError> {
    let call = guard::check_cli(tool, args, access)?;
    if call.writes {
        return Err(WorkError::Invalid("only a read may return bytes".into()));
    }
    run_checked(tool, args, None, &call)
}

pub(super) fn run_checked(
    tool: &str,
    args: &[String],
    stdin: Option<&str>,
    call: &guard::CliCall,
) -> Result<Vec<u8>, WorkError> {
    if stdin.is_some() != call.stdin_body {
        return Err(WorkError::Invalid(
            "a request body needs `--input -`, and `--input -` needs a body".into(),
        ));
    }
    let exe = find_program(tool).ok_or_else(|| {
        WorkError::Failed(format!(
            "{tool} not found on PATH. Install it and sign in ({tool} auth login)."
        ))
    })?;
    let mut child = Command::new(exe)
        .args(args)
        .env("NO_COLOR", "1")
        .env("GLAB_NO_PROMPT", "1")
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| WorkError::Failed(format!("could not start {tool}: {e}")))?;

    if let (Some(body), Some(mut pipe)) = (stdin, child.stdin.take()) {
        let body = body.to_owned();
        thread::spawn(move || {
            let _ = pipe.write_all(body.as_bytes());
        });
    }
    let out = child.stdout.take().map(|p| reader(p, OUTPUT_LIMIT + 1));
    let err = child.stderr.take().map(|p| reader(p, 16 * 1024));

    let deadline = Instant::now() + TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(WorkError::Failed(format!("{tool} request timed out")));
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(WorkError::Failed(format!("{tool}: {e}"))),
        }
    };
    let out = out.and_then(|h| h.join().ok()).unwrap_or_default();
    let err = err.and_then(|h| h.join().ok()).unwrap_or_default();
    if out.len() > OUTPUT_LIMIT {
        return Err(WorkError::Failed(format!(
            "{tool} output exceeded its size limit"
        )));
    }
    if !status.success() {
        let err = String::from_utf8_lossy(&err);
        let text = String::from_utf8_lossy(&out);
        let msg = if err.trim().is_empty() {
            text.trim()
        } else {
            err.trim()
        };
        return Err(WorkError::Failed(format!(
            "{tool} failed: {}",
            clip(msg, ERROR_LIMIT)
        )));
    }
    Ok(out)
}

fn reader<R: Read + Send + 'static>(pipe: R, limit: usize) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut buf = Vec::new();
        let mut pipe = pipe;
        let _ = pipe.by_ref().take(limit as u64).read_to_end(&mut buf);
        // keep draining so the child never blocks on a full pipe
        let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        buf
    })
}

/// Whether `name` is installed where seamdeck looks for it.
pub fn on_path(name: &str) -> bool {
    find_program(name).is_some()
}

/// First match of `name` in the absolute directories of `PATH`.
pub(super) fn find_program(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let names: Vec<OsString> = if cfg!(windows) {
        vec![format!("{name}.exe").into(), name.into()]
    } else {
        vec![name.into()]
    };
    std::env::split_paths(&path)
        .filter(|d| d.is_absolute())
        .flat_map(|d| names.iter().map(move |n| d.join(n)))
        .find(|p| p.is_file())
}

pub(super) fn clip(s: &str, max: usize) -> &str {
    match s.char_indices().nth(max) {
        Some((i, _)) => &s[..i],
        None => s,
    }
}

/// Send one HTTP request for a token connection. The reply body is returned as text; the token
/// never appears in it, in an error or in a log.
pub fn run_http(
    req: &HttpRequest,
    access: Access,
    config: &WorkConfig,
) -> Result<String, WorkError> {
    http_list(req, access, config, None).map(|r| r.0)
}

pub(crate) fn http_list(
    req: &HttpRequest,
    access: Access,
    config: &WorkConfig,
    mode: Option<&str>,
) -> Result<(String, bool), WorkError> {
    let writes = guard::check_http(req, access, config)?;
    let token = read_token(&req.token_env)?;
    list_cache::request(
        mode,
        writes,
        || Key::Http(req.clone()),
        || send(req, &token).map(|b| String::from_utf8_lossy(&b).into_owned()),
    )
}

/// The token in `env`, read at request time; never returned to a caller (BR-X03).
pub(super) fn read_token(env: &str) -> Result<String, WorkError> {
    std::env::var(env)
        .ok()
        .map(|t| t.trim().to_owned())
        .filter(|t| !t.is_empty())
        .ok_or_else(|| WorkError::Failed(format!("{env} is not set in seamdeck's environment")))
}

/// The raw bytes of a GET for a token connection (an upload shown as an image).
pub fn run_http_bytes(
    req: &HttpRequest,
    access: Access,
    config: &WorkConfig,
) -> Result<Vec<u8>, WorkError> {
    if !req.method.eq_ignore_ascii_case("GET") || req.body.is_some() {
        return Err(WorkError::Invalid("only a read may return bytes".into()));
    }
    guard::check_http(req, access, config)?;
    let token = read_token(&req.token_env)?;
    send(req, &token)
}

pub(super) fn agent() -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let tls = TlsConfig::builder()
        .provider(TlsProvider::Rustls)
        .root_certs(RootCerts::PlatformVerifier)
        .build();
    ureq::Agent::config_builder()
        .tls_config(tls)
        // a redirect could carry the token to another host
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(TIMEOUT))
        .user_agent(concat!("seamdeck/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

fn send(req: &HttpRequest, token: &str) -> Result<Vec<u8>, WorkError> {
    let (name, value) = match req.auth {
        Auth::Bearer => ("Authorization", format!("Bearer {token}")),
        Auth::PrivateToken => ("PRIVATE-TOKEN", token.to_owned()),
        Auth::Plain => ("Authorization", token.to_owned()),
    };
    let agent = agent();
    let url = req.url.as_str();
    let body = req.body.as_deref();
    let fail = |e: ureq::Error| WorkError::Failed(format!("request failed: {e}"));
    let res = match req.method.to_ascii_uppercase().as_str() {
        "GET" => agent
            .get(url)
            .header(name, &value)
            .header("Accept", "application/json")
            .call(),
        "DELETE" => agent
            .delete(url)
            .header(name, &value)
            .header("Accept", "application/json")
            .call(),
        m => {
            let b = match m {
                "POST" => agent.post(url),
                "PUT" => agent.put(url),
                _ => agent.patch(url),
            };
            b.header(name, &value)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .send(body.unwrap_or(""))
        }
    };
    let mut res = res.map_err(fail)?;
    let status = res.status().as_u16();
    let bytes = res
        .body_mut()
        .with_config()
        .limit(OUTPUT_LIMIT as u64 + 1)
        .read_to_vec()
        .map_err(fail)?;
    if bytes.len() > OUTPUT_LIMIT {
        return Err(WorkError::Failed("reply exceeded its size limit".into()));
    }
    match status {
        200..=299 => Ok(bytes),
        300..=399 => Err(WorkError::Failed(format!(
            "HTTP {status}: redirects are not followed (the token stays on the named host)"
        ))),
        _ => Err(WorkError::Failed(format!(
            "HTTP {status}: {}",
            clip(&String::from_utf8_lossy(&bytes).replace(token, "***"), 600)
        ))),
    }
}
