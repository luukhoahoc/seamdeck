use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::repo::{git, list_files};

const MAX_SOURCE: u64 = 512 * 1024;
const SOURCE_EXTS: &[&str] = &[
    "ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs", "rs", "go", "py",
];

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Deserialize, Serialize)]
pub(super) enum Relation {
    Import,
    ReExport,
    Module,
    Locale,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Deserialize, Serialize)]
pub(super) struct Link {
    pub target: String,
    pub relation: Relation,
    pub line: usize,
}

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Structure {
    pub files: BTreeMap<String, Vec<Link>>,
    pub skipped: usize,
}

pub(super) fn scope_key(root: &Path) -> Option<String> {
    let head = git(root, &["rev-parse", "--verify", "HEAD"])?;
    let changes = git(
        root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=normal"],
    )?;
    if !changes.is_empty() {
        return None;
    }
    // A clean status does not check assume-unchanged or skip-worktree paths.
    let flags = crate::repo::git_bytes(root, &["ls-files", "-v", "-z"], 8 * 1024 * 1024)?;
    let ordinary = flags
        .split(|&b| b == 0)
        .filter(|row| !row.is_empty())
        .all(|row| row.starts_with(b"H "));
    ordinary.then_some(head)
}

pub(super) fn runtime(file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    !file
        .split('/')
        .any(|p| matches!(p, "tests" | "__tests__" | "__mocks__" | "test" | "fixtures"))
        && !name.contains(".test.")
        && !name.contains(".spec.")
        && !name.ends_with("_test.go")
        && !name.starts_with("test_")
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Token<'a> {
    Word(&'a str),
    Lit(&'a str),
    Sym(u8),
}

fn tokenize(text: &str, hash_comment: bool) -> Vec<(Token<'_>, usize)> {
    let mut out = Vec::new();
    let b = text.as_bytes();
    let (mut i, mut line) = (0, 1);
    while i < b.len() {
        let start = i;
        let at = line;
        let c = b[i];
        i += 1;
        let token = match c {
            b'\n' => {
                line += 1;
                None
            }
            c if c.is_ascii_whitespace() => None,
            b'/' if b.get(i) == Some(&b'/') && !hash_comment => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
                None
            }
            b'#' if hash_comment => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
                None
            }
            b'/' if b.get(i) == Some(&b'*') && !hash_comment => {
                i += 1;
                while i < b.len() && b.get(i..i + 2) != Some(b"*/") {
                    line += usize::from(b[i] == b'\n');
                    i += 1;
                }
                i = (i + 2).min(b.len());
                None
            }
            b'\'' | b'"' | b'`' => {
                let triple = hash_comment && b.get(i..i + 2).is_some_and(|s| s == [c, c]);
                if triple {
                    i += 2;
                }
                let first = i;
                let mut simple = c != b'`';
                while i < b.len() {
                    if b[i] == c && (!triple || b.get(i..i + 3).is_some_and(|s| s == [c, c, c])) {
                        break;
                    }
                    if b[i] == b'\\' {
                        simple = false;
                        i += 1;
                        if i == b.len() {
                            break;
                        }
                    }
                    if b[i] == b'\n' {
                        line += 1;
                        simple = false;
                    }
                    i += 1;
                }
                let result = simple.then(|| Token::Lit(&text[first..i]));
                i = (i + if triple { 3 } else { 1 }).min(b.len());
                result
            }
            c if c.is_ascii_alphanumeric() || matches!(c, b'_' | b'$') => {
                while i < b.len() && (b[i].is_ascii_alphanumeric() || matches!(b[i], b'_' | b'$')) {
                    i += 1;
                }
                Some(Token::Word(&text[start..i]))
            }
            c if c.is_ascii() => Some(Token::Sym(c)),
            _ => None,
        };
        if let Some(token) = token {
            out.push((token, at));
        }
    }
    out
}

