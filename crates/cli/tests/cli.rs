//! End-to-end: run the real binary and check exit codes and output.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn bin() -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_seamdeck"));
    command.env("SEAMDECK_LEGACY_INSIGHT", "1");
    command
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap()
}

fn demo() -> PathBuf {
    repo_root().join("fixtures/insight-demo")
}

fn text(o: &Output) -> (String, String) {
    (
        String::from_utf8_lossy(&o.stdout).into_owned(),
        String::from_utf8_lossy(&o.stderr).into_owned(),
    )
}

fn git(dir: &Path, args: &[&str]) {
    let st = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .status()
        .unwrap();
    assert!(st.success(), "git {args:?}");
}

#[test]
fn version() {
    let o = bin().arg("--version").output().unwrap();
    assert!(o.status.success());
    assert_eq!(
        text(&o).0.trim(),
        format!("seamdeck {}", env!("CARGO_PKG_VERSION"))
    );
}

#[test]
fn validate_demo_reports_counts_and_exactly_one_broken_file() {
    let o = bin().arg("validate").arg(demo()).output().unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(1), "{out}{err}");
    assert!(
        out.contains("topics: 3, checks: 20 (3 retired), invalid files: 1, errors: 1"),
        "{out}"
    );
    assert_eq!(err.matches("error:").count(), 1, "{err}");
    assert!(err.contains("broken-draft/insight.json#: [json]"), "{err}");
}

#[test]
fn validate_a_single_valid_file_passes() {
    let f = demo().join("docs/insights/csv-export/insight.json");
    let o = bin().arg("validate").arg(f).output().unwrap();
    assert_eq!(o.status.code(), Some(0));
    assert!(
        text(&o)
            .0
            .contains("topics: 1, checks: 7 (1 retired), invalid files: 0, errors: 0")
    );
}

#[test]
fn validate_prints_file_pointer_and_rule_for_semantic_errors() {
    let tmp = tempfile::tempdir().unwrap();
    let f = tmp.path().join("insight.json");
    fs::write(&f, r#"{"version":1,"topic":"AB","refs":[],"brief":{"goal":"g"},
        "checks":[{"id":"CHK-AB-01","text":"t","layer":"be","how":"h","status":"pass","evidence":[]}],
        "open_items":[],"decisions":[]}"#).unwrap();
    let o = bin().arg("validate").arg(&f).output().unwrap();
    let (_, err) = text(&o);
    assert_eq!(o.status.code(), Some(1));
    assert!(err.contains("#/checks/0/evidence: [BR-N03]"), "{err}");
    assert!(err.contains("#/checks/0/checked_at: [BR-N03]"), "{err}");
    assert!(err.contains("#/checks/0/by: [BR-S02]"), "{err}");
}

#[test]
fn usage_errors_exit_2() {
    let o = bin()
        .args(["validate", "/definitely/not/here"])
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(2));
    let tmp = tempfile::tempdir().unwrap();
    let o = bin().arg("validate").arg(tmp.path()).output().unwrap();
    assert_eq!(
        o.status.code(),
        Some(2),
        "explicit path with nothing in it is an error"
    );
    let o = bin().args(["validate", "--bogus"]).output().unwrap();
    assert_eq!(o.status.code(), Some(2));
}

#[test]
fn default_scan_with_no_insights_dir_is_ok_and_empty() {
    let tmp = tempfile::tempdir().unwrap();
    let o = bin()
        .arg("validate")
        .current_dir(tmp.path())
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(0));
    assert!(text(&o).0.contains("topics: 0, checks: 0"));
}

#[test]
fn default_scan_reads_docs_insights_under_cwd() {
    let o = bin().arg("validate").current_dir(demo()).output().unwrap();
    assert_eq!(o.status.code(), Some(1));
    assert!(text(&o).0.contains("topics: 3, checks: 20"));
}

#[test]
fn runs_without_python_or_node_on_path() {
    let empty = tempfile::tempdir().unwrap();
    let o = bin()
        .env_clear()
        .env("SEAMDECK_LEGACY_INSIGHT", "1")
        .env("PATH", empty.path())
        .arg("validate")
        .arg(demo())
        .output()
        .unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(1), "{out}{err}");
    assert!(out.contains("topics: 3, checks: 20"));
}

