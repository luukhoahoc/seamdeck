//! `seamdeck web`: the web host. Serves the UI bundle and one JSON-RPC endpoint on loopback, so a
//! browser tab can use the same core as every other host (P1 exit runs on this adapter).
//!
//! A browser is not the user: any page the user visits can send requests to `127.0.0.1`. So:
//! - it binds `127.0.0.1` only;
//! - `POST /rpc` needs `Authorization: Bearer <token>`; the token is random per run and reaches the
//!   page only through the URL fragment the user opens (fragments are never sent to a server);
//! - the `Host` header must be this loopback address (DNS rebinding), and a present `Origin` must
//!   be this origin (CSRF);
//! - static files come from one directory, no `..`, no dot files, no symlinks; pages get a strict
//!   Content-Security-Policy.
//!
//! The host id of every call is `web`; what it may do comes from `work.json` like any host.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use crate::rpc::{self, Settings};

pub const HOST_ID: &str = "web";
const MAX_HEAD: usize = 16 * 1024;
const MAX_BODY: usize = 8 * 1024 * 1024;
/// Scripts only from the bundle, and no frames. Inline styles stay allowed for `style` attributes.
const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; \
                   connect-src 'self'; font-src 'self'; base-uri 'none'; \
                   form-action 'none'; frame-ancestors 'none'";

pub struct Web {
    listener: TcpListener,
    port: u16,
    token: String,
    ui_dir: PathBuf,
}

/// Bind `127.0.0.1:<port>` (0 = any free port) and make a fresh token.
pub fn bind(port: u16, ui_dir: &Path) -> Result<Web, String> {
    let index = ui_dir.join("index.html");
    if !fs::symlink_metadata(&index).is_ok_and(|m| m.is_file()) {
        return Err(format!(
            "{}: no UI bundle here (build it with `pnpm -C ui build`)",
            ui_dir.display()
        ));
    }
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
        .map_err(|e| format!("127.0.0.1:{port}: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).map_err(|e| format!("no randomness for the token: {e}"))?;
    let token = raw.iter().map(|b| format!("{b:02x}")).collect();
    Ok(Web {
        listener,
        port,
        token,
        ui_dir: ui_dir.to_path_buf(),
    })
}

impl Web {
    pub fn port(&self) -> u16 {
        self.port
    }

    /// What the user opens. The token rides in the fragment, never in a request line.
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/#token={}", self.port, self.token)
    }

    pub fn run(self, settings: Settings) -> Result<(), String> {
        let shared = Arc::new((self.port, self.token, self.ui_dir, settings));
        for stream in self.listener.incoming() {
            let Ok(stream) = stream else { continue };
            let shared = Arc::clone(&shared);
            thread::spawn(move || {
                let (port, token, ui, settings) = &*shared;
                let _ = serve_one(stream, *port, token, ui, settings);
            });
        }
        Ok(())
    }
}

struct Request {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

fn read_request(stream: &TcpStream) -> Result<Request, (u16, &'static str)> {
    let mut r = BufReader::new(stream);
    let mut head = Vec::new();
    loop {
        let mut line = Vec::new();
        let n = (&mut r)
            .take((MAX_HEAD - head.len().min(MAX_HEAD)) as u64 + 1)
            .read_until(b'\n', &mut line)
            .map_err(|_| (400, "bad request"))?;
        if n == 0 || head.len() + line.len() > MAX_HEAD {
            return Err((431, "request head too large"));
        }
        if line == b"\r\n" || line == b"\n" {
            break;
        }
        head.extend_from_slice(&line);
    }
    let head = String::from_utf8(head).map_err(|_| (400, "bad request"))?;
    let mut lines = head.lines();
    let mut first = lines.next().unwrap_or("").split(' ');
    let (method, path) = (
        first.next().unwrap_or("").to_owned(),
        first.next().unwrap_or("").to_owned(),
    );
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_owned(), v.trim().to_owned()))
        .collect();
    let mut req = Request {
        method,
        path,
        headers,
        body: Vec::new(),
    };
    if req.header("transfer-encoding").is_some() {
        return Err((411, "send Content-Length, not chunked"));
    }
    let len: usize = match req.header("content-length") {
        None => 0,
        Some(v) => v.parse().map_err(|_| (400, "bad Content-Length"))?,
    };
    if len > MAX_BODY {
        return Err((413, "body larger than 8 MB"));
    }
    req.body.resize(len, 0);
    r.read_exact(&mut req.body)
        .map_err(|_| (400, "body shorter than Content-Length"))?;
    Ok(req)
}

