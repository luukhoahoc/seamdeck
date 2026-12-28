//! `seamdeck verify --junit/--ctrf`: turn a test report into verdicts and receipts.
//!
//! Nothing is run. A check gets a verdict when its `automated` names, in full, a test file, a
//! suite or a class of the report. The report is not signed: it proves as much as whoever
//! wrote it, so this is meant for the CI job that ran the tests.

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use roxmltree::{Document, Node};
use serde_json::{Value, json};

use crate::context;
use crate::model::{Actor, ActorKind, Status};
use crate::validate;
use crate::verify;
use crate::work::WorkError;

const MAX_REPORT: u64 = 64 << 20;
/// Extensions of the files a test report names.
const SOURCE: [&str; 16] = [
    "cjs", "cs", "dart", "go", "java", "js", "jsx", "kt", "mjs", "php", "py", "rb", "rs", "swift",
    "ts", "tsx",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Junit,
    Ctrf,
}

#[derive(Debug, Clone)]
pub struct Request {
    pub topic: String,
    pub reports: Vec<(Format, PathBuf)>,
    /// The commit the tests ran on.
    pub commit: String,
    pub evidence: Vec<String>,
    /// Folder the report's file paths start from; the repository root when `None`.
    pub root: Option<PathBuf>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Pass,
    Fail,
    Skip,
}

/// One test of a report, with every name the report gives it.
struct Case {
    names: Vec<String>,
    outcome: Outcome,
}

fn attributes(node: Node<'_, '_>, names: &[&str]) -> Vec<String> {
    names
        .iter()
        .filter_map(|n| node.attribute(*n))
        .map(str::to_owned)
        .collect()
}

fn suite_names(node: Node<'_, '_>) -> impl Iterator<Item = String> {
    node.ancestors()
        .filter(|n| n.has_tag_name("testsuite"))
        .flat_map(|n| attributes(n, &["file", "name"]))
}

/// `Document::parse` refuses a DTD, so an entity can neither be expanded nor fetched.
fn junit(text: &str) -> Result<Vec<Case>, String> {
    let doc = Document::parse(text).map_err(|e| e.to_string())?;
    let failed = |n: Node<'_, '_>| n.has_tag_name("failure") || n.has_tag_name("error");
    let mut cases = Vec::new();
    for node in doc.descendants() {
        if node.has_tag_name("testcase") {
            let mut names = attributes(node, &["file", "classname"]);
            names.extend(suite_names(node));
            let outcome = if node.children().any(failed) {
                Outcome::Fail
            } else if node.children().any(|c| c.has_tag_name("skipped")) {
                Outcome::Skip
            } else {
                Outcome::Pass
            };
            cases.push(Case { names, outcome });
        } else if node.has_tag_name("testsuite")
            // A suite can fail outside its tests (a hook, an import): count that as a failure.
            && ["failures", "errors"]
                .iter()
                .any(|a| node.attribute(*a).and_then(|v| v.parse().ok()) > Some(0_u64))
            && !node.descendants().any(failed)
        {
            cases.push(Case {
                names: suite_names(node).collect(),
                outcome: Outcome::Fail,
            });
        }
    }
    Ok(cases)
}

fn ctrf(text: &str) -> Result<Vec<Case>, String> {
    let doc: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let tests = doc["results"]["tests"]
        .as_array()
        .ok_or("not a CTRF report: no `results.tests`")?;
    Ok(tests
        .iter()
        .map(|t| {
            // `suite` is one name in older reports and the path of names in newer ones.
            let names = [&t["filePath"], &t["suite"]]
                .into_iter()
                .flat_map(|v| match v {
                    Value::Array(all) => all.iter().collect(),
                    one => vec![one],
                })
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect();
            // Anything unknown (`other`: a timeout, an interrupted run) is not a pass.
            let outcome = match t["status"].as_str() {
                Some("passed") => Outcome::Pass,
                Some("skipped" | "pending") => Outcome::Skip,
                _ => Outcome::Fail,
            };
            Case { names, outcome }
        })
        .collect())
}

fn read(format: Format, path: &Path) -> Result<Vec<Case>, WorkError> {
    let fail = |e: String| WorkError::Invalid(format!("{}: {e}", path.display()));
    let size = fs::metadata(path).map_err(|e| fail(e.to_string()))?.len();
    if size > MAX_REPORT {
        return Err(fail(format!("larger than {} MB", MAX_REPORT >> 20)));
    }
    let text = fs::read_to_string(path).map_err(|e| fail(e.to_string()))?;
    match format {
        Format::Junit => junit(&text),
        Format::Ctrf => ctrf(&text),
    }
    .map_err(fail)
}