#[test]
fn against_fails_with_the_vanished_id() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    git(dir, &["init", "-q"]);
    let target = dir.join("docs/insights");
    fs::create_dir_all(&target).unwrap();
    let src = demo().join("docs/insights/csv-export");
    let dst = target.join("csv-export");
    fs::create_dir_all(&dst).unwrap();
    fs::copy(src.join("insight.json"), dst.join("insight.json")).unwrap();
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", "base"]);

    // an "agent" rewrites the file and drops CHK-EX-02
    let p = dst.join("insight.json");
    let mut v: text_edit::V = text_edit::load(&p);
    v.drop_check("CHK-EX-02");
    fs::write(&p, v.0).unwrap();
    git(dir, &["commit", "-q", "-am", "regenerate"]);

    let o = bin()
        .args(["validate", "--against", "HEAD~1"])
        .current_dir(dir)
        .output()
        .unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(1), "{out}{err}");
    assert!(err.contains("CHK-EX-02"), "{err}");

    let o = bin()
        .args(["validate", "--against", "HEAD"])
        .current_dir(dir)
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(0), "{}", text(&o).1);

    let o = bin()
        .args(["validate", "--against", "nope"])
        .current_dir(dir)
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(2));
}

/// A temp git repo with `docs/insights/<dir>/insight.json` copies of the demo topics, committed.
fn demo_repo(dirs: &[&str]) -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    git(tmp.path(), &["init", "-q"]);
    for d in dirs {
        let dst = tmp.path().join("docs/insights").join(d);
        fs::create_dir_all(&dst).unwrap();
        fs::copy(
            demo().join("docs/insights").join(d).join("insight.json"),
            dst.join("insight.json"),
        )
        .unwrap();
    }
    git(tmp.path(), &["add", "-A"]);
    git(tmp.path(), &["commit", "-q", "-m", "base"]);
    tmp
}

#[test]
fn s5_warnings_go_to_stderr_and_keep_exit_code_0() {
    let tmp = tempfile::tempdir().unwrap();
    let f = tmp.path().join("insight.json");
    fs::write(
        &f,
        r#"{"version":2,"topic":"AB","refs":[],"brief":{"goal":"g","mood":"x"},
        "checks":[],"open_items":[],"decisions":[],"future":1}"#,
    )
    .unwrap();
    let o = bin().arg("validate").arg(&f).output().unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(0), "{out}{err}");
    assert!(err.contains("warning: "), "{err}");
    assert!(err.contains("#/version: [newer-version]"), "{err}");
    assert!(err.contains("#/future: [unknown-field]"), "{err}");
    assert!(err.contains("#/brief/mood: [unknown-field]"), "{err}");
    assert!(!err.contains("error:"), "{err}");
    assert!(out.contains("errors: 0, warnings: 3"), "{out}");
    assert!(!out.contains("warning:"), "stdout stays clean: {out}");
}

#[test]
fn s5_s9_errors_still_exit_1_and_are_printed_next_to_warnings() {
    let tmp = tempfile::tempdir().unwrap();
    let f = tmp.path().join("insight.json");
    fs::write(
        &f,
        r#"{"version":1,"topic":"AB","refs":[],"brief":{"goal":"g","actors":null},
        "checks":[],"open_items":[],"decisions":[],"future":1}"#,
    )
    .unwrap();
    let o = bin().arg("validate").arg(&f).output().unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(1), "{out}{err}");
    assert!(
        err.contains("error: ") && err.contains("#/brief/actors: [null]"),
        "{err}"
    );
    assert!(
        err.contains("warning: ") && err.contains("[unknown-field]"),
        "{err}"
    );
    assert!(out.contains("errors: 1, warnings: 1"), "{out}");
}