fn respond(
    mut s: &TcpStream,
    status: u16,
    ctype: &str,
    body: &[u8],
    csp: bool,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        411 => "Length Required",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        431 => "Request Header Fields Too Large",
        _ => "Error",
    };
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n\
         Cross-Origin-Resource-Policy: same-origin\r\nConnection: close\r\n",
        body.len()
    );
    if csp {
        head.push_str(&format!("Content-Security-Policy: {CSP}\r\n"));
    }
    head.push_str("\r\n");
    s.write_all(head.as_bytes())?;
    s.write_all(body)?;
    s.flush()
}

fn text(s: &TcpStream, status: u16, msg: &str) -> std::io::Result<()> {
    respond(
        s,
        status,
        "text/plain; charset=utf-8",
        msg.as_bytes(),
        false,
    )
}

/// Equal-time comparison so the token cannot be guessed byte by byte from timing.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

fn serve_one(
    stream: TcpStream,
    port: u16,
    token: &str,
    ui: &Path,
    settings: &Settings,
) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    let req = match read_request(&stream) {
        Ok(r) => r,
        Err((code, msg)) => return text(&stream, code, msg),
    };
    let ours = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
    if !req
        .header("host")
        .is_some_and(|h| ours.iter().any(|o| o == h))
    {
        return text(&stream, 403, "wrong Host header");
    }
    let path = req.path.split(['?', '#']).next().unwrap_or("");
    match (req.method.as_str(), path) {
        ("POST", "/rpc") => {
            if let Some(o) = req.header("origin")
                && !ours.iter().any(|h| o == format!("http://{h}"))
            {
                return text(&stream, 403, "cross-origin request refused");
            }
            let auth = req
                .header("authorization")
                .and_then(|v| v.strip_prefix("Bearer "));
            if !auth.is_some_and(|t| same(t, token)) {
                return text(
                    &stream,
                    401,
                    "missing or wrong token: open the URL seamdeck web printed",
                );
            }
            if !req
                .header("content-type")
                .is_some_and(|c| c.starts_with("application/json"))
            {
                return text(&stream, 415, "Content-Type must be application/json");
            }
            let mut host = Some(HOST_ID.to_owned());
            match rpc::respond(&req.body, &mut host, settings, "web") {
                Some(v) => respond(
                    &stream,
                    200,
                    "application/json",
                    v.to_string().as_bytes(),
                    false,
                ),
                None => respond(&stream, 204, "text/plain", b"", false),
            }
        }
        (_, "/rpc") => text(&stream, 405, "POST only"),
        ("GET" | "HEAD", p) => match static_file(ui, p) {
            Some((bytes, ctype)) => {
                let body = if req.method == "HEAD" {
                    &[][..]
                } else {
                    &bytes[..]
                };
                respond(&stream, 200, ctype, body, ctype.starts_with("text/html"))
            }
            None => text(&stream, 404, "not found"),
        },
        _ => text(&stream, 405, "method not allowed"),
    }
}

fn content_type(name: &str) -> Option<&'static str> {
    Some(match name.rsplit_once('.')?.1 {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "woff2" => "font/woff2",
        _ => return None,
    })
}

/// A file of the bundle directory: plain names only, every component real, known type.
fn static_file(ui: &Path, url_path: &str) -> Option<(Vec<u8>, &'static str)> {
    let rel = if url_path == "/" {
        "index.html"
    } else {
        url_path.strip_prefix('/')?
    };
    let parts: Vec<&str> = rel.split('/').collect();
    let plain = |p: &&str| {
        !p.is_empty()
            && !p.starts_with('.')
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
    };
    if !parts.iter().all(plain) {
        return None;
    }
    let ctype = content_type(parts.last()?)?;
    let mut cur = ui.to_path_buf();
    for (i, p) in parts.iter().enumerate() {
        cur.push(p);
        let m = fs::symlink_metadata(&cur).ok()?;
        let ok = if i + 1 == parts.len() {
            m.is_file()
        } else {
            m.is_dir()
        };
        if !ok {
            return None;
        }
    }
    Some((fs::read(&cur).ok()?, ctype))
}
