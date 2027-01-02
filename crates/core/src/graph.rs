//! History graph: which files change together, and which issues a file was changed for.
//! A history unit is one first-parent step of the default branch (merge, squash or plain commit).
//! Source edges and Git history, cached outside the repository.

mod architecture;
mod navigation;

pub use architecture::Architecture;
pub use navigation::GraphAnswer;
mod structure;

pub(crate) fn dependency_witnesses(root: &Path, anchors: &[&str]) -> Vec<(String, String, bool)> {
    structure::dependency_witnesses(root, anchors)
}

use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::repo::{git, git_bytes};

/// A unit touching more files than this (release merge, reformat) says nothing about pairs.
const MAX_UNIT_FILES: usize = 30;
const MAX_ANSWER: usize = 2048;
const VERSION: u32 = 3;
const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Default, Serialize, Deserialize)]
struct Cache {
    version: u32,
    head: String,
    units: Vec<Unit>,
    source: Option<(String, structure::Structure)>,
}

#[derive(Serialize, Deserialize)]
struct Unit {
    refs: Vec<String>,
    files: Vec<String>,
}

pub struct Graph {
    units: Vec<Unit>,
    structure: structure::Structure,
}

/// The branch history is read from: the remote's default branch, else what is checked out.
fn tip(root: &Path) -> Result<String, String> {
    ["refs/remotes/origin/HEAD", "HEAD"]
        .iter()
        .find_map(|r| git(root, &["rev-parse", "--verify", "--quiet", r]))
        .map(|s| s.trim().to_owned())
        .ok_or_else(|| "no commits to read".to_owned())
}

/// `#12`, `!7`, `.../issues/12`, `.../work_items/12`, `.../merge_requests/7`.
fn refs_in(message: &str) -> Vec<String> {
    let mut found = BTreeSet::new();
    for word in message.split(|c: char| c.is_whitespace() || "()[],;:'\"".contains(c)) {
        let word = word.trim_end_matches(['.', '?']);
        let (sigil, tail) = if let Some((_, t)) = word.rsplit_once('#') {
            ('#', t)
        } else if let Some((_, t)) = word.rsplit_once('!') {
            ('!', t)
        } else if let Some((head, t)) = word.rsplit_once('/') {
            if head.ends_with("issues") || head.ends_with("work_items") {
                ('#', t)
            } else if head.ends_with("merge_requests") || head.ends_with("pull") {
                ('!', t)
            } else {
                continue;
            }
        } else {
            continue;
        };
        if !tail.is_empty() && tail.len() <= 7 && tail.bytes().all(|b| b.is_ascii_digit()) {
            found.insert(format!("{sigil}{tail}"));
        }
    }
    found.into_iter().collect()
}

/// New units in `range`, oldest first. Records are `\x01 message \x02 file\0file\0`.
fn read_units(root: &Path, range: &str) -> Result<Vec<Unit>, String> {
    let out = git_bytes(
        root,
        &[
            "log",
            "--first-parent",
            "--diff-merges=first-parent",
            "--reverse",
            "--no-renames",
            "--name-only",
            "-z",
            "--format=%x01%B%x02",
            range,
        ],
        MAX_CACHE_BYTES,
    )
    .ok_or("could not inspect graph history within the read limit")?;
    let out = String::from_utf8_lossy(&out);
    Ok(out
        .split('\u{1}')
        .filter_map(|record| {
            let (message, names) = record.split_once('\u{2}')?;
            let files: Vec<String> = names
                .split('\0')
                .map(|f| f.trim_start_matches('\n'))
                .filter(|f| !f.is_empty())
                .map(str::to_owned)
                .collect();
            (!files.is_empty()).then(|| Unit {
                refs: refs_in(message),
                files,
            })
        })
        .collect())
}