#[test]
fn s7_text_change_warns_and_exits_0_but_a_deleted_topic_exits_1() {
    let repo = demo_repo(&["csv-export", "email-digest"]);
    let dir = repo.path();

    // same id, different text: warning only
    let p = dir.join("docs/insights/csv-export/insight.json");
    let src = fs::read_to_string(&p).unwrap();
    let first_text = src
        .lines()
        .find(|l| l.trim_start().starts_with("\"text\": "))
        .unwrap()
        .to_string();
    let comma = if first_text.ends_with(',') { "," } else { "" };
    let changed = format!("      \"text\": \"a different check\"{comma}");
    fs::write(&p, src.replacen(&first_text, &changed, 1)).unwrap();
    let o = bin()
        .args(["validate", "--against", "HEAD"])
        .current_dir(dir)
        .output()
        .unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(0), "{out}{err}");
    assert!(
        err.contains("warning: ") && err.contains("[check-text-changed]"),
        "{err}"
    );
    assert!(!err.contains("error:"), "{err}");

    // a whole topic file removed: one BR-Q01 error per id
    git(dir, &["checkout", "-q", "--", "."]);
    fs::remove_dir_all(dir.join("docs/insights/email-digest")).unwrap();
    let o = bin()
        .args(["validate", "--against", "HEAD"])
        .current_dir(dir)
        .output()
        .unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(1), "{out}{err}");
    let ids = err.matches("error: ").count();
    assert!(ids >= 2, "one error per vanished id: {err}");
    assert!(
        err.contains("[BR-Q01]") && err.contains("email-digest/insight.json"),
        "{err}"
    );

    // ... also when it was the only topic and the scan is now empty (not a usage error)
    let repo = demo_repo(&["email-digest"]);
    fs::remove_dir_all(repo.path().join("docs/insights/email-digest")).unwrap();
    let o = bin()
        .args(["validate", "--against", "HEAD"])
        .current_dir(repo.path())
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(1), "{}{}", text(&o).0, text(&o).1);
}

#[test]
fn schema_command_writes_files_identical_to_the_committed_ones() {
    let tmp = tempfile::tempdir().unwrap();
    let o = bin()
        .arg("schema")
        .arg("--out")
        .arg(tmp.path())
        .output()
        .unwrap();
    assert!(o.status.success(), "{}", text(&o).1);
    for rel in ["insight.schema.json", "ts/Insight.ts", "ts/Check.ts"] {
        assert_eq!(
            fs::read_to_string(tmp.path().join(rel)).unwrap(),
            fs::read_to_string(repo_root().join("schema").join(rel)).unwrap(),
            "{rel} differs: run `cargo run -- schema` and commit schema/"
        );
    }
}

/// Tiny text-level helper so the CLI test crate does not need serde_json.
mod text_edit {
    use std::path::Path;

    pub struct V(pub String);

    pub fn load(p: &Path) -> V {
        V(std::fs::read_to_string(p).unwrap())
    }

    impl V {
        /// Remove the check object whose `"id"` line matches (canonical, one key per line).
        pub fn drop_check(&mut self, id: &str) {
            let needle = format!("\"id\": \"{id}\"");
            let lines: Vec<&str> = self.0.lines().collect();
            let at = lines
                .iter()
                .position(|l| l.contains(&needle))
                .expect("id present");
            let start = (0..=at).rev().find(|&i| lines[i] == "    {").unwrap();
            let end = (at..lines.len())
                .find(|&i| lines[i] == "    }," || lines[i] == "    }")
                .unwrap();
            let mut kept: Vec<&str> = lines[..start].to_vec();
            kept.extend(&lines[end + 1..]);
            self.0 = kept.join("\n") + "\n";
        }
    }
}

/// Review round 1: the ref is resolved even when the scan finds no topic at all.
#[test]
fn against_resolves_the_ref_even_with_nothing_to_compare() {
    let repo = tempfile::tempdir().unwrap();
    git(repo.path(), &["init", "-q"]);
    fs::write(repo.path().join("README"), "x").unwrap();
    git(repo.path(), &["add", "-A"]);
    git(repo.path(), &["commit", "-q", "-m", "init"]);
    let run = |r: &str| {
        bin()
            .args(["validate", "--against", r])
            .current_dir(repo.path())
            .output()
            .unwrap()
    };
    assert_eq!(run("no-such-ref").status.code(), Some(2));
    assert_eq!(run("HEAD").status.code(), Some(0));
    let outside = tempfile::tempdir().unwrap();
    let o = bin()
        .args(["validate", "--against", "HEAD"])
        .current_dir(outside.path())
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(2), "{:?}", text(&o));
}

