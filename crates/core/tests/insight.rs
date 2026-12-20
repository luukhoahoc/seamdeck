//! Insight commands: read, file, stale, forRef, delete (BR-I01..I04, BR-N08, BR-N09, AC-I01..I03,
//! AC-I10, AC-N05).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use seamdeck_core::insight;
use seamdeck_core::work::WorkError;
use serde_json::{Value, json};

fn demo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/insight-demo")
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap().flatten() {
        let t = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &t);
        } else {
            fs::copy(e.path(), t).unwrap();
        }
    }
}

/// A copy of the demo project in a temp dir.
fn project() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    copy_dir(&demo().join("docs"), &d.path().join("docs"));
    d
}

fn insights(p: &Path) -> PathBuf {
    p.join("docs/insights")
}

fn topic_ids(v: &Value) -> Vec<String> {
    v["topics"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["insight"]["topic"].as_str().unwrap().to_owned())
        .collect()
}

fn error_files(v: &Value) -> Vec<String> {
    v["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["file"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn read_shows_valid_topics_and_one_card_per_bad_file() {
    let d = project();
    let v = insight::read(d.path()).unwrap();
    assert_eq!(topic_ids(&v), ["EX", "DG", "RL"]);
    assert_eq!(error_files(&v), ["broken-draft/insight.json"]);
    assert!(!v["errors"][0]["diagnostics"].as_array().unwrap().is_empty());
    let csv = &v["topics"][0];
    assert_eq!(csv["file"], "csv-export/insight.json");
    assert_eq!(csv["diagrams"], json!(["export-sequence.mmd"]));
    // a project without docs/insights is empty, not an error
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(insight::read(empty.path()).unwrap()["topics"], json!([]));
}

#[test]
fn charts_are_listed_and_readable() {
    let d = project();
    let dir = insights(d.path()).join("csv-export/charts");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("flow.mmd"), "xychart-beta\n").unwrap();
    fs::write(dir.join("shot.png"), b"\x89PNG\r\n\x1a\n").unwrap();

    let v = insight::read(d.path()).unwrap();
    let csv = v["topics"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["file"] == "csv-export/insight.json")
        .unwrap();
    assert_eq!(csv["charts"], json!(["flow.mmd", "shot.png"]));
    assert_eq!(csv["chartsOmitted"], 0);

    let mmd = insight::file(d.path(), "csv-export/charts/flow.mmd").unwrap();
    assert_eq!(mmd["kind"], "mmd");
    let png = insight::file(d.path(), "csv-export/charts/shot.png").unwrap();
    assert_eq!(png["kind"], "png");
}

#[cfg(unix)]
#[test]
fn ac_i01_symlinks_are_never_read() {
    use std::os::unix::fs::symlink;
    let d = project();
    let root = insights(d.path());
    symlink("/etc", root.join("evil")).unwrap();
    symlink("/etc/passwd", root.join("csv-export/diagrams/x.svg")).unwrap();
    fs::create_dir(root.join("linked")).unwrap();
    symlink(
        root.join("csv-export/insight.json"),
        root.join("linked/insight.json"),
    )
    .unwrap();

    let v = insight::read(d.path()).unwrap();
    assert_eq!(topic_ids(&v), ["EX", "DG", "RL"]);
    assert_eq!(
        error_files(&v),
        ["broken-draft/insight.json", "evil", "linked/insight.json"]
    );
    assert_eq!(v["topics"][0]["diagrams"], json!(["export-sequence.mmd"]));
    assert!(!v.to_string().contains("root:"), "no /etc/passwd content");

    let r = insight::file(d.path(), "csv-export/diagrams/x.svg");
    assert!(matches!(r, Err(WorkError::Permission(_))), "{r:?}");
    for bad in [
        "../../../etc/passwd",
        "csv-export/../../x/insight.json",
        "/etc/passwd",
        "csv-export/notes.txt",
        "csv-export",
    ] {
        assert!(
            matches!(insight::file(d.path(), bad), Err(WorkError::Invalid(_))),
            "{bad}"
        );
    }
    let ok = insight::file(d.path(), "csv-export/diagrams/export-sequence.mmd").unwrap();
    assert_eq!(ok["kind"], "mmd");
    assert!(
        ok["text"].as_str().unwrap().contains("sequenceDiagram"),
        "{ok}"
    );

    // the whole root being a link is refused
    let d2 = tempfile::tempdir().unwrap();
    fs::create_dir(d2.path().join("docs")).unwrap();
    symlink(&root, d2.path().join("docs/insights")).unwrap();
    assert!(matches!(
        insight::read(d2.path()),
        Err(WorkError::Permission(_))
    ));
}