/// `$XDG_CACHE_HOME/seamdeck`, else `~/.cache/seamdeck`; `%LOCALAPPDATA%` on Windows.
pub fn cache_dir() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CACHE_HOME")
        .or_else(|| std::env::var_os("LOCALAPPDATA"))
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|h| h.join(".cache")))?;
    Some(base.join("seamdeck"))
}

fn load_cache(path: &Path) -> Option<Cache> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_CACHE_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(MAX_CACHE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_CACHE_BYTES {
        return None;
    }
    serde_json::from_slice(&bytes)
        .ok()
        .filter(|cache: &Cache| cache.version == VERSION)
}

fn write_cache(path: &Path, cache: &Cache) -> Option<()> {
    let dir = path.parent()?;
    let mut salt = [0; 8];
    getrandom::fill(&mut salt).ok()?;
    let temp = dir.join(format!(".graph-{:016x}.tmp", u64::from_le_bytes(salt)));
    let bytes = serde_json::to_vec(cache).ok()?;
    if bytes.len() as u64 > MAX_CACHE_BYTES {
        return None;
    }
    fs::create_dir_all(dir).ok()?;
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp)
        .ok()?;
    let result = file.write_all(&bytes);
    drop(file);
    let install = result.and_then(|()| fs::rename(&temp, path));
    if install.is_err() {
        let _ = fs::remove_file(temp);
    }
    install.ok()
}