#[cfg(unix)]
#[test]
fn default_scan_refuses_a_symlinked_docs_dir() {
    let outside = tempfile::tempdir().unwrap();
    fs::create_dir_all(outside.path().join("insights/x")).unwrap();
    fs::copy(
        demo().join("docs/insights/csv-export/insight.json"),
        outside.path().join("insights/x/insight.json"),
    )
    .unwrap();
    let cwd = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), cwd.path().join("docs")).unwrap();
    let o = bin()
        .arg("validate")
        .current_dir(cwd.path())
        .output()
        .unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(2), "{out}{err}");
    assert!(err.contains("refusing to follow a symlink"), "{err}");
}

#[test]
fn gate_exits_1_on_violations_0_when_ok_and_2_on_usage() {
    let tmp = demo_repo(&["login-rate-limit", "email-digest"]);
    let run = |args: &[&str]| {
        let o = bin().args(args).current_dir(tmp.path()).output().unwrap();
        let (out, err) = text(&o);
        (o.status.code(), out, err)
    };
    // `git init` without -b: name the base explicitly.
    let base = {
        let o = Command::new("git")
            .args(["-C", tmp.path().to_str().unwrap(), "rev-parse", "HEAD"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&o.stdout).trim().to_owned()
    };
    let (code, out, err) = run(&["gate", "--topic", "RL", "--mode", "lite", "--base", &base]);
    assert_eq!(code, Some(1), "{out}{err}");
    assert!(out.contains("✗ [open.blocker] OI-01"), "{out}");
    assert!(out.contains("not ok: 2 violation(s)"), "{out}");
    let (code, out, _) = run(&["gate", "--topic", "RL", "--base", &base, "--json"]);
    assert_eq!(code, Some(1));
    let v: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(v["ok"], false);
    let (code, out, err) = run(&["gate", "--topic", "DG", "--mode", "lite", "--base", &base]);
    assert_eq!(code, Some(0), "{out}{err}");
    let (code, _, err) = run(&["gate", "--topic", "NOPE", "--base", &base]);
    assert_eq!(code, Some(2));
    assert!(err.contains("NOPE"), "{err}");
    let (code, _, err) = run(&["gate", "--topic", "RL", "--base", "nope"]);
    assert_eq!(code, Some(2));
    assert!(err.contains("unknown git ref `nope`"), "{err}");
}

#[test]
fn export_and_prompt_print_to_stdout() {
    let tmp = demo_repo(&["login-rate-limit"]);
    let o = bin()
        .args(["export", "--topic", "RL", "--format", "csv"])
        .current_dir(tmp.path())
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(0));
    assert!(o.stdout.starts_with("\u{feff}ID,Check,".as_bytes()));
    let o = bin()
        .args(["prompt", "--ref", "demo#12"])
        .current_dir(tmp.path())
        .output()
        .unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(0), "{err}");
    assert!(out.contains("Record zero or one"), "{out}");
    assert!(!out.contains("seamdeck gate"), "{out}");
}

/// `seamdeck … | head -1`: the reader leaves early. No panic, and the exit code still answers.
#[test]
fn a_closed_pipe_keeps_the_exit_code() {
    let closed = || {
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        writer
    };
    // The demo has one broken file, so `validate` exits 1 and writes to stdout and stderr.
    let o = bin()
        .arg("validate")
        .arg(demo())
        .stdout(closed())
        .output()
        .unwrap();
    let (_, err) = text(&o);
    assert_eq!(o.status.code(), Some(1), "{err}");
    assert!(!err.contains("panicked"), "{err}");
    let status = bin()
        .arg("validate")
        .arg(demo())
        .stdout(closed())
        .stderr(closed())
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(1));
}