#[test]
fn ac_i02_size_and_diagram_limits() {
    let d = project();
    let root = insights(d.path());
    fs::create_dir(root.join("huge")).unwrap();
    fs::write(root.join("huge/insight.json"), vec![b' '; 3 * 1024 * 1024]).unwrap();
    let dia = root.join("login-rate-limit/diagrams");
    for i in 0..61 {
        fs::write(dia.join(format!("extra-{i:02}.mmd")), "graph TD\n").unwrap();
    }
    let v = insight::read(d.path()).unwrap();
    assert_eq!(topic_ids(&v), ["EX", "DG", "RL"]);
    let huge = v["errors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["file"] == "huge/insight.json")
        .unwrap();
    assert!(huge.to_string().contains("2 MB"), "{huge}");
    let lr = &v["topics"][2];
    assert_eq!(lr["diagrams"].as_array().unwrap().len(), 60);
    assert_eq!(lr["diagramsOmitted"], 2);
}

#[test]
fn ac_i03_newer_version_still_shows_with_a_warning() {
    let d = project();
    let f = insights(d.path()).join("email-digest/insight.json");
    let mut doc: Value = serde_json::from_str(&fs::read_to_string(&f).unwrap()).unwrap();
    doc["version"] = json!(2);
    doc["futureField"] = json!({"x": 1});
    fs::write(&f, doc.to_string()).unwrap();
    let v = insight::read(d.path()).unwrap();
    let ed = v["topics"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["insight"]["topic"] == "DG")
        .unwrap();
    let rules: Vec<&str> = ed["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["rule"].as_str().unwrap())
        .collect();
    assert!(rules.contains(&"newer-version"), "{rules:?}");
    assert!(!ed["insight"]["checks"].as_array().unwrap().is_empty());
}

#[test]
fn br_n09_for_ref() {
    let d = project();
    let v = insight::for_ref(d.path(), "demo!41").unwrap();
    assert_eq!(topic_ids(&v), ["EX"]);
    assert_eq!(
        insight::for_ref(d.path(), "demo!999").unwrap()["topics"],
        json!([])
    );
}

#[test]
fn for_ref_matches_url_with_project_path_and_group_path() {
    let d = project();
    let f = insights(d.path()).join("login-rate-limit/insight.json");
    let mut doc: Value = serde_json::from_str(&fs::read_to_string(&f).unwrap()).unwrap();
    doc["refs"] = json!(["https://gitlab.example.org/group/team/app/bugs/-/issues/255"]);
    fs::write(&f, doc.to_string()).unwrap();

    assert_eq!(
        topic_ids(&insight::for_ref(d.path(), "group/team/app/bugs#255").unwrap()),
        ["RL"]
    );
    assert_eq!(
        topic_ids(
            &insight::for_ref(
                d.path(),
                "https://gitlab.example.org/group/team/app/bugs/-/issues/255",
            )
            .unwrap(),
        ),
        ["RL"]
    );
    // A bare number has no project, so it cannot be told apart from another repo.
    assert_eq!(
        insight::for_ref(d.path(), "#255").unwrap()["topics"],
        json!([])
    );
}

/// Spec 04 §4 coverage exit: an MR changes 5 files, 3 fall under some check's `covers`.
#[test]
fn coverage_lists_changed_files_no_check_covers() {
    let p = demo();
    let files: Vec<String> = [
        "src/auth/lockout.ts",
        "src/auth/counter.ts",
        "src/ui/login/Form.tsx",
        "src/billing/invoice.ts",
        "README.md",
    ]
    .map(String::from)
    .to_vec();
    let v = insight::coverage(&p, &["demo#12".into()], &files).unwrap();
    assert_eq!(v["topics"], json!(["RL"]));
    assert_eq!(v["known"], true);
    assert_eq!(v["files"], 5);
    assert_eq!(
        v["uncovered"],
        json!(["src/billing/invoice.ts", "README.md"])
    );
    let counter = v["covered"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["file"] == "src/auth/counter.ts")
        .unwrap();
    assert!(
        counter["checks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c == "CHK-RL-02")
    );
    // No topic names the ref, or no check declares covers: unknown, not "all uncovered".
    let v = insight::coverage(&p, &["demo#999".into()], &files).unwrap();
    assert_eq!(
        (v["known"].clone(), v["topics"].clone()),
        (json!(false), json!([]))
    );
}

#[test]
fn ac_i10_delete_needs_the_capability_and_only_removes_topic_files() {
    let d = project();
    let f = insights(d.path()).join("email-digest/insight.json");
    let r = insight::delete(d.path(), "email-digest/insight.json", false);
    assert!(matches!(r, Err(WorkError::Permission(_))));
    assert!(f.exists());
    let r = insight::delete(d.path(), "csv-export/diagrams/export-sequence.mmd", true);
    assert!(matches!(r, Err(WorkError::Invalid(_))));
    insight::delete(d.path(), "email-digest/insight.json", true).unwrap();
    assert!(!f.exists());
}

fn git(dir: &Path, args: &[&str]) -> String {
    let o = Command::new("git")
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
        .output()
        .unwrap();
    assert!(
        o.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&o.stderr)
    );
    String::from_utf8_lossy(&o.stdout).trim().to_owned()
}

fn stale_of(v: &Value, id: &str) -> (Value, String) {
    let c = v["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == id)
        .unwrap_or_else(|| panic!("{id}: {v}"));
    (c["stale"].clone(), c["reason"].as_str().unwrap().to_owned())
}

#[test]
fn ac_n05_stale_by_commit_covers_and_checked_at() {
    let d = project();
    let p = d.path();
    fs::create_dir_all(p.join("src/export")).unwrap();
    fs::create_dir_all(p.join("src/other")).unwrap();
    fs::write(p.join("src/export/a.rs"), "1").unwrap();
    git(p, &["init", "-q"]);
    git(p, &["add", "-A"]);
    git(p, &["commit", "-qm", "one"]);
    let old = git(p, &["rev-parse", "HEAD"]);
    fs::write(p.join("src/export/a.rs"), "2").unwrap();
    fs::write(p.join("src/other/b.rs"), "x").unwrap();
    git(p, &["add", "-A"]);
    git(p, &["commit", "-qm", "two"]);
    let head = git(p, &["rev-parse", "HEAD"]);

    let f = insights(p).join("csv-export/insight.json");
    let mut doc: Value = serde_json::from_str(&fs::read_to_string(&f).unwrap()).unwrap();
    let (evidence, by) = (
        doc["checks"][0]["evidence"].clone(),
        doc["checks"][0]["by"].clone(),
    );
    for oi in doc["open_items"].as_array_mut().unwrap() {
        oi.as_object_mut().unwrap().remove("blocks");
    }
    let set =
        |doc: &mut Value, i: usize, commit: Option<&str>, covers: Option<&[&str]>, at: &str| {
            let c = &mut doc["checks"][i];
            c["status"] = json!("pass");
            c["evidence"] = evidence.clone();
            c["by"] = by.clone();
            c.as_object_mut().unwrap().remove("retired");
            c["checked_at"] = json!(at);
            match commit {
                Some(s) => c["commit"] = json!(s),
                None => {
                    c.as_object_mut().unwrap().remove("commit");
                }
            }
            match covers {
                Some(g) => c["covers"] = json!(g),
                None => {
                    c.as_object_mut().unwrap().remove("covers");
                }
            }
        };
    set(&mut doc, 0, Some(&head), None, "2026-12-08");
    set(
        &mut doc,
        1,
        Some(&old),
        Some(&["src/export/**"]),
        "2026-12-08",
    );
    set(
        &mut doc,
        2,
        Some(&old),
        Some(&["src/nothing/**"]),
        "2026-12-08",
    );
    set(&mut doc, 3, Some(&old[..7]), None, "2026-12-08");
    set(&mut doc, 4, None, Some(&["src/other/**"]), "2000-01-01");
    set(&mut doc, 5, None, None, "2999-01-01");
    set(
        &mut doc,
        6,
        Some("0123456789abcdef0123456789abcdef01234567"),
        Some(&["src/**"]),
        "2026-12-08",
    );
    fs::write(&f, serde_json::to_string_pretty(&doc).unwrap()).unwrap();
    // the topic must still validate (pass needs evidence and by: the fixture has them or not)
    let read = insight::read(p).unwrap();
    assert!(
        topic_ids(&read).contains(&"EX".to_owned()),
        "{}",
        read["errors"]
    );

    let v = insight::stale(p, "EX").unwrap();
    assert_eq!(v["head"], head);
    assert_eq!(stale_of(&v, "CHK-EX-01").0, json!(false));
    let (s, why) = stale_of(&v, "CHK-EX-02");
    assert_eq!(s, json!(true), "{why}");
    let c2 = v["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "CHK-EX-02")
        .unwrap();
    assert_eq!(c2["changed"], json!(["src/export/a.rs"]));
    assert_eq!(stale_of(&v, "CHK-EX-03").0, json!(false));
    assert_eq!(stale_of(&v, "CHK-EX-04").0, json!(true));
    assert_eq!(stale_of(&v, "CHK-EX-05").0, json!(true));
    assert_eq!(stale_of(&v, "CHK-EX-06").0, json!(false));
    let (s, why) = stale_of(&v, "CHK-EX-07");
    assert_eq!(s, json!(true));
    assert!(why.contains("not in this repository"), "{why}");

    assert!(matches!(
        insight::stale(p, "ZZ"),
        Err(WorkError::Invalid(_))
    ));
}

#[test]
fn stale_without_git_is_unknown_not_fresh() {
    let d = project();
    let outside = d.path();
    // make sure the temp dir is not inside some other repo
    if Command::new("git")
        .arg("-C")
        .arg(outside)
        .args(["rev-parse", "HEAD"])
        .output()
        .unwrap()
        .status
        .success()
    {
        return;
    }
    let v = insight::stale(outside, "EX").unwrap();
    assert_eq!(v["head"], Value::Null);
    assert!(
        v["checks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["stale"].is_null())
    );
}