/// The repository path (with `/`) of the file `path` names, if there is one.
fn repo_path(repo: &Path, path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let real = path.canonicalize().ok()?;
    let parts: Option<Vec<&str>> = real
        .strip_prefix(repo)
        .ok()?
        .iter()
        .map(|p| p.to_str())
        .collect();
    Some(parts?.join("/"))
}

/// What a report's `name` stands for: the file it names under `root`, or else the name itself,
/// plus the module file when it is a dotted Python one (`tests.test_a.TestX`).
fn keys(repo: &Path, root: &Path, name: &str) -> Vec<String> {
    if let Some(file) = repo_path(repo, &root.join(name)) {
        return vec![file];
    }
    // A file that is not there under `root` names nothing we know: matching its text would be
    // matching the tail of some other path.
    if Path::new(name)
        .extension()
        .is_some_and(|e| SOURCE.iter().any(|s| e == *s))
    {
        return Vec::new();
    }
    let mut keys = vec![name.to_owned()];
    if !name.contains(['/', '\\', ':', ' ']) {
        let parts: Vec<&str> = name.split('.').collect();
        // pytest puts class names, which are capitalised, after the module.
        let classes = parts
            .iter()
            .rev()
            .take_while(|p| p.starts_with(char::is_uppercase))
            .count();
        let module = parts[..parts.len() - classes].join("/") + ".py";
        keys.extend(repo_path(repo, &root.join(module)));
    }
    keys
}

/// The `name` in the `[package]` table of a `Cargo.toml`.
fn package_name(manifest: &str) -> Option<&str> {
    let mut package = false;
    for line in manifest.lines().map(str::trim) {
        if line.starts_with('[') {
            package = line.starts_with("[package]");
        } else if package
            && let Some((key, value)) = line.split_once('=')
            && key.trim() == "name"
        {
            let value = value.trim();
            let quote = value.chars().next().filter(|c| matches!(c, '"' | '\''))?;
            return value[1..].split(quote).next();
        }
    }
    None
}

/// nextest names a Cargo integration test by crate and target, never by file:
/// `<crate>/tests/x.rs` (or `tests/x/main.rs`) is `<package>::x`.
fn cargo_suite(repo: &Path, file: &str) -> Option<String> {
    let path = Path::new(file);
    if path.extension()? != "rs" || !repo.join(path).is_file() {
        return None;
    }
    let target = if path.file_stem()? == "main" {
        path.parent()?
    } else {
        path
    };
    let tests = target.parent()?;
    if tests.file_name()? != "tests" {
        return None;
    }
    let manifest = fs::read_to_string(repo.join(tests.parent()?).join("Cargo.toml")).ok()?;
    let package = package_name(&manifest)?;
    Some(format!("{package}::{}", target.file_stem()?.to_str()?))
}

/// Why this check keeps the verdict it has, if it does.
fn held(repo: &Path, check: &Value, outcome: Outcome, commit: &str) -> Option<&'static str> {
    let theirs = check["commit"].as_str().unwrap_or("");
    let same = verify::same_commit(theirs, commit);
    if !theirs.is_empty()
        && !same
        && verify::git(repo, &["merge-base", "--is-ancestor", commit, theirs]).is_ok()
    {
        return Some("its verdict is from a newer commit");
    }
    let person = check["by"]["kind"] == "human";
    // Even a failing report leaves it: taking the author over would let a later pass lift it.
    if check["status"] == "fail" && person {
        return Some("a person recorded `fail`");
    }
    if outcome == Outcome::Pass {
        if check["status"] == "fail" && same {
            return Some("`fail` is recorded at this commit");
        }
        if check["status"] == "pass" && person && same {
            return Some("a person recorded `pass` at this commit");
        }
    }
    None
}

fn list(ids: &[String]) -> String {
    if ids.is_empty() {
        "none".into()
    } else {
        ids.join(", ")
    }
}

