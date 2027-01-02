//! End-to-end: run the real binary and check exit codes and output.

use std::process::{Command, Output};

fn bin() -> Command {
    Command::new(env!("CARGO_BIN_EXE_seamdeck"))
}

fn text(o: &Output) -> (String, String) {
    (
        String::from_utf8_lossy(&o.stdout).into_owned(),
        String::from_utf8_lossy(&o.stderr).into_owned(),
    )
}

/// A folder with one Rust file.
fn sample() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("src")).unwrap();
    std::fs::write(dir.path().join("src/main.rs"), "fn main() {}\n").unwrap();
    dir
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
fn usage_errors_exit_2() {
    for args in [
        &["map", "--bogus"][..],
        &["map", "/definitely/not/here"][..],
        &["map", "--module", "nope"][..],
    ] {
        let o = bin().args(args).output().unwrap();
        assert_eq!(o.status.code(), Some(2), "{args:?}: {}", text(&o).1);
    }
}

#[test]
fn runs_without_python_node_or_git_on_path() {
    let (empty, repo) = (tempfile::tempdir().unwrap(), sample());
    let o = bin()
        .env_clear()
        .env("PATH", empty.path())
        .arg("map")
        .current_dir(repo.path())
        .output()
        .unwrap();
    let (out, err) = text(&o);
    assert_eq!(o.status.code(), Some(0), "{out}{err}");
    assert!(out.contains("entry src/main.rs"), "{out}");
}

/// `seamdeck … | head -1`: the reader leaves early. No panic, and the exit code still answers.
#[test]
fn a_closed_pipe_keeps_the_exit_code() {
    let repo = sample();
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let o = bin()
        .arg("map")
        .current_dir(repo.path())
        .stdout(writer)
        .output()
        .unwrap();
    let (_, err) = text(&o);
    assert_eq!(o.status.code(), Some(0), "{err}");
    assert!(!err.contains("panicked"), "{err}");
}
