//! `seamdeck init` and `seamdeck map`: the repo's source base for Insight, and a code map people
//! and agents read instead of crawling the tree (spec 07).
//!
//! `init` scans the files git knows (tracked and untracked, minus ignored), sorts each into
//! source / test / docs / config / generated / asset, finds modules by their manifest, and writes
//! two files under `docs/insights/`:
//!
//! - `base.json`: the source base, for tools. `purpose` of a module and `ignore` are the user's:
//!   a run keeps them, so they are edited there.
//! - `MAP.md`: the same as a page for people.
//!
//! `map` prints the base in other shapes (compact text for an agent's context, a tree, Markdown,
//! JSON) or one module in detail. Nothing here reaches the network, and a run on an unchanged
//! repo writes the same bytes (no timestamps), so `init --check` can run in CI.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use globset::{Glob, GlobSet, GlobSetBuilder};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::repo::list_files;
use crate::scan::{DEFAULT_ROOT, INSIGHT_FILE, MAX_FILE_BYTES};

pub const BASE_FILE: &str = "base.json";
pub const MAP_FILE: &str = "MAP.md";
/// Above this many files the scan stops counting lines (names are still sorted).
const LINE_COUNT_LIMIT: usize = 50_000;
// ── The source base ───────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Base {
    pub version: u32,
    /// Repo folder name: a label only.
    pub name: String,
    /// Where each kind of file lives, as path prefixes ending in `/` (or a single file).
    pub roots: Roots,
    /// The user's: globs or path prefixes left out of every scan (`legacy/`, `**/*.gen.ts`).
    pub ignore: Vec<String>,
    pub totals: Totals,
    pub modules: Vec<Module>,
    pub docs: Vec<Doc>,
    pub topics: Vec<TopicRef>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Roots {
    pub source: Vec<String>,
    pub tests: Vec<String>,
    pub docs: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Totals {
    pub files: u32,
    pub source: u32,
    pub tests: u32,
    pub docs: u32,
    /// Lines of source and test files.
    pub lines: u64,
    /// Language → source and test files and lines, most lines first.
    pub languages: Vec<LangCount>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LangCount {
    pub language: String,
    pub files: u32,
    pub lines: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Module {
    /// Folder from the repo root, `.` for the root.
    pub path: String,
    pub name: String,
    /// The manifest that makes it a module (`Cargo.toml`, `package.json`, ...); absent for the
    /// root when it has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manifest: Option<String>,
    /// One line on what it is for. Filled from the manifest or README once; yours to edit after.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    pub language: String,
    pub files: u32,
    pub tests: u32,
    pub lines: u64,
    /// Where reading starts, from the repo root.
    pub entry: Vec<String>,
    /// Other modules of this repo it depends on, by path.
    pub deps: Vec<String>,
    /// Its biggest folders, from the repo root, with their source and test files.
    pub dirs: Vec<DirCount>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DirCount {
    pub path: String,
    pub files: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Doc {
    pub path: String,
    pub title: String,
    /// readme, agents, spec, decision, plan, guide, changelog, other.
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TopicRef {
    pub dir: String,
    pub topic: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal: Option<String>,
}

// ── Classifying files ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    Source,
    Test,
    Docs,
    Config,
    Generated,
    Asset,
    Other,
}

fn ext(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.rsplit_once('.') {
        Some((stem, e)) if !stem.is_empty() => e.to_ascii_lowercase(),
        _ => String::new(),
    }
}

fn language(path: &str) -> Option<&'static str> {
    Some(match ext(path).as_str() {
        "rs" => "rust",
        "ts" | "tsx" | "mts" | "cts" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "py" | "pyi" => "python",
        "go" => "go",
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "swift" => "swift",
        "c" | "h" => "c",
        "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" => "cpp",
        "cs" => "csharp",
        "rb" => "ruby",
        "php" => "php",
        "scala" => "scala",
        "dart" => "dart",
        "ex" | "exs" => "elixir",
        "erl" => "erlang",
        "hs" => "haskell",
        "lua" => "lua",
        "sh" | "bash" | "zsh" | "fish" => "shell",
        "ps1" => "powershell",
        "sql" => "sql",
        "vue" => "vue",
        "svelte" => "svelte",
        "css" | "scss" | "sass" | "less" => "css",
        "html" | "htm" => "html",
        "zig" => "zig",
        "ml" | "mli" => "ocaml",
        "clj" | "cljs" => "clojure",
        "r" => "r",
        "proto" => "protobuf",
        "graphql" | "gql" => "graphql",
        "tf" => "terraform",
        "nix" => "nix",
        _ => return None,
    })
}

const LOCKFILES: [&str; 10] = [
    "Cargo.lock",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lockb",
    "poetry.lock",
    "uv.lock",
    "go.sum",
    "composer.lock",
    "Gemfile.lock",
];

fn is_test(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    let dirs = &path[..path.len() - name.len()];
    dirs.split('/').any(|d| {
        matches!(
            d,
            "test" | "tests" | "__tests__" | "spec" | "specs" | "e2e" | "testdata" | "fixtures"
        )
    }) || name.contains(".test.")
        || name.contains(".spec.")
        || name.ends_with("_test.go")
        || name.ends_with("_test.rs")
        || (name.starts_with("test_") && name.ends_with(".py"))
}

fn classify(path: &str) -> Kind {
    let name = path.rsplit('/').next().unwrap_or(path);
    let e = ext(path);
    if LOCKFILES.contains(&name)
        || name.ends_with(".min.js")
        || name.ends_with(".min.css")
        || e == "map"
        || e == "snap"
        || name.ends_with(".pb.go")
        || name.ends_with("_pb2.py")
        || path
            .split('/')
            .any(|d| d == "generated" || d == "__generated__")
    {
        return Kind::Generated;
    }
    if matches!(e.as_str(), "md" | "mdx" | "rst" | "adoc") {
        return Kind::Docs;
    }
    // Code inside the docs folder (wireframes, examples) is documentation, not the product.
    if language(path).is_some() && (path.starts_with("docs/") || path.starts_with("doc/")) {
        return Kind::Docs;
    }
    if language(path).is_some() {
        return if is_test(path) {
            Kind::Test
        } else {
            Kind::Source
        };
    }
    if matches!(
        e.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "svg"
            | "webp"
            | "ico"
            | "pdf"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
            | "mp4"
            | "mp3"
            | "wav"
            | "zip"
            | "gz"
    ) {
        return Kind::Asset;
    }
    if matches!(
        e.as_str(),
        "json"
            | "jsonc"
            | "yaml"
            | "yml"
            | "toml"
            | "ini"
            | "cfg"
            | "conf"
            | "xml"
            | "env"
            | "properties"
            | "gradle"
    ) || matches!(
        name,
        "Dockerfile" | "Makefile" | "Justfile" | ".gitignore" | ".editorconfig"
    ) {
        return Kind::Config;
    }
    Kind::Other
}

fn read_head(path: &Path, max: u64) -> String {
    let Ok(f) = fs::File::open(path) else {
        return String::new();
    };
    let mut buf = Vec::new();
    let _ = f.take(max).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

/// A file that says so in its first lines (`@generated`, "generated by", "DO NOT EDIT").
fn generated_header(path: &Path) -> bool {
    let head = read_head(path, 400).to_ascii_lowercase();
    head.contains("@generated") || head.contains("generated by") || head.contains("do not edit")
}

fn count_lines(path: &Path) -> u64 {
    match fs::metadata(path) {
        Ok(m) if m.len() <= MAX_FILE_BYTES => fs::read(path)
            .map(|b| {
                let n = b.iter().filter(|&&c| c == b'\n').count() as u64;
                n + u64::from(!b.is_empty() && b.last() != Some(&b'\n'))
            })
            .unwrap_or(0),
        _ => 0,
    }
}

fn ignore_set(globs: &[String]) -> GlobSet {
    let mut b = GlobSetBuilder::new();
    for g in globs {
        let g = g.trim();
        if g.is_empty() {
            continue;
        }
        // "legacy/" or "legacy" means the folder and everything in it.
        let pat = if g.ends_with('/') {
            format!("{g}**")
        } else if !g.contains(['*', '?', '[']) {
            format!("{{{g},{g}/**}}")
        } else {
            g.to_owned()
        };
        if let Ok(glob) = Glob::new(&pat) {
            b.add(glob);
        }
    }
    b.build().unwrap_or_else(|_| GlobSet::empty())
}

// ── Manifests ─────────────────────────────────────────────────────────────

const MANIFESTS: [&str; 15] = [
    "Cargo.toml",
    "package.json",
    "pyproject.toml",
    "setup.py",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "composer.json",
    "Gemfile",
    "pubspec.yaml",
    "mix.exs",
    "Package.swift",
    "deno.json",
    "CMakeLists.txt",
];

struct Manifest {
    file: String,
    name: Option<String>,
    description: Option<String>,
    deps: Vec<String>,
    entry: Vec<String>,
}

/// `key = "value"` inside `[section]` of a TOML file (enough for names and descriptions).
fn toml_value(text: &str, section: &str, key: &str) -> Option<String> {
    let mut inside = false;
    for line in text.lines() {
        let l = line.trim();
        if l.starts_with('[') {
            inside = l == format!("[{section}]");
            continue;
        }
        if inside
            && let Some(rest) = l.strip_prefix(key)
            && let Some(v) = rest.trim_start().strip_prefix('=')
        {
            let v = v.trim();
            if let Some(s) = v.strip_prefix('"').and_then(|s| s.split('"').next()) {
                return Some(s.to_owned());
            }
        }
    }
    None
}

/// Dependency names of a Cargo.toml: keys of every `[*dependencies]` table and
/// `[dependencies.name]` headers.
fn cargo_deps(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut inside = false;
    for line in text.lines() {
        let l = line.trim();
        if l.starts_with('[') {
            let h = l.trim_matches(['[', ']']);
            inside = h.ends_with("dependencies");
            if let Some((t, name)) = h.rsplit_once('.')
                && t.ends_with("dependencies")
            {
                out.push(name.trim_matches('"').to_owned());
            }
            continue;
        }
        if inside
            && let Some((k, _)) = l.split_once('=')
            && !l.starts_with('#')
        {
            let k = k.trim().trim_matches('"');
            out.push(k.split('.').next().unwrap_or(k).to_owned());
        }
    }
    out
}

fn read_manifest(root: &Path, dir: &str, file: &str) -> Manifest {
    let rel = if dir == "." {
        file.to_owned()
    } else {
        format!("{dir}/{file}")
    };
    let text = read_head(&root.join(&rel), 256 * 1024);
    let mut m = Manifest {
        file: file.to_owned(),
        name: None,
        description: None,
        deps: Vec::new(),
        entry: Vec::new(),
    };
    match file {
        "Cargo.toml" => {
            m.name = toml_value(&text, "package", "name");
            m.description = toml_value(&text, "package", "description");
            m.deps = cargo_deps(&text);
        }
        "package.json" | "composer.json" | "deno.json" => {
            if let Ok(v) = serde_json::from_str::<Value>(&text) {
                m.name = v["name"].as_str().map(str::to_owned);
                m.description = v["description"].as_str().map(str::to_owned);
                for k in [
                    "dependencies",
                    "devDependencies",
                    "peerDependencies",
                    "require",
                ] {
                    if let Some(o) = v[k].as_object() {
                        m.deps.extend(o.keys().cloned());
                    }
                }
                if let Some(s) = v["main"].as_str() {
                    m.entry.push(s.trim_start_matches("./").to_owned());
                }
                match &v["bin"] {
                    Value::String(s) => m.entry.push(s.trim_start_matches("./").to_owned()),
                    Value::Object(o) => m.entry.extend(
                        o.values()
                            .filter_map(Value::as_str)
                            .map(|s| s.trim_start_matches("./").to_owned()),
                    ),
                    _ => {}
                }
            }
        }
        "pyproject.toml" => {
            m.name = toml_value(&text, "project", "name")
                .or_else(|| toml_value(&text, "tool.poetry", "name"));
            m.description = toml_value(&text, "project", "description")
                .or_else(|| toml_value(&text, "tool.poetry", "description"));
        }
        "go.mod" => {
            m.name = text.lines().find_map(|l| {
                l.trim()
                    .strip_prefix("module ")
                    .map(|s| s.trim().to_owned())
            });
            m.deps = text
                .lines()
                .map(str::trim)
                .filter_map(|l| l.strip_prefix("require ").or(Some(l)))
                .filter_map(|l| l.split_whitespace().next())
                .filter(|s| s.contains('/') || s.contains('.'))
                .map(str::to_owned)
                .collect();
        }
        _ => {}
    }
    m
}

/// A Cargo.toml without `[package]` is a workspace root, not a module.
fn is_module_manifest(root: &Path, path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    if name == "Cargo.toml" {
        return read_head(&root.join(path), 256 * 1024)
            .lines()
            .any(|l| l.trim() == "[package]");
    }
    MANIFESTS.contains(&name) || name.ends_with(".csproj")
}

/// First sentence of the first paragraph of a README that is not a heading, badge or HTML.
fn readme_purpose(text: &str) -> Option<String> {
    let mut para = String::new();
    for line in text.lines() {
        let l = line.trim();
        if l.is_empty() {
            if !para.is_empty() {
                break;
            }
            continue;
        }
        if l.starts_with('#')
            || l.starts_with('<')
            || l.starts_with("[!")
            || l.starts_with("![")
            || l.starts_with("---")
            || l.starts_with("```")
        {
            if !para.is_empty() {
                break;
            }
            continue;
        }
        if !para.is_empty() {
            para.push(' ');
        }
        para.push_str(l);
    }
    let first = para.split_inclusive(". ").next().unwrap_or(&para).trim();
    (!first.is_empty()).then(|| clip(first, 200))
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_owned();
    }
    let mut out: String = s.chars().take(max - 1).collect();
    out.push('…');
    out
}

// ── Docs ──────────────────────────────────────────────────────────────────

fn doc_kind(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    if matches!(
        name,
        "agents.md" | "claude.md" | "gemini.md" | "copilot-instructions.md" | "skill.md"
    ) {
        "agents"
    } else if name.starts_with("readme") {
        "readme"
    } else if name.starts_with("changelog") || name.starts_with("history") {
        "changelog"
    } else if lower.contains("/adr") || lower.contains("decision") || name.starts_with("adr-") {
        "decision"
    } else if [
        "spec",
        "rfc",
        "design",
        "prd",
        "requirement",
        "architecture",
    ]
    .iter()
    .any(|w| lower.contains(w))
    {
        "spec"
    } else if lower.contains("plan") || lower.contains("roadmap") {
        "plan"
    } else if lower.starts_with("docs/")
        || name.starts_with("contributing")
        || lower.contains("guide")
    {
        "guide"
    } else {
        "other"
    }
}

fn doc_title(text: &str, path: &str) -> String {
    let mut lines = text.lines();
    // YAML front matter: `title:` wins.
    if text.starts_with("---") {
        lines.next();
        for l in lines.by_ref() {
            if l.trim() == "---" {
                break;
            }
            if let Some(t) = l.strip_prefix("title:") {
                return clip(t.trim().trim_matches(['"', '\'']), 120);
            }
        }
    }
    for l in lines {
        let l = l.trim();
        if let Some(h) = l.strip_prefix("# ") {
            return clip(h.trim(), 120);
        }
        if let Some(h) = l.strip_prefix("= ") {
            return clip(h.trim(), 120);
        }
    }
    path.rsplit('/').next().unwrap_or(path).to_owned()
}

const DOC_ORDER: [&str; 8] = [
    "agents",
    "readme",
    "spec",
    "decision",
    "plan",
    "guide",
    "changelog",
    "other",
];

// ── The scan ──────────────────────────────────────────────────────────────

struct FileInfo {
    path: String,
    kind: Kind,
    lang: Option<&'static str>,
    lines: u64,
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or(".", |(d, _)| d)
}

fn under(path: &str, dir: &str) -> bool {
    dir == "." || path.starts_with(&format!("{dir}/"))
}

/// The prefix of `path` one level below `dir`: `crates/core/src/x.rs` in `crates/core` → `crates/core/src`.
fn child_dir(path: &str, dir: &str) -> Option<String> {
    let rest = if dir == "." {
        path
    } else {
        path.strip_prefix(&format!("{dir}/"))?
    };
    let (first, _) = rest.split_once('/')?;
    Some(if dir == "." {
        first.to_owned()
    } else {
        format!("{dir}/{first}")
    })
}

/// Scan `root` with the user's `ignore` globs and `purposes` kept from an earlier base.
pub fn scan(root: &Path, previous: Option<&Base>) -> Base {
    scan_inner(root, previous, true)
}

/// Live code map, without consulting or including legacy Insight files.
pub fn scan_current(root: &Path) -> Base {
    scan_inner(root, None, false)
}

fn scan_inner(root: &Path, previous: Option<&Base>, legacy: bool) -> Base {
    let ignore: Vec<String> = previous.map(|b| b.ignore.clone()).unwrap_or_default();
    let skip = ignore_set(&ignore);
    let own = [
        format!("{DEFAULT_ROOT}/{BASE_FILE}"),
        format!("{DEFAULT_ROOT}/{MAP_FILE}"),
    ];
    let paths: Vec<String> = list_files(root)
        .into_iter()
        .filter(|p| {
            !skip.is_match(p) && !own.contains(p) && (legacy || !p.starts_with("docs/insights/"))
        })
        .collect();
    let count_ok = paths.len() <= LINE_COUNT_LIMIT;
    let files: Vec<FileInfo> = paths
        .iter()
        .map(|p| {
            let mut kind = classify(p);
            if matches!(kind, Kind::Source | Kind::Test) && generated_header(&root.join(p)) {
                kind = Kind::Generated;
            }
            let code = matches!(kind, Kind::Source | Kind::Test);
            FileInfo {
                path: p.clone(),
                kind,
                lang: if code { language(p) } else { None },
                lines: if code && count_ok {
                    count_lines(&root.join(p))
                } else {
                    0
                },
            }
        })
        .collect();

    // Modules: folders with a manifest. The root is one too when it owns code without one.
    let mut module_dirs: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for f in &files {
        if is_module_manifest(root, &f.path) {
            let name = f.path.rsplit('/').next().unwrap_or(&f.path).to_owned();
            module_dirs
                .entry(parent(&f.path).to_owned())
                .or_default()
                .push(name);
        }
    }
    // Deepest module owns a file.
    let owner = |path: &str| -> String {
        module_dirs
            .keys()
            .filter(|d| under(path, d))
            .max_by_key(|d| if *d == "." { 0 } else { d.len() + 1 })
            .cloned()
            .unwrap_or_else(|| ".".to_owned())
    };
    let mut owned: BTreeMap<String, Vec<&FileInfo>> = BTreeMap::new();
    for f in files
        .iter()
        .filter(|f| matches!(f.kind, Kind::Source | Kind::Test))
    {
        owned.entry(owner(&f.path)).or_default().push(f);
    }
    if owned.contains_key(".") {
        module_dirs.entry(".".to_owned()).or_default();
    }

    let prev_purpose = |path: &str| -> Option<String> {
        previous?
            .modules
            .iter()
            .find(|m| m.path == path)?
            .purpose
            .clone()
    };
    let present: BTreeSet<&str> = paths.iter().map(String::as_str).collect();
    let repo_name = root
        .file_name()
        .map_or_else(|| "repo".to_owned(), |n| n.to_string_lossy().into_owned());

    let mut manifests: BTreeMap<String, Manifest> = BTreeMap::new();
    for (dir, names) in &module_dirs {
        // One manifest per module: the first of MANIFESTS order (Cargo.toml before package.json).
        let pick = MANIFESTS
            .iter()
            .find(|m| names.iter().any(|n| n == *m))
            .map(|s| (*s).to_owned())
            .or_else(|| names.first().cloned());
        if let Some(file) = pick {
            manifests.insert(dir.clone(), read_manifest(root, dir, &file));
        }
    }
    let name_to_dir: BTreeMap<String, String> = manifests
        .iter()
        .filter_map(|(d, m)| m.name.clone().map(|n| (n, d.clone())))
        .collect();

    let mut modules = Vec::new();
    for dir in module_dirs.keys() {
        let mine = owned.get(dir).map(Vec::as_slice).unwrap_or_default();
        let m = manifests.get(dir);
        let rel = |p: &str| {
            if dir == "." {
                p.to_owned()
            } else {
                format!("{dir}/{p}")
            }
        };

        let mut langs: BTreeMap<&str, u64> = BTreeMap::new();
        for f in mine {
            if let Some(l) = f.lang {
                *langs.entry(l).or_default() += f.lines.max(1);
            }
        }
        let language = langs
            .iter()
            .max_by_key(|(l, n)| (**n, std::cmp::Reverse(**l)))
            .map_or_else(|| "-".to_owned(), |(l, _)| (*l).to_owned());

        let mut entry: Vec<String> = m
            .map(|m| m.entry.iter().map(|e| rel(e)).collect())
            .unwrap_or_default();
        for c in [
            "src/main.rs",
            "src/lib.rs",
            "main.go",
            "src/main.ts",
            "src/main.tsx",
            "src/index.ts",
            "src/index.tsx",
            "src/index.js",
            "index.ts",
            "index.js",
            "src/App.tsx",
            "app/page.tsx",
            "main.py",
            "app.py",
            "manage.py",
            "__main__.py",
            "Program.cs",
            "lib/main.dart",
        ] {
            entry.push(rel(c));
        }
        for f in mine {
            let tail = if dir == "." {
                f.path.as_str()
            } else {
                &f.path[dir.len() + 1..]
            };
            let parts: Vec<&str> = tail.split('/').collect();
            let is_entry = (parts.len() == 3 && parts[0] == "cmd" && parts[2] == "main.go")
                || (parts.len() == 3 && parts[0] == "src" && parts[1] == "bin")
                || (parts.len() == 2 && parts[1] == "__main__.py")
                // Several bundles in one package: src/<target>/main.tsx and the like.
                || (parts.len() <= 3
                    && parts[0] == "src"
                    && matches!(
                        *parts.last().unwrap_or(&""),
                        "main.ts" | "main.tsx" | "main.js" | "main.rs" | "main.py" | "main.go"
                    ));
            if is_entry {
                entry.push(f.path.clone());
            }
        }
        let mut seen = BTreeSet::new();
        entry.retain(|e| present.contains(e.as_str()) && seen.insert(e.clone()));
        entry.truncate(8);

        let mut dirs: BTreeMap<String, u32> = BTreeMap::new();
        for f in mine {
            if let Some(c) = child_dir(&f.path, dir) {
                *dirs.entry(c).or_default() += 1;
            }
        }
        let mut dirs: Vec<DirCount> = dirs
            .into_iter()
            .map(|(path, files)| DirCount { path, files })
            .collect();
        dirs.sort_by(|a, b| b.files.cmp(&a.files).then_with(|| a.path.cmp(&b.path)));
        dirs.truncate(12);

        let deps: Vec<String> = m
            .map(|m| {
                let mut d: BTreeSet<String> = BTreeSet::new();
                for dep in &m.deps {
                    if let Some(target) = name_to_dir.get(dep) {
                        d.insert(target.clone());
                    } else if m.file == "go.mod" {
                        // Go: a require on another module path of this repo.
                        for (n, t) in &name_to_dir {
                            if dep == n {
                                d.insert(t.clone());
                            }
                        }
                    }
                }
                d.remove(dir);
                d.into_iter().collect()
            })
            .unwrap_or_default();

        let purpose = prev_purpose(dir).or_else(|| {
            m.and_then(|m| m.description.clone())
                .filter(|s| !s.trim().is_empty())
                .map(|s| clip(s.trim(), 200))
                .or_else(|| {
                    ["README.md", "readme.md", "README"]
                        .iter()
                        .map(|r| rel(r))
                        .find(|r| present.contains(r.as_str()))
                        .and_then(|r| readme_purpose(&read_head(&root.join(r), 64 * 1024)))
                })
        });

        modules.push(Module {
            path: dir.clone(),
            name: m.and_then(|m| m.name.clone()).unwrap_or_else(|| {
                if dir == "." {
                    repo_name.clone()
                } else {
                    dir.rsplit('/').next().unwrap_or(dir).to_owned()
                }
            }),
            manifest: m.map(|m| m.file.clone()),
            purpose,
            language,
            files: mine.len() as u32,
            tests: mine.iter().filter(|f| f.kind == Kind::Test).count() as u32,
            lines: mine.iter().map(|f| f.lines).sum(),
            entry,
            deps,
            dirs,
        });
    }
    // Biggest first; the root (often only scripts) last among equals.
    modules.retain(|m| m.files > 0 || m.manifest.is_some());
    modules.sort_by(|a, b| {
        b.lines
            .cmp(&a.lines)
            .then_with(|| b.files.cmp(&a.files))
            .then_with(|| a.path.cmp(&b.path))
    });

    // Docs, minus Insight's own topic files.
    let insight_prefix = format!("{DEFAULT_ROOT}/");
    let mut docs: Vec<Doc> = files
        .iter()
        .filter(|f| {
            f.kind == Kind::Docs
                && !f.path.starts_with(&insight_prefix)
                && matches!(ext(&f.path).as_str(), "md" | "mdx" | "rst" | "adoc")
        })
        .map(|f| {
            let text = read_head(&root.join(&f.path), 16 * 1024);
            Doc {
                path: f.path.clone(),
                title: doc_title(&text, &f.path),
                kind: doc_kind(&f.path).to_owned(),
            }
        })
        .collect();
    docs.sort_by(|a, b| {
        let ra = DOC_ORDER.iter().position(|k| *k == a.kind);
        let rb = DOC_ORDER.iter().position(|k| *k == b.kind);
        ra.cmp(&rb)
            .then_with(|| {
                a.path
                    .matches('/')
                    .count()
                    .cmp(&b.path.matches('/').count())
            })
            .then_with(|| a.path.cmp(&b.path))
    });

    let topics = if legacy {
        topics(root, &paths)
    } else {
        Vec::new()
    };

    let mut langs: BTreeMap<&str, (u32, u64)> = BTreeMap::new();
    for f in &files {
        if let Some(l) = f.lang {
            let e = langs.entry(l).or_default();
            e.0 += 1;
            e.1 += f.lines;
        }
    }
    let mut languages: Vec<LangCount> = langs
        .into_iter()
        .map(|(l, (files, lines))| LangCount {
            language: l.to_owned(),
            files,
            lines,
        })
        .collect();
    languages.sort_by(|a, b| {
        b.lines
            .cmp(&a.lines)
            .then_with(|| b.files.cmp(&a.files))
            .then_with(|| a.language.cmp(&b.language))
    });

    let n = |k: Kind| files.iter().filter(|f| f.kind == k).count() as u32;
    Base {
        version: 1,
        name: repo_name,
        roots: Roots {
            source: roots_of(&files, Kind::Source),
            tests: roots_of(&files, Kind::Test),
            docs: roots_of(
                &files
                    .iter()
                    .filter(|f| !f.path.starts_with(&insight_prefix))
                    .map(|f| FileInfo {
                        path: f.path.clone(),
                        kind: f.kind,
                        lang: f.lang,
                        lines: 0,
                    })
                    .collect::<Vec<_>>(),
                Kind::Docs,
            ),
        },
        ignore,
        totals: Totals {
            files: files.len() as u32,
            source: n(Kind::Source),
            tests: n(Kind::Test),
            docs: n(Kind::Docs),
            lines: files.iter().map(|f| f.lines).sum(),
            languages,
        },
        modules,
        docs,
        topics,
    }
}

/// Folders that hold files of `kind`. Source and test roots look at code only (a README in a
/// code folder does not split it); docs roots are the root's doc files and top folders that are
/// mostly docs (a README deep in the code is in the docs list, not a root).
fn roots_of(files: &[FileInfo], kind: Kind) -> Vec<String> {
    if kind == Kind::Docs {
        let mut out: Vec<String> = files
            .iter()
            .filter(|f| f.kind == Kind::Docs && !f.path.contains('/'))
            .map(|f| f.path.clone())
            .collect();
        let mut tops: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
        for f in files
            .iter()
            .filter(|f| matches!(f.kind, Kind::Source | Kind::Test | Kind::Docs))
        {
            if let Some((top, _)) = f.path.split_once('/') {
                let e = tops.entry(top).or_default();
                e.1 += 1;
                if f.kind == Kind::Docs {
                    e.0 += 1;
                }
            }
        }
        out.extend(
            tops.into_iter()
                .filter(|(_, (d, all))| d * 2 >= *all)
                .map(|(t, _)| format!("{t}/")),
        );
        out.sort();
        return out;
    }
    let code: Vec<&FileInfo> = files
        .iter()
        .filter(|f| matches!(f.kind, Kind::Source | Kind::Test))
        .collect();
    let mut out = Vec::new();
    roots_in(&code, "", 0, kind, &mut out);
    out.sort();
    out
}

/// A folder whose code and docs files are all `kind` is a root; a mixed one is split into its
/// subfolders, three levels at most, where `kind` then needs at least half of the files.
fn roots_in(files: &[&FileInfo], prefix: &str, depth: usize, kind: Kind, out: &mut Vec<String>) {
    let mut by_child: BTreeMap<&str, Vec<&FileInfo>> = BTreeMap::new();
    for f in files {
        if let Some((child, _)) = f.path[prefix.len()..].split_once('/') {
            by_child.entry(child).or_default().push(f);
        }
    }
    for (child, fs) in by_child {
        let mine = fs.iter().filter(|f| f.kind == kind).count();
        let dir = format!("{prefix}{child}/");
        if mine == 0 {
            continue;
        } else if mine == fs.len() {
            out.push(dir);
        } else if depth < 2 {
            roots_in(&fs, &dir, depth + 1, kind, out);
        } else if mine * 2 >= fs.len() {
            out.push(dir);
        }
    }
}

fn topics(root: &Path, paths: &[String]) -> Vec<TopicRef> {
    let prefix = format!("{DEFAULT_ROOT}/");
    let mut out: Vec<TopicRef> = paths
        .iter()
        .filter_map(|p| {
            let rest = p.strip_prefix(&prefix)?;
            let (dir, file) = rest.split_once('/')?;
            (file == INSIGHT_FILE).then_some((dir, p))
        })
        .filter_map(|(dir, p)| {
            let v: Value = serde_json::from_str(&read_head(&root.join(p), MAX_FILE_BYTES)).ok()?;
            Some(TopicRef {
                dir: dir.to_owned(),
                topic: v["topic"].as_str()?.to_owned(),
                goal: v["brief"]["goal"]
                    .as_str()
                    .map(|g| clip(g.lines().next().unwrap_or(g).trim(), 160)),
            })
        })
        .collect();
    out.sort_by(|a, b| a.dir.cmp(&b.dir));
    out
}

// ── Reading and writing ───────────────────────────────────────────────────

pub fn base_path(root: &Path) -> PathBuf {
    root.join(DEFAULT_ROOT).join(BASE_FILE)
}

pub fn load(root: &Path) -> Result<Option<Base>, String> {
    let p = base_path(root);
    match fs::read_to_string(&p) {
        Ok(text) => serde_json::from_str(&text)
            .map(Some)
            .map_err(|e| format!("{}: {e}", p.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", p.display())),
    }
}

pub fn to_json(base: &Base) -> String {
    let mut s = serde_json::to_string_pretty(base).expect("base serializes");
    s.push('\n');
    s
}

/// What `init --check` compares: the shape of the repo, not counts that move with every edit.
fn shape(b: &Base) -> Value {
    // Modules are listed biggest first; which is bigger is not a change of shape.
    let mut modules: Vec<&Module> = b.modules.iter().collect();
    modules.sort_by(|a, b| a.path.cmp(&b.path));
    serde_json::json!({
        "roots": b.roots,
        "ignore": b.ignore,
        "modules": modules.iter().map(|m| serde_json::json!([m.path, m.name, m.manifest, m.purpose, m.entry, m.deps])).collect::<Vec<_>>(),
        "docs": b.docs,
        "topics": b.topics.iter().map(|t| [&t.dir, &t.topic]).collect::<Vec<_>>(),
    })
}

/// One run of `init`. `write: false` only reports.
pub struct InitReport {
    pub base: Base,
    /// Files written (or that would be), from the repo root.
    pub written: Vec<String>,
    /// Whether the files on disk already matched.
    pub unchanged: bool,
    /// For `--check`: the shape on disk matches a fresh scan.
    pub shape_ok: bool,
}

pub fn init(root: &Path, write: bool) -> Result<InitReport, String> {
    let previous = load(root)?;
    let base = scan(root, previous.as_ref());
    let json = to_json(&base);
    let md = render_markdown(&base);
    let dir = root.join(DEFAULT_ROOT);
    let targets = [(BASE_FILE, json), (MAP_FILE, md)];
    let unchanged = targets
        .iter()
        .all(|(f, text)| fs::read_to_string(dir.join(f)).is_ok_and(|old| &old == text));
    let shape_ok = previous.as_ref().is_some_and(|p| shape(p) == shape(&base));
    let mut written = Vec::new();
    for (f, text) in &targets {
        let rel = format!("{DEFAULT_ROOT}/{f}");
        if fs::read_to_string(dir.join(f)).is_ok_and(|old| &old == text) {
            continue;
        }
        if write {
            fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            fs::write(dir.join(f), text).map_err(|e| format!("{rel}: {e}"))?;
        }
        written.push(rel);
    }
    Ok(InitReport {
        base,
        written,
        unchanged,
        shape_ok,
    })
}

// ── Shapes ────────────────────────────────────────────────────────────────

fn kilo(n: u64) -> String {
    if n >= 10_000 {
        format!("{}k", n / 1000)
    } else if n >= 1000 {
        format!("{:.1}k", n as f64 / 1000.0)
    } else {
        n.to_string()
    }
}

fn lang_line(b: &Base) -> String {
    let total: u64 = b
        .totals
        .languages
        .iter()
        .map(|l| l.lines)
        .sum::<u64>()
        .max(1);
    b.totals
        .languages
        .iter()
        .map(|l| (l, (l.lines * 100 + total / 2) / total))
        .filter(|(_, pct)| *pct > 0)
        .take(5)
        .map(|(l, pct)| format!("{} {pct}%", l.language))
        .collect::<Vec<_>>()
        .join(", ")
}

/// For an agent's context: a few hundred tokens instead of a directory crawl.
pub fn render_compact(b: &Base) -> String {
    let mut s = format!(
        "repo {} · {} source + {} test files, {} lines · {}\n",
        b.name,
        b.totals.source,
        b.totals.tests,
        kilo(b.totals.lines),
        lang_line(b)
    );
    s.push_str(&format!(
        "roots: src {} | tests {} | docs {}\n",
        or_dash(&b.roots.source),
        or_dash(&b.roots.tests),
        or_dash(&b.roots.docs)
    ));
    s.push_str("modules (path [lang] files/lines: purpose · entry · deps):\n");
    for m in &b.modules {
        s.push_str(&format!(
            "- {} [{}] {}/{}",
            m.path,
            m.language,
            m.files,
            kilo(m.lines)
        ));
        if let Some(p) = &m.purpose {
            s.push_str(&format!(": {p}"));
        }
        if !m.entry.is_empty() {
            s.push_str(&format!(" · entry {}", m.entry.join(", ")));
        }
        if !m.deps.is_empty() {
            s.push_str(&format!(" · deps {}", m.deps.join(", ")));
        }
        s.push('\n');
    }
    let key_docs: Vec<&Doc> = b
        .docs
        .iter()
        .filter(|d| d.kind != "other" && d.kind != "changelog")
        .take(25)
        .collect();
    if !key_docs.is_empty() {
        s.push_str("docs (kind path: title):\n");
        for d in key_docs {
            s.push_str(&format!("- {} {}: {}\n", d.kind, d.path, d.title));
        }
        let rest = b.docs.len()
            - b.docs
                .iter()
                .filter(|d| d.kind != "other" && d.kind != "changelog")
                .take(25)
                .count();
        if rest > 0 {
            s.push_str(&format!("- …{rest} more in {}/{BASE_FILE}\n", DEFAULT_ROOT));
        }
    }
    if !b.topics.is_empty() {
        s.push_str("insight topics:\n");
        for t in &b.topics {
            s.push_str(&format!(
                "- {} {}{}\n",
                t.topic,
                t.dir,
                t.goal
                    .as_deref()
                    .map(|g| format!(": {g}"))
                    .unwrap_or_default()
            ));
        }
    }
    s.push_str("more: `seamdeck map --module <path>` for one module's folders and files.\n");
    s
}

fn or_dash(v: &[String]) -> String {
    if v.is_empty() {
        "-".to_owned()
    } else {
        v.join(" ")
    }
}

/// Folders of the whole repo (or one module) with their code files, `depth` levels deep.
pub fn render_tree(root: &Path, b: &Base, module: Option<&str>, depth: usize) -> String {
    let skip = ignore_set(&b.ignore);
    let base_dir = module.unwrap_or(".");
    let mut counts: BTreeMap<String, u32> = BTreeMap::new();
    for p in list_files(root)
        .iter()
        .filter(|p| !skip.is_match(p) && under(p, base_dir))
    {
        if !matches!(classify(p), Kind::Source | Kind::Test) {
            continue;
        }
        let rest = if base_dir == "." {
            p.as_str()
        } else {
            &p[base_dir.len() + 1..]
        };
        let segs: Vec<&str> = rest.split('/').collect();
        for i in 1..segs.len().min(depth + 1) {
            *counts.entry(segs[..i].join("/")).or_default() += 1;
        }
    }
    let mut s = format!(
        "{}/\n",
        if base_dir == "." {
            b.name.as_str()
        } else {
            base_dir
        }
    );
    for (dir, n) in &counts {
        let level = dir.matches('/').count();
        let name = dir.rsplit('/').next().unwrap_or(dir);
        s.push_str(&format!("{}{name}/  {n}\n", "  ".repeat(level + 1)));
    }
    s
}

/// One module: its line from the base, then its folders and, when small, its files.
pub fn render_module(root: &Path, b: &Base, path: &str) -> Result<String, String> {
    let path = path.trim_end_matches('/');
    let m = b
        .modules
        .iter()
        .find(|m| m.path == path || m.name == path)
        .ok_or_else(|| {
            format!(
                "no module {path:?}; modules: {}",
                b.modules
                    .iter()
                    .map(|m| m.path.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })?;
    let mut s = format!(
        "{} ({}) [{}] {} files, {} lines",
        m.path,
        m.name,
        m.language,
        m.files,
        kilo(m.lines)
    );
    if let Some(p) = &m.purpose {
        s.push_str(&format!("\npurpose: {p}"));
    }
    if !m.entry.is_empty() {
        s.push_str(&format!("\nentry: {}", m.entry.join(", ")));
    }
    if !m.deps.is_empty() {
        s.push_str(&format!("\ndeps: {}", m.deps.join(", ")));
    }
    let skip = ignore_set(&b.ignore);
    let others: Vec<&str> = b
        .modules
        .iter()
        .map(|x| x.path.as_str())
        .filter(|x| *x != m.path && (m.path == "." || under(x, &m.path)))
        .collect();
    let files: Vec<String> = list_files(root)
        .into_iter()
        .filter(|p| !skip.is_match(p) && under(p, &m.path) && !others.iter().any(|o| under(p, o)))
        .filter(|p| matches!(classify(p), Kind::Source | Kind::Test))
        .collect();
    s.push('\n');
    if files.len() <= 80 {
        s.push_str("files:\n");
        for f in &files {
            s.push_str(&format!("- {f}\n"));
        }
    } else {
        s.push_str(&render_tree(root, b, Some(&m.path), 3));
    }
    Ok(s)
}

pub fn render_markdown(b: &Base) -> String {
    let up = "../../"; // MAP.md lives in docs/insights/.
    let mut s = String::new();
    s.push_str(&format!("# Code map: {}\n\n", b.name));
    s.push_str("<!-- Written by `seamdeck init`. Edit module purposes and `ignore` in base.json, then run it again. -->\n\n");
    s.push_str(&format!(
        "{} source files and {} test files, {} lines ({}). {} modules, {} docs, {} Insight topics.\n\n",
        b.totals.source,
        b.totals.tests,
        kilo(b.totals.lines),
        lang_line(b),
        b.modules.len(),
        b.docs.len(),
        b.topics.len()
    ));
    s.push_str("Agents: `seamdeck map` prints this in a few hundred tokens; `seamdeck map --module <path>` lists one module.\n\n");
    s.push_str("## Modules\n\n| Module | Purpose | Language | Files | Lines | Start reading at | Uses |\n|---|---|---|---:|---:|---|---|\n");
    for m in &b.modules {
        let link = if m.path == "." {
            format!("[{}]({up})", m.name)
        } else {
            format!("[{}]({up}{}/)", m.path, m.path)
        };
        s.push_str(&format!(
            "| {link} | {} | {} | {} | {} | {} | {} |\n",
            cell(m.purpose.as_deref().unwrap_or("")),
            m.language,
            m.files,
            kilo(m.lines),
            m.entry
                .iter()
                .map(|e| format!("[`{}`]({up}{e})", e.rsplit('/').next().unwrap_or(e)))
                .collect::<Vec<_>>()
                .join(" "),
            m.deps
                .iter()
                .map(|d| format!("`{d}`"))
                .collect::<Vec<_>>()
                .join(" "),
        ));
    }
    s.push_str("\n## Where things are\n\n");
    s.push_str(&format!("- **Source**: {}\n", code_list(&b.roots.source)));
    s.push_str(&format!("- **Tests**: {}\n", code_list(&b.roots.tests)));
    s.push_str(&format!("- **Docs**: {}\n", code_list(&b.roots.docs)));
    s.push_str(&format!("- **Insight topics**: `{DEFAULT_ROOT}/`\n"));
    s.push_str("\nBiggest folders of each module (source and test files):\n\n```text\n");
    for m in &b.modules {
        s.push_str(&format!(
            "{}/\n",
            if m.path == "." { &b.name } else { &m.path }
        ));
        for d in &m.dirs {
            s.push_str(&format!("  {:<40} {}\n", format!("{}/", d.path), d.files));
        }
    }
    s.push_str("```\n");
    if !b.docs.is_empty() {
        s.push_str("\n## Docs\n");
        for kind in DOC_ORDER {
            let of: Vec<&Doc> = b.docs.iter().filter(|d| d.kind == kind).collect();
            if of.is_empty() {
                continue;
            }
            s.push_str(&format!("\n### {}\n\n", doc_heading(kind)));
            for d in of {
                s.push_str(&format!(
                    "- [{}]({up}{}) `{}`\n",
                    d.title.replace(['[', ']'], ""),
                    d.path,
                    d.path
                ));
            }
        }
    }
    if !b.topics.is_empty() {
        s.push_str("\n## Insight topics\n\n");
        for t in &b.topics {
            s.push_str(&format!(
                "- **{}** [{}]({}/){}\n",
                t.topic,
                t.dir,
                t.dir,
                t.goal
                    .as_deref()
                    .map(|g| format!(": {g}"))
                    .unwrap_or_default()
            ));
        }
    }
    s
}

fn cell(s: &str) -> String {
    s.replace('|', "\\|").replace('\n', " ")
}

fn code_list(v: &[String]) -> String {
    if v.is_empty() {
        "-".to_owned()
    } else {
        v.iter()
            .map(|x| format!("`{x}`"))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

fn doc_heading(kind: &str) -> &'static str {
    match kind {
        "agents" => "Agent instructions",
        "readme" => "READMEs",
        "spec" => "Specs and design",
        "decision" => "Decisions",
        "plan" => "Plans",
        "guide" => "Guides",
        "changelog" => "Changelogs",
        _ => "Other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, path: &str, text: &str) {
        let p = root.join(path);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }

    fn sample() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        put(r, "Cargo.toml", "[workspace]\nmembers = [\"crates/*\"]\n");
        put(
            r,
            "crates/core/Cargo.toml",
            "[package]\nname = \"demo-core\"\ndescription = \"Rules and types.\"\n\n[dependencies]\nserde = \"1\"\n",
        );
        put(
            r,
            "crates/core/src/lib.rs",
            "pub fn a() {}\npub fn b() {}\n",
        );
        put(r, "crates/core/tests/it.rs", "#[test]\nfn t() {}\n");
        put(
            r,
            "crates/cli/Cargo.toml",
            "[package]\nname = \"demo\"\n\n[dependencies]\ndemo-core = { path = \"../core\" }\n",
        );
        put(r, "crates/cli/src/main.rs", "fn main() {}\n");
        put(
            r,
            "ui/package.json",
            r#"{"name":"demo-ui","description":"The web UI.","dependencies":{"react":"19"}}"#,
        );
        put(r, "ui/src/main.tsx", "export {};\n");
        put(r, "ui/src/App.tsx", "export const App = 1;\n");
        put(r, "ui/test/app.test.tsx", "test('x', () => {});\n");
        put(r, "ui/pnpm-lock.yaml", "lock\n");
        put(
            r,
            "README.md",
            "# Demo\n\n[![ci](x)](y)\n\nDemo is a sample. It has parts.\n",
        );
        put(r, "AGENTS.md", "# Rules for agents\n");
        put(
            r,
            "docs/spec/01-core.md",
            "---\ntitle: Core spec\n---\nbody\n",
        );
        put(r, "docs/adr/0001-rust.md", "# Use Rust\n");
        put(
            r,
            "docs/insights/CA/insight.json",
            r#"{"version":1,"topic":"CA","refs":[],"brief":{"goal":"Cache lists.\nMore."},"checks":[],"open_items":[],"decisions":[]}"#,
        );
        put(r, "legacy/old.py", "print(1)\n");
        put(
            r,
            "ui/src/gen/Api.ts",
            "// This file was generated by [ts-rs]. Do not edit.\nexport type A = 1;\n",
        );
        put(r, "ui/src/web/main.tsx", "export {};\n");
        put(r, "docs/design/wire.js", "1\n");
        d
    }

    #[test]
    fn classifies_files() {
        assert_eq!(classify("src/a.rs"), Kind::Source);
        assert_eq!(classify("ui/test/a.tsx"), Kind::Test);
        assert_eq!(classify("pkg/a_test.go"), Kind::Test);
        assert_eq!(classify("x/a.spec.ts"), Kind::Test);
        assert_eq!(classify("Cargo.lock"), Kind::Generated);
        assert_eq!(classify("docs/a.md"), Kind::Docs);
        assert_eq!(classify("a.yaml"), Kind::Config);
        assert_eq!(classify("logo.svg"), Kind::Asset);
        assert_eq!(classify("Makefile"), Kind::Config);
        assert_eq!(classify("docs/design/wire.js"), Kind::Docs);
    }

    #[test]
    fn finds_modules_entries_deps_and_purposes() {
        let d = sample();
        let b = scan(d.path(), None);
        let paths: Vec<&str> = b.modules.iter().map(|m| m.path.as_str()).collect();
        assert!(
            paths.contains(&"crates/core")
                && paths.contains(&"crates/cli")
                && paths.contains(&"ui"),
            "{paths:?}"
        );
        // The workspace Cargo.toml has no [package]: the root owns only legacy/old.py.
        let root = b.modules.iter().find(|m| m.path == ".").unwrap();
        assert_eq!(root.manifest, None);
        assert_eq!(root.purpose.as_deref(), Some("Demo is a sample."));
        let core = b.modules.iter().find(|m| m.path == "crates/core").unwrap();
        assert_eq!(core.name, "demo-core");
        assert_eq!(core.purpose.as_deref(), Some("Rules and types."));
        assert_eq!(core.entry, ["crates/core/src/lib.rs"]);
        assert_eq!((core.files, core.tests, core.lines), (2, 1, 4));
        let cli = b.modules.iter().find(|m| m.path == "crates/cli").unwrap();
        assert_eq!(cli.deps, ["crates/core"]);
        assert_eq!(cli.entry, ["crates/cli/src/main.rs"]);
        let ui = b.modules.iter().find(|m| m.path == "ui").unwrap();
        assert_eq!(ui.language, "typescript");
        assert_eq!(
            ui.entry,
            ["ui/src/main.tsx", "ui/src/App.tsx", "ui/src/web/main.tsx"]
        );
        assert_eq!(ui.files, 4, "the generated Api.ts is not counted");
        assert_eq!(ui.tests, 1);
    }

    #[test]
    fn docs_topics_and_roots() {
        let d = sample();
        let b = scan(d.path(), None);
        let kinds: Vec<(&str, &str, &str)> = b
            .docs
            .iter()
            .map(|x| (x.kind.as_str(), x.path.as_str(), x.title.as_str()))
            .collect();
        assert_eq!(
            kinds,
            [
                ("agents", "AGENTS.md", "Rules for agents"),
                ("readme", "README.md", "Demo"),
                ("spec", "docs/spec/01-core.md", "Core spec"),
                ("decision", "docs/adr/0001-rust.md", "Use Rust"),
            ]
        );
        assert_eq!(
            b.topics,
            [TopicRef {
                dir: "CA".into(),
                topic: "CA".into(),
                goal: Some("Cache lists.".into())
            }]
        );
        assert_eq!(b.roots.docs, ["AGENTS.md", "README.md", "docs/"]);
        assert!(
            b.roots.tests.contains(&"ui/test/".to_owned()),
            "{:?}",
            b.roots
        );
        assert!(b.roots.source.contains(&"legacy/".to_owned()));
    }

    #[test]
    fn init_is_idempotent_and_keeps_the_users_edits() {
        let d = sample();
        let r = d.path();
        let first = init(r, true).unwrap();
        assert_eq!(
            first.written,
            ["docs/insights/base.json", "docs/insights/MAP.md"]
        );
        let again = init(r, true).unwrap();
        assert!(again.unchanged && again.written.is_empty() && again.shape_ok);

        // The user names a purpose and leaves legacy/ out: a new run keeps both.
        let mut b = load(r).unwrap().unwrap();
        b.modules
            .iter_mut()
            .find(|m| m.path == "ui")
            .unwrap()
            .purpose = Some("Mine.".into());
        b.ignore = vec!["legacy/".into()];
        fs::write(base_path(r), to_json(&b)).unwrap();
        let after = init(r, true).unwrap();
        let ui = after.base.modules.iter().find(|m| m.path == "ui").unwrap();
        assert_eq!(ui.purpose.as_deref(), Some("Mine."));
        assert!(
            !after
                .base
                .roots
                .source
                .iter()
                .any(|s| s.starts_with("legacy"))
        );
        assert!(
            !after.base.modules.iter().any(|m| m.path == "."),
            "root owned only legacy/"
        );
    }

    #[test]
    fn check_fails_when_the_shape_moves() {
        let d = sample();
        let r = d.path();
        init(r, true).unwrap();
        put(r, "crates/core/src/more.rs", "fn x() {}\n");
        let rep = init(r, false).unwrap();
        let old = load(r).unwrap().unwrap();
        assert!(
            rep.shape_ok,
            "a new file in a module is not a new shape:\n{}\n{}",
            shape(&old),
            shape(&rep.base)
        );
        put(r, "tools/gen/package.json", r#"{"name":"gen"}"#);
        put(r, "tools/gen/index.js", "1\n");
        let rep = init(r, false).unwrap();
        assert!(!rep.shape_ok);
        assert!(!rep.written.is_empty());
        assert!(
            !fs::read_to_string(base_path(r))
                .unwrap()
                .contains("tools/gen"),
            "dry run writes nothing"
        );
    }

    #[test]
    fn shapes_render() {
        let d = sample();
        let b = scan(d.path(), None);
        let c = render_compact(&b);
        assert!(
            c.contains("- crates/core [rust] 2/4: Rules and types. · entry crates/core/src/lib.rs"),
            "{c}"
        );
        assert!(
            c.contains("- crates/cli [rust] 1/1 · entry crates/cli/src/main.rs · deps crates/core"),
            "{c}"
        );
        assert!(c.contains("insight topics:\n- CA CA: Cache lists."), "{c}");
        let md = render_markdown(&b);
        assert!(md.contains("[crates/core](../../crates/core/)"));
        assert!(md.contains("- [Core spec](../../docs/spec/01-core.md)"));
        let t = render_tree(d.path(), &b, None, 2);
        assert!(
            t.contains("  crates/  3\n    cli/  1\n    core/  2\n"),
            "{t}"
        );
        let m = render_module(d.path(), &b, "crates/core/").unwrap();
        assert!(
            m.contains("- crates/core/src/lib.rs\n- crates/core/tests/it.rs\n"),
            "{m}"
        );
        assert!(
            render_module(d.path(), &b, "nope")
                .unwrap_err()
                .contains("modules:")
        );
    }

    #[cfg(unix)]
    #[test]
    fn never_reads_through_a_symlinked_folder() {
        let d = sample();
        let r = d.path();
        let git = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(r)
                .output()
                .unwrap()
        };
        git(&["init", "-q"]);
        git(&["add", "-A"]);
        // Tracked as a real folder, then swapped for a link to another folder on disk.
        fs::rename(r.join("legacy"), r.join("old")).unwrap();
        std::os::unix::fs::symlink("old", r.join("legacy")).unwrap();
        let files = list_files(r);
        assert!(!files.iter().any(|f| f.starts_with("legacy/")), "{files:?}");
        assert!(files.contains(&"old/old.py".to_owned()));
    }

    #[test]
    fn readme_purpose_skips_badges_and_headings() {
        assert_eq!(
            readme_purpose("# X\n<p>logo</p>\n\n![b](c)\n\nFast tool. More text.\n").as_deref(),
            Some("Fast tool.")
        );
        assert_eq!(readme_purpose("# Only a title\n"), None);
    }
}