fn read(root: &Path, file: &str) -> Option<String> {
    let path = root.join(file);
    let metadata = fs::symlink_metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_SOURCE {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(MAX_SOURCE + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_SOURCE {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

fn join(dir: &str, path: &str) -> Option<String> {
    if path.starts_with('/') || path.contains(['\\', '\0', ':']) {
        return None;
    }
    let mut parts = Vec::new();
    for p in dir.split('/').chain(path.split('/')) {
        match p {
            "" | "." => (),
            ".." => {
                parts.pop()?;
            }
            p => parts.push(p),
        }
    }
    Some(parts.join("/"))
}

fn ancestors(dir: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(dir), |p| (!p.is_empty()).then(|| parent(p)))
}

fn json_config(text: &str) -> Option<Value> {
    if let Ok(value) = serde_json::from_str(text) {
        return Some(value);
    }
    // TypeScript accepts comments and commas before closing braces/brackets.
    let mut clean = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut quoted = false;
    let mut comma = false;
    while let Some(c) = chars.next() {
        if quoted {
            clean.push(c);
            match c {
                '\\' => clean.push(chars.next()?),
                '"' => quoted = false,
                _ => (),
            }
        } else if c == '/' && chars.peek() == Some(&'/') {
            for n in chars.by_ref() {
                if n == '\n' {
                    break;
                }
            }
        } else if c == '/' && chars.peek() == Some(&'*') {
            chars.next();
            while let Some(n) = chars.next() {
                if n == '*' && chars.peek() == Some(&'/') {
                    chars.next();
                    break;
                }
            }
        } else if c == ',' {
            if comma {
                return None;
            }
            comma = true;
        } else if !c.is_whitespace() {
            if comma && !matches!(c, ']' | '}') {
                clean.push(',');
            }
            comma = false;
            quoted = c == '"';
            clean.push(c);
        }
    }
    serde_json::from_str(&clean).ok()
}

#[derive(Default)]
struct Workspace<'a> {
    files: BTreeSet<&'a str>,
    aliases: BTreeMap<&'a str, Vec<(String, String)>>,
    packages: BTreeMap<String, Option<&'a str>>,
    locales: BTreeMap<&'a str, Value>,
    go: BTreeMap<&'a str, String>,
}

impl<'a> Workspace<'a> {
    fn new(root: &Path, files: &'a [String]) -> Self {
        let mut w = Self {
            files: files.iter().map(String::as_str).collect(),
            ..Self::default()
        };
        for &p in &w.files {
            let dir = parent(p);
            match p.rsplit('/').next().unwrap_or(p) {
                "tsconfig.json" | "jsconfig.json" => {
                    let Some(v) = read(root, p).and_then(|s| json_config(&s)) else {
                        continue;
                    };
                    let o = &v["compilerOptions"];
                    let base = o["baseUrl"].as_str().unwrap_or(".");
                    let Some(base) = join(dir, base) else {
                        continue;
                    };
                    if let Some(paths) = o["paths"].as_object() {
                        let aliases = w.aliases.entry(dir).or_default();
                        for (name, targets) in paths {
                            if let Some(targets) = targets.as_array() {
                                for target in targets
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .filter_map(|s| join(&base, s))
                                {
                                    aliases.push((name.clone(), target));
                                }
                            }
                        }
                        aliases.sort_by_key(|(name, _)| {
                            (name.contains('*'), std::cmp::Reverse(name.len()))
                        });
                    }
                }
                "package.json" => {
                    let Some(v) =
                        read(root, p).and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    else {
                        continue;
                    };
                    if let Some(name) = v["name"].as_str() {
                        w.packages
                            .entry(name.to_owned())
                            .and_modify(|v| *v = None)
                            .or_insert(Some(dir));
                    }
                }
                "go.mod" => {
                    if let Some(name) = read(root, p).and_then(|s| {
                        s.lines()
                            .find_map(|l| l.strip_prefix("module ").map(|n| n.trim().to_owned()))
                    }) {
                        w.go.insert(dir, name);
                    }
                }
                _ if p.ends_with(".json")
                    && p.split('/')
                        .any(|x| matches!(x, "locales" | "translations")) =>
                {
                    if let Some(v) =
                        read(root, p).and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    {
                        w.locales.insert(p, v);
                    }
                }
                _ => (),
            }
        }
        w
    }

    fn js_file(&self, base: &str) -> Option<&'a str> {
        if let Some(&p) = self.files.get(base) {
            return Some(p);
        }
        let base = [".js", ".jsx", ".mjs", ".cjs"]
            .iter()
            .find_map(|ext| base.strip_suffix(ext))
            .unwrap_or(base);
        [
            ".ts",
            ".tsx",
            ".js",
            ".jsx",
            ".mts",
            ".cts",
            ".mjs",
            ".cjs",
            "/index.ts",
            "/index.tsx",
            "/index.js",
            "/index.jsx",
        ]
        .iter()
        .find_map(|ext| self.files.get(format!("{base}{ext}").as_str()).copied())
    }

    fn js_import(&self, source: &str, spec: &str) -> Option<&'a str> {
        let dir = parent(source);
        if spec.starts_with('.') {
            return self.js_file(&join(dir, spec)?);
        }
        for folder in ancestors(dir) {
            for (pat, dest) in self.aliases.get(folder).into_iter().flatten() {
                let path = match pat.split_once('*') {
                    Some((a, b)) => dest.replace(
                        '*',
                        spec.strip_prefix(a)
                            .and_then(|s| s.strip_suffix(b))
                            .unwrap_or(""),
                    ),
                    None if pat == spec => dest.clone(),
                    None => continue,
                };
                if pat.split_once('*').is_some_and(|(a, b)| {
                    spec.strip_prefix(a)
                        .and_then(|s| s.strip_suffix(b))
                        .is_none()
                }) {
                    continue;
                }
                if let Some(file) = self.js_file(&join("", &path)?) {
                    return Some(file);
                }
            }
        }
        let (name, sub) = if spec.starts_with('@') {
            let first = spec.find('/')? + 1;
            spec[first..]
                .find('/')
                .map_or((spec, ""), |i| (&spec[..first + i], &spec[first + i + 1..]))
        } else {
            spec.split_once('/').unwrap_or((spec, ""))
        };
        let dir = self.packages.get(name).copied().flatten()?;
        if sub.is_empty() {
            self.js_file(&join(dir, "src/index")?)
                .or_else(|| self.js_file(dir))
        } else {
            self.js_file(&join(dir, sub)?)
                .or_else(|| self.js_file(&join(dir, &format!("src/{sub}"))?))
        }
    }

    fn locale(&self, source: &str, key: &str, ns: Option<&str>) -> Vec<&'a str> {
        let (ns, key) = key.split_once(':').map_or((ns, key), |(n, k)| (Some(n), k));
        let scope = ancestors(parent(source))
            .find(|dir| self.files.contains(format!("{dir}/package.json").as_str()))
            .unwrap_or("");
        self.locales
            .iter()
            .filter_map(|(&p, v)| {
                if let Some(ns) = ns {
                    let name = p.rsplit('/').next()?.strip_suffix(".json")?;
                    let compact = |s: &str| {
                        s.chars()
                            .filter(char::is_ascii_alphanumeric)
                            .map(|c| c.to_ascii_lowercase())
                            .collect::<String>()
                    };
                    if compact(name) != compact(ns) && v.get(ns).is_none() {
                        return None;
                    }
                }
                if !scope.is_empty() && !p.strip_prefix(scope).is_some_and(|s| s.starts_with('/')) {
                    return None;
                }
                let find = |root: &Value| {
                    key.split('.')
                        .try_fold(root, |v, part| v.get(part))
                        .is_some()
                };
                (find(v) || ns.and_then(|n| v.get(n)).is_some_and(find)).then_some(p)
            })
            .collect()
    }

    fn rust_mod(&self, base: &str, name: &str) -> Option<&'a str> {
        let path = join(base, name)?;
        [format!("{path}.rs"), format!("{path}/mod.rs")]
            .iter()
            .find_map(|p| self.files.get(p.as_str()).copied())
    }

    fn links(&self, file: &str, text: &str) -> Vec<Link> {
        use Relation::*;
        use Token::*;
        let ext = file.rsplit('.').next().unwrap_or("");
        let ts = tokenize(text, ext == "py");
        let at = |i| ts.get(i).map(|x: &(Token<'_>, usize)| x.0);
        let mut out = BTreeSet::new();
        let mut add = |target: &str, relation, line| {
            if target != file {
                out.insert(Link {
                    target: target.to_owned(),
                    relation,
                    line,
                });
            }
        };
        let mut ns = None;
        for (i, &(token, line)) in ts.iter().enumerate() {
            match (ext, token) {
                ("rs", Word("mod")) if at(i + 2) == Some(Sym(b';')) => {
                    if let Some(Word(name)) = at(i + 1) {
                        let dir = parent(file);
                        let stem = file
                            .rsplit('/')
                            .next()
                            .unwrap_or(file)
                            .trim_end_matches(".rs");
                        let base = if matches!(stem, "lib" | "main" | "mod") {
                            dir.to_owned()
                        } else {
                            join(dir, stem).unwrap_or_default()
                        };
                        if let Some(p) = self.rust_mod(&base, name) {
                            add(p, Module, line);
                        }
                    }
                }
                ("rs", Word("crate" | "super"))
                    if at(i + 1) == Some(Sym(b':')) && at(i + 2) == Some(Sym(b':')) =>
                {
                    if let Some(Word(name)) = at(i + 3) {
                        let dir = parent(file);
                        let base = if token == Word("crate") {
                            ancestors(dir).find(|d| d.rsplit('/').next() == Some("src"))
                        } else {
                            Some(if file.ends_with("/mod.rs") {
                                parent(dir)
                            } else {
                                dir
                            })
                        };
                        if let Some(p) = base.and_then(|d| self.rust_mod(d, name)) {
                            add(p, Import, line);
                        }
                    }
                }
                ("go", Word("import")) => {
                    let block = at(i + 1) == Some(Sym(b'('));
                    for &(t, ln) in ts
                        .iter()
                        .skip(i + 1 + usize::from(block))
                        .take_while(|(t, l)| if block { *t != Sym(b')') } else { *l == line })
                    {
                        let Lit(name) = t else {
                            continue;
                        };
                        if let Some(dir) = self
                            .go
                            .iter()
                            .filter_map(|(&d, n)| {
                                let sub = if name == n {
                                    ""
                                } else {
                                    name.strip_prefix(n)?.strip_prefix('/')?
                                };
                                Some((n.len(), join(d, sub)?))
                            })
                            .max()
                            .map(|(_, d)| d)
                        {
                            let prefix = if dir.is_empty() {
                                dir.clone()
                            } else {
                                format!("{dir}/")
                            };
                            for &p in self
                                .files
                                .range(prefix.as_str()..)
                                .take_while(|p| p.starts_with(&prefix))
                                .filter(|p| parent(p) == dir && p.ends_with(".go") && runtime(p))
                            {
                                add(p, Module, ln);
                            }
                        }
                    }
                }
                ("py", Word("from" | "import")) => {
                    let mut dots = 0;
                    while at(i + 1 + dots) == Some(Sym(b'.')) {
                        dots += 1;
                    }
                    let mut j = i + 1 + dots;
                    let mut names = Vec::new();
                    while let Some(Word(n)) = at(j) {
                        if matches!(n, "from" | "import" | "as") {
                            break;
                        }
                        names.push(n);
                        j += 1;
                        if at(j) != Some(Sym(b'.')) {
                            break;
                        }
                        j += 1;
                    }
                    let mut dir = parent(file);
                    for _ in 1..dots {
                        dir = parent(dir);
                    }
                    let roots: &[&str] = if dots > 0 { &[dir] } else { &["", "src"] };
                    for &base in roots {
                        let Some(path) = join(base, &names.join("/")) else {
                            continue;
                        };
                        let member = if at(j) == Some(Word("import")) {
                            at(j + 1)
                        } else {
                            None
                        };
                        let member = match member {
                            Some(Word(n)) => join(&path, n),
                            _ => None,
                        };
                        for path in member.into_iter().chain([path]) {
                            if let Some(&p) = [format!("{path}.py"), format!("{path}/__init__.py")]
                                .iter()
                                .find_map(|p| self.files.get(p.as_str()))
                            {
                                add(p, Import, line);
                                break;
                            }
                        }
                    }
                }
                ("rs" | "go" | "py", _) => (),
                (_, Word("import" | "export")) => {
                    if i > 0 && at(i - 1) == Some(Sym(b'.')) {
                        continue;
                    }
                    if token == Word("export")
                        && !matches!(at(i + 1), Some(Sym(b'*' | b'{') | Word("type")))
                    {
                        continue;
                    }
                    let spec = match at(i + 1) {
                        Some(Lit(s)) if token == Word("import") => Some(s),
                        Some(Sym(b'('))
                            if token == Word("import") && at(i + 3) == Some(Sym(b')')) =>
                        {
                            match at(i + 2) {
                                Some(Lit(s)) => Some(s),
                                _ => None,
                            }
                        }
                        _ => ts
                            .iter()
                            .skip(i + 1)
                            .take(160)
                            .take_while(|(t, _)| {
                                !matches!(t, Word("import" | "export") | Sym(b';'))
                            })
                            .zip(ts.iter().skip(i + 2))
                            .find_map(|((t, _), (next, _))| match (t, next) {
                                (Word("from"), Lit(s)) => Some(*s),
                                _ => None,
                            }),
                    };
                    if let Some(p) = spec.and_then(|s| self.js_import(file, s)) {
                        add(
                            p,
                            if token == Word("export") {
                                ReExport
                            } else {
                                Import
                            },
                            line,
                        );
                    }
                }
                (_, Word("require" | "useTranslations" | "t")) if at(i + 1) == Some(Sym(b'(')) => {
                    let Some(Lit(s)) = at(i + 2) else {
                        continue;
                    };
                    match token {
                        Word("require") if at(i + 3) == Some(Sym(b')')) => {
                            if let Some(p) = self.js_import(file, s) {
                                add(p, Import, line);
                            }
                        }
                        Word("useTranslations") => ns = Some(s),
                        Word("t") if ns.is_some() || s.contains(':') => {
                            for p in self.locale(file, s, ns) {
                                add(p, Locale, line);
                            }
                        }
                        _ => (),
                    }
                }
                _ => (),
            }
        }
        out.into_iter().collect()
    }
}

pub(super) fn dependency_witnesses(root: &Path, anchors: &[&str]) -> Vec<(String, String, bool)> {
    let paths = list_files(root);
    let workspace = Workspace::new(root, &paths);
    let mut found = BTreeSet::new();
    for &from in anchors {
        if !workspace.files.contains(from)
            || !from
                .rsplit_once('.')
                .is_some_and(|(_, ext)| SOURCE_EXTS.contains(&ext))
        {
            continue;
        }
        let Some(text) = read(root, from) else {
            continue;
        };
        for edge in workspace.links(from, &text) {
            if anchors.contains(&edge.target.as_str())
                && matches!(edge.relation, Relation::Import | Relation::ReExport)
            {
                found.insert((
                    from.to_owned(),
                    edge.target,
                    edge.relation == Relation::ReExport,
                ));
            }
        }
    }
    found.into_iter().collect()
}

impl Structure {
    pub fn build(root: &Path) -> Self {
        let files = list_files(root);
        let w = Workspace::new(root, &files);
        let mut out = Self::default();
        for file in &files {
            let source = file
                .rsplit_once('.')
                .is_some_and(|(_, ext)| SOURCE_EXTS.contains(&ext));
            let links = if source {
                read(root, file).map_or_else(
                    || {
                        out.skipped += 1;
                        vec![]
                    },
                    |s| w.links(file, &s),
                )
            } else if file.ends_with(".json") && w.locales.contains_key(file.as_str()) {
                vec![]
            } else {
                continue;
            };
            out.files.insert(file.to_owned(), links);
        }
        out
    }
}