/// Read the reports and record what they say about the topic's checks. Nothing is written
/// unless at least one check gets a result.
pub fn apply(repo: &Path, req: &Request) -> Result<Value, WorkError> {
    let invalid = |m: String| WorkError::Invalid(m);
    // The validator's own rule: a verdict it would refuse must not leave receipts behind.
    if req.evidence.is_empty() || !req.evidence.iter().all(|e| validate::is_http_url(e)) {
        return Err(invalid("evidence must be one or more http(s) URLs".into()));
    }
    if !verify::is_sha(&req.commit) {
        return Err(invalid(format!("`{}` is not a commit id", req.commit)));
    }
    let spec = format!("{}^{{commit}}", req.commit);
    let commit = verify::git(repo, &["rev-parse", "--verify", "--quiet", &spec])
        .map_err(|_| invalid(format!("unknown commit `{}`", req.commit)))?;
    let at = verify::git(repo, &["log", "-1", "--format=%cI", &commit])?;
    let real = repo
        .canonicalize()
        .map_err(|e| WorkError::Failed(e.to_string()))?;
    let root = match &req.root {
        Some(dir) => real.join(dir),
        None => real.clone(),
    };
    if !root.is_dir() {
        return Err(invalid(format!("{} is not a folder", root.display())));
    }

    let mut cases = Vec::new();
    for (format, path) in &req.reports {
        cases.extend(read(*format, path)?);
    }
    if cases.is_empty() {
        return Err(invalid("no test in the report".into()));
    }
    let count = |o: Outcome| cases.iter().filter(|c| c.outcome == o).count();
    let tests = json!({"passed": count(Outcome::Pass), "failed": count(Outcome::Fail),
                       "skipped": count(Outcome::Skip)});

    // Each distinct name is looked up on disk once.
    let mut seen: HashMap<&str, Vec<String>> = HashMap::new();
    let mut outcomes: HashMap<String, BTreeSet<u8>> = HashMap::new();
    for case in &cases {
        for name in &case.names {
            for key in seen
                .entry(name)
                .or_insert_with(|| keys(&real, &root, name))
                .iter()
            {
                outcomes
                    .entry(key.clone())
                    .or_default()
                    .insert(case.outcome as u8);
            }
        }
    }

    let by = Actor {
        kind: ActorKind::Agent,
        name: None,
        harness: Some("ci".into()),
        session: None,
    };
    let mut receipts = Vec::new();
    let mut entries = Vec::new();
    let mut unmatched = Vec::new();
    let mut skipped = Vec::new();
    let mut ok = true;
    let mut added = 0;
    let mut topic = String::new();
    let written = context::edit(repo, &req.topic, |doc| {
        topic = doc["topic"].as_str().unwrap_or_default().to_owned();
        let checks = doc["checks"].as_array().cloned().unwrap_or_default();
        for (i, check) in checks.iter().enumerate() {
            let automated = check["automated"].as_str().unwrap_or("").trim();
            let automated = automated.strip_prefix("./").unwrap_or(automated);
            if automated.is_empty() || check["retired"] == true {
                continue;
            }
            let id = check["id"].as_str().unwrap_or_default().to_owned();
            let Some(seen) = outcomes
                .get(automated)
                .or_else(|| outcomes.get(&cargo_suite(&real, automated)?))
            else {
                unmatched.push(id);
                continue;
            };
            let outcome = if seen.contains(&(Outcome::Fail as u8)) {
                Outcome::Fail
            } else if seen.contains(&(Outcome::Pass as u8)) {
                Outcome::Pass
            } else {
                skipped.push(id);
                continue;
            };
            let (result, status, exit) = match outcome {
                Outcome::Fail => ("fail", Status::Fail, 1),
                _ => ("pass", Status::Pass, 0),
            };
            let why = held(repo, check, outcome, &commit);
            ok &= outcome == Outcome::Pass && !(why.is_some() && check["status"] == "fail");
            if why.is_none() {
                context::keep_builder(doc, &id);
                if let Some(c) = doc["checks"][i].as_object_mut() {
                    context::set_verdict(c, status, &req.evidence, Some(&commit), None, &by);
                }
            }
            let covers = match check["covers"].as_array() {
                Some(c) if !c.is_empty() => check["covers"].clone(),
                _ => json!(["*"]),
            };
            receipts.push(json!({
                "run": "",
                "covers": covers,
                "exit": exit,
                "commit": commit,
                "at": at,
                "mode": "report",
                "check": id,
                "source": "ci",
                "run_id": verify::report_run_id(&commit, &id, &req.evidence),
                "evidence": req.evidence,
                "scope_basis": "covers",
            }));
            entries
                .push(json!({"id": id, "result": result, "recorded": why.is_none(), "held": why}));
        }
        if entries.is_empty() {
            let mut names: Vec<&str> = seen.keys().copied().collect();
            names.sort_unstable();
            names.truncate(5);
            return Err(invalid(format!(
                "no check got a result, nothing was written. No test for: {}; only skipped: {}. \
                 `automated` must be a test file, suite or class in full; the report has e.g. {}. \
                 File paths are read from {} (see --root)",
                list(&unmatched),
                list(&skipped),
                names.join(", "),
                root.display(),
            )));
        }
        // Receipts go first: when they cannot be written, no verdict is. Should the verdict
        // then fail to save, the same report settles it on the next run.
        added = verify::append(repo, &topic, std::mem::take(&mut receipts))?.0;
        Ok(Value::Null)
    })?;
    Ok(json!({
        "topic": topic,
        "commit": commit,
        "ok": ok,
        "tests": tests,
        "checks": entries,
        "unmatched": unmatched,
        "skipped": skipped,
        "receipts_added": added,
        "written": written["written"],
    }))
}