impl Graph {
    /// Read the history of `root`, reusing `cache_dir` only along the same first-parent line.
    pub fn load(root: &Path, cache_dir: Option<&Path>) -> Result<Self, String> {
        let head = tip(root).unwrap_or_default();
        let file = cache_dir.map(|d| {
            let key = Sha256::digest(root.to_string_lossy().as_bytes());
            let name: String = key.iter().take(12).map(|b| format!("{b:02x}")).collect();
            d.join(format!("graph-{name}.json"))
        });
        let mut cache: Cache = file.as_deref().and_then(load_cache).unwrap_or_default();
        let source = structure::scope_key(root);
        let history_changed = cache.head != head;
        if history_changed {
            // A merged side branch is an ancestor, but its commits must not survive as
            // separate units when the new history only follows first parents.
            let known = !cache.head.is_empty()
                && !head.is_empty()
                && git(root, &["rev-list", "--first-parent", &head])
                    .is_some_and(|chain| chain.lines().any(|id| id == cache.head));
            if known {
                let range = format!("{}..{head}", cache.head);
                cache.units.extend(read_units(root, &range)?);
            } else if head.is_empty() {
                cache.units.clear();
            } else {
                cache.units = read_units(root, &head)?;
            }
            cache.head = head;
        }
        let source_changed = cache.source.as_ref().map(|(key, _)| key) != source.as_ref();
        if source_changed {
            cache.source = source.map(|key| (key, structure::Structure::build(root)));
        }
        cache.version = VERSION;
        if let Some(f) = &file
            && (history_changed || source_changed)
        {
            let _ = write_cache(f, &cache);
        }
        Ok(Self {
            units: cache.units,
            structure: cache
                .source
                .map_or_else(|| structure::Structure::build(root), |(_, source)| source),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(root: &Path, args: &[&str]) {
        let mut all = vec!["-c", "user.name=t", "-c", "user.email=t@t"];
        all.extend_from_slice(args);
        assert!(git(root, &all).is_some(), "git {args:?}");
    }

    fn commit(root: &Path, message: &str, files: &[&str]) {
        for f in files {
            let path = root.join(f);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            let old = std::fs::read_to_string(&path).unwrap_or_default();
            std::fs::write(&path, format!("{old}{message}\n")).unwrap();
        }
        run(root, &["add", "-A"]);
        run(root, &["commit", "-qm", message]);
    }

    fn repo(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("sd-graph-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        run(&root, &["init", "-q", "-b", "main"]);
        root
    }

    #[test]
    fn ranks_files_that_change_together_and_names_the_issues() {
        let root = repo("rank");
        commit(&root, "feat: draft (#3)", &["src/draft.rs", "src/price.rs"]);
        commit(
            &root,
            "fix: see issues/9",
            &["src/draft.rs", "src/price.rs"],
        );
        commit(&root, "chore: other", &["src/draft.rs", "web/form.ts"]);
        commit(&root, "docs: alone", &["src/unrelated.rs"]);
        let graph = Graph::load(&root, None).unwrap();
        let why = graph.navigate(&["src/draft.rs".into()]).unwrap();
        assert!(why.contains("src/price.rs  changed together, 2 history units"));
        assert!(why.contains("web/form.ts  changed together, 1 history units"));
        assert!(why.contains("src/unrelated.rs  same folder only"));
        for reference in ["#9", "#3"] {
            let result = graph.navigate(&[reference.into()]).unwrap();
            assert!(result.lines().next().unwrap().contains("src/draft.rs"));
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn issue_path_prefers_two_imports_over_one_expensive_cochange() {
        let root = repo("weighted-issue-path");
        fs::write(root.join("a.ts"), "import './middle';\n").unwrap();
        fs::write(root.join("middle.ts"), "import './destination';\n").unwrap();
        commit(
            &root,
            "base",
            &["a.ts", "middle.ts", "destination.ts", "z.ts"],
        );
        commit(&root, "issue #21", &["a.ts", "z.ts"]);
        commit(&root, "history overlap", &["z.ts", "destination.ts"]);
        let graph = Graph::load(&root, None).unwrap();
        let units = graph.units.iter().filter(|u| u.refs == ["#21"]).count();
        assert_eq!(units, 1);
        let answer = graph
            .path_with_records(&root, "#21", "destination.ts")
            .unwrap();
        let files: Vec<_> = answer.links.iter().map(|link| link.to.as_str()).collect();
        assert_eq!(
            files,
            ["a.ts", "middle.ts", "destination.ts"],
            "{}",
            answer.text
        );
        assert!(!answer.text.contains("changed together"));
        let _ = fs::remove_dir_all(root);
    }

    /// Write each `(file, imports)` and commit it alone, so history adds no link between them.
    fn linked(root: &Path, files: &[(String, Vec<String>)]) {
        for (file, imports) in files {
            let source: String = imports
                .iter()
                .map(|i| format!("import './{i}';\n"))
                .collect();
            fs::write(root.join(format!("{file}.ts")), source).unwrap();
            commit(root, "file", &[&format!("{file}.ts")]);
        }
    }

    fn stops(graph: &Graph, from: &str, to: &str) -> Vec<String> {
        let answer = graph.path(from, to).unwrap();
        answer.links.into_iter().map(|link| link.to).collect()
    }

    #[test]
    fn a_route_is_found_past_hundreds_of_cheaper_files() {
        let root = repo("wide-route");
        let noise: Vec<_> = (0..600).map(|i| format!("n{i}")).collect();
        for file in &noise {
            fs::write(root.join(format!("{file}.ts")), "export {};\n").unwrap();
        }
        run(&root, &["add", "-A"]);
        run(&root, &["commit", "-qm", "noise"]);
        let step = |file: &str, next: &str| (file.to_owned(), vec![next.to_owned()]);
        linked(
            &root,
            &[
                ("target".to_owned(), vec![]),
                step("far3", "target"),
                step("far2", "far3"),
                step("far1", "far2"),
                (
                    "start".to_owned(),
                    noise.into_iter().chain(["far1".to_owned()]).collect(),
                ),
            ],
        );
        let graph = Graph::load(&root, None).unwrap();
        assert_eq!(
            stops(&graph, "start.ts", "target.ts"),
            ["far1.ts", "far2.ts", "far3.ts", "target.ts"]
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_costlier_start_with_fewer_steps_still_reaches_the_step_limit() {
        // Two imports to `mid` are cheaper than the one shared commit, but leave the target 8 steps away.
        let root = repo("step-limit");
        let step = |file: &str, next: &str| (file.to_owned(), vec![next.to_owned()]);
        linked(
            &root,
            &[
                ("target".to_owned(), vec![]),
                step("m5", "target"),
                step("m4", "m5"),
                step("m3", "m4"),
                step("m2", "m3"),
                step("m1", "m2"),
                step("mid", "m1"),
                step("via", "mid"),
                step("start", "via"),
            ],
        );
        commit(&root, "together", &["start.ts", "mid.ts"]);
        let graph = Graph::load(&root, None).unwrap();
        assert_eq!(stops(&graph, "start.ts", "mid.ts"), ["via.ts", "mid.ts"]);
        assert_eq!(
            stops(&graph, "start.ts", "target.ts"),
            [
                "mid.ts",
                "m1.ts",
                "m2.ts",
                "m3.ts",
                "m4.ts",
                "m5.ts",
                "target.ts"
            ]
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn cache_discards_side_branch_units_after_switching_to_a_merge() {
        let root = repo("first-parent-switch");
        commit(&root, "base", &["a.rs"]);
        run(&root, &["checkout", "-qb", "side"]);
        commit(&root, "side #71", &["b.rs", "c.rs"]);
        let dir = root.join(".git").join("graph-cache");
        let branch = Graph::load(&root, Some(&dir)).unwrap();
        assert!(branch.units.iter().any(|u| u.refs == ["#71"]));
        run(&root, &["checkout", "-q", "main"]);
        commit(&root, "main", &["d.rs"]);
        run(
            &root,
            &["merge", "-q", "--no-ff", "-m", "integrated !84", "side"],
        );
        let warm = Graph::load(&root, Some(&dir)).unwrap();
        let cold = Graph::load(&root, None).unwrap();
        assert_eq!(
            serde_json::to_value(&warm.units).unwrap(),
            serde_json::to_value(&cold.units).unwrap()
        );
        assert!(!warm.units.iter().any(|u| u.refs == ["#71"]));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_merge_counts_as_one_unit_and_cache_follows_new_commits() {
        let root = repo("merge");
        commit(&root, "start", &["a.rs"]);
        run(&root, &["checkout", "-qb", "side"]);
        commit(&root, "one", &["b.rs"]);
        commit(&root, "two", &["c.rs"]);
        run(&root, &["checkout", "-q", "main"]);
        run(
            &root,
            &["merge", "-q", "--no-ff", "-m", "Merge side !4", "side"],
        );
        let cache = root.join(".git/test-cache");
        let first = Graph::load(&root, Some(&cache)).unwrap();
        assert!(
            first
                .navigate(&["b.rs".into()])
                .unwrap()
                .contains("c.rs  changed together, 1 history units")
        );
        assert_eq!(first.units.iter().filter(|u| u.refs == ["!4"]).count(), 1);
        commit(&root, "later", &["b.rs", "c.rs"]);
        let next = Graph::load(&root, Some(&cache)).unwrap();
        assert!(
            next.navigate(&["b.rs".into()])
                .unwrap()
                .contains("c.rs  changed together, 2 history units")
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn navigation_traces_imports_aliases_reexports_and_locale_keys() {
        let root = repo("navigation");
        for (file, source) in [
            (
                "tsconfig.json",
                r#"{"compilerOptions":{"paths":{"@app/*":["./src/*"],},},}"#,
            ),
            (
                "src/App.tsx",
                "// import './skip';\nimport { submit } from '@app/orders';\nconst t = useTranslations('orderApp');\nt('draft.save');\nsubmit();\n",
            ),
            (
                "src/orders/index.ts",
                "export { submit } from './submit';\n",
            ),
            (
                "src/orders/submit.ts",
                "export const submit = () => true;\n",
            ),
            ("src/skip.ts", "export const skip = 1;\n"),
            ("src/orders/submit.test.ts", "import './submit';\n"),
            ("locales/vi/order-app.json", r#"{"draft":{"save":"Lưu"}}"#),
            ("elsewhere/unlinked.ts", "export const missing = true;\n"),
        ] {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, source).unwrap();
        }
        run(&root, &["add", "."]);
        run(&root, &["commit", "-qm", "fixture"]);
        // The first unit carries no discriminating history; assert specific structural witnesses.
        let graph = Graph::load(&root, None).unwrap();
        let answer = graph.navigate(&["src/App.tsx".into()]).unwrap();
        assert!(
            answer.contains("src/orders/index.ts  imports, src/App.tsx:2"),
            "{answer}"
        );
        assert!(
            answer.contains("locales/vi/order-app.json  uses locale, src/App.tsx:4"),
            "{answer}"
        );
        let route = graph.route("src/App.tsx", "src/orders/submit.ts").unwrap();
        assert!(
            route.contains("re-exports, src/orders/index.ts:1"),
            "{route}"
        );
        assert!(!route.contains("submit.test.ts"), "{route}");
        let answer = graph.navigate(&["src/orders/submit.ts".into()]).unwrap();
        let (runtime, tests) = answer.split_once("Tests (separate):").unwrap();
        assert!(!runtime.contains("submit.test.ts"));
        assert!(tests.contains("submit.test.ts"));
        assert!(
            !graph.structure.files["src/App.tsx"]
                .iter()
                .any(|link| link.target == "src/skip.ts")
        );
        assert!(graph.route("src/App.tsx", "../outside").is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn dirty_worktree_never_reuses_committed_imports() {
        let root = repo("dirty-graph");
        commit(&root, "start", &["src/a.ts", "src/b.ts", "src/c.ts"]);
        std::fs::write(root.join("src/a.ts"), "import './b';\n").unwrap();
        run(&root, &["add", "."]);
        run(&root, &["commit", "-qm", "import b"]);
        let cache = root.join(".git/graph-test-cache");
        let first = Graph::load(&root, Some(&cache)).unwrap();
        assert_eq!(first.structure.files["src/a.ts"][0].target, "src/b.ts");
        std::fs::write(root.join("src/a.ts"), "import './c';\n").unwrap();
        let second = Graph::load(&root, Some(&cache)).unwrap();
        assert_eq!(second.structure.files["src/a.ts"][0].target, "src/c.ts");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn clean_status_does_not_hide_flagged_source_changes_from_graph() {
        let root = repo("hidden-source-graph");
        commit(&root, "start", &["src/a.ts", "src/b.ts", "src/c.ts"]);
        std::fs::write(root.join("src/a.ts"), "import './b';\n").unwrap();
        run(&root, &["add", "."]);
        run(&root, &["commit", "-qm", "import b"]);
        let cache = root.join(".git/graph-test-cache");
        let first = Graph::load(&root, Some(&cache)).unwrap();
        assert_eq!(first.structure.files["src/a.ts"][0].target, "src/b.ts");
        run(&root, &["update-index", "--assume-unchanged", "src/a.ts"]);
        std::fs::write(root.join("src/a.ts"), "import './c';\n").unwrap();
        assert!(git(&root, &["status", "--porcelain"]).unwrap().is_empty());
        let second = Graph::load(&root, Some(&cache)).unwrap();
        assert_eq!(second.structure.files["src/a.ts"][0].target, "src/c.ts");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_long_answer_is_cut_and_says_so() {
        let root = repo("bounded");
        let folder = "scope".repeat(28);
        let file_names: Vec<_> = (0..12)
            .map(|i| format!("{folder}/a{i}{}.ts", "n".repeat(120)))
            .collect();
        let files: Vec<_> = file_names.iter().map(String::as_str).collect();
        commit(&root, "fixture", &files);
        let text = Graph::load(&root, None)
            .unwrap()
            .navigate(&file_names[..8])
            .unwrap();
        assert!(text.len() <= MAX_ANSWER, "{}", text.len());
        assert!(text.contains("truncated"));
        let _ = std::fs::remove_dir_all(root);
    }
}
