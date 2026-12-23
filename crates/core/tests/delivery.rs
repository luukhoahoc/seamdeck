//! The project flow of a topic: which step it is at, whose turn it is, what is missing, and when
//! an approval stops holding.

use std::path::Path;

use seamdeck_core::delivery::{self, Moved, Signals, Step};
use seamdeck_core::model::{ApprovalGate, Insight};
use seamdeck_core::validate::validate_source;
use serde_json::{Value, json};

const HEAD: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn doc(v: &Value) -> Insight {
    match validate_source(Path::new("insight.json"), &v.to_string()) {
        Ok(p) => p.insight,
        Err(d) => panic!("invalid fixture: {d:?}"),
    }
}

fn topic(level: &str) -> Value {
    let check = |id: &str, layer: &str| {
        json!({"id": id, "text": format!("{id} text"), "layer": layer, "how": "unit test",
               "status": "not_verified", "evidence": [], "covers": ["src/**"]})
    };
    json!({
        "version": 1, "topic": "FX", "refs": ["app#7"], "brief": {"goal": "g"},
        "checks": [check("CHK-FX-01", "be"), check("CHK-FX-02", "fe"), check("CHK-FX-03", "qc")],
        "open_items": [], "decisions": [],
        "delivery": {"level": level, "reason": "touches stored data"}
    })
}

fn approve(v: &mut Value, gate: ApprovalGate) {
    let subject = delivery::subject(&doc(v), gate, Some(HEAD)).expect("something to approve");
    let list = &mut v["delivery"]["approvals"];
    if list.is_null() {
        *list = json!([]);
    }
    list.as_array_mut().unwrap().push(json!({
        "gate": gate, "subject": subject, "via": "quote", "quote": "ok", "at": "2026-12-23"
    }));
}

fn plan(v: &mut Value) {
    v["delivery"]["plan"] = json!({
        "summary": "core first",
        "tasks": [{"id": "T1", "text": "limit", "checks": ["CHK-FX-01"]},
                  {"id": "T2", "text": "message", "checks": ["CHK-FX-02"]}],
        "riskiest": ["CHK-FX-01"]
    });
}

fn pass(v: &mut Value, i: usize) {
    let c = &mut v["checks"][i];
    c["status"] = json!("pass");
    c["evidence"] = json!(["https://ci.example.com/1"]);
    c["commit"] = json!(HEAD);
    c["checked_at"] = json!("2026-12-23");
    c["by"] = json!({"kind": "agent", "session": "builder"});
}

fn review(v: &mut Value, session: &str) {
    v["delivery"]["review"] = json!({
        "verdict": "pass", "findings": [], "commit": HEAD,
        "evidence": ["https://ci.example.com/review"],
        "by": {"kind": "agent", "session": session}, "at": "2026-12-23"
    });
}

fn at_head() -> Signals {
    Signals {
        changed: 1,
        head: Some(HEAD.into()),
        ..Signals::default()
    }
}

/// Step, whose turn, and the ids and rules that are missing.
fn at(v: &Value, s: &Signals) -> (String, String, Vec<String>) {
    let out = delivery::state(&doc(v), s);
    let missing = out["missing"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            let ids: Vec<&str> = m["ids"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(Value::as_str)
                .collect();
            assert!(!m["fix"].as_str().unwrap().is_empty(), "no fix: {m}");
            format!("{} {}", m["rule"].as_str().unwrap(), ids.join(","))
                .trim()
                .to_owned()
        })
        .collect();
    let text = |k: &str| out[k].as_str().unwrap().to_owned();
    (text("step"), text("turn"), missing)
}

fn expect(v: &Value, s: &Signals, step: &str, turn: &str, missing: &[&str]) {
    let missing: Vec<String> = missing.iter().map(|m| (*m).to_owned()).collect();
    assert_eq!(at(v, s), (step.to_owned(), turn.to_owned(), missing));
}

/// A topic whose direction is approved and, at the full level, whose plan and proof are too.
fn ready_to_build(level: &str) -> Value {
    let mut v = topic(level);
    approve(&mut v, ApprovalGate::Direction);
    if level == "full" {
        plan(&mut v);
        approve(&mut v, ApprovalGate::Plan);
        pass(&mut v, 0);
        approve(&mut v, ApprovalGate::Proof);
    }
    v
}

fn reviewed(level: &str) -> Value {
    let mut v = ready_to_build(level);
    pass(&mut v, 0);
    pass(&mut v, 1);
    review(&mut v, "reviewer");
    v
}

#[test]
fn a_topic_without_delivery_has_no_flow() {
    let mut v = topic("full");
    v.as_object_mut().unwrap().remove("delivery");
    assert_eq!(delivery::state(&doc(&v), &at_head()), Value::Null);
    assert!(delivery::steps(&doc(&v), &at_head()).is_empty());
}

#[test]
fn spec_waits_for_checks_and_for_answers() {
    let s = at_head();
    for level in ["standard", "full"] {
        let mut v = topic(level);
        v["checks"] = json!([]);
        expect(&v, &s, "spec", "agent", &["delivery.spec"]);

        let mut v = topic(level);
        let item = |id: &str, kind: &str| json!({"id": id, "kind": kind, "text": "t", "owner": "PO", "status": "open"});
        v["open_items"] = json!([item("OI-01", "question"), item("OI-02", "risk")]);
        expect(&v, &s, "spec", "agent", &["delivery.spec OI-01"]);
    }
}

#[test]
fn direction_needs_a_person_at_both_levels() {
    for level in ["standard", "full"] {
        let missing = ["delivery.approval direction"];
        expect(
            &topic(level),
            &at_head(),
            "approve_direction",
            "human",
            &missing,
        );
    }
}

#[test]
fn full_asks_for_a_plan_that_covers_every_check_but_qc() {
    let s = at_head();
    let mut v = topic("full");
    approve(&mut v, ApprovalGate::Direction);
    expect(&v, &s, "plan", "agent", &["delivery.plan"]);

    plan(&mut v);
    v["delivery"]["plan"]["tasks"].as_array_mut().unwrap().pop();
    v["delivery"]["plan"]["riskiest"] = json!([]);
    expect(
        &v,
        &s,
        "plan",
        "agent",
        &["delivery.plan CHK-FX-02", "delivery.plan"],
    );

    plan(&mut v);
    expect(&v, &s, "approve_plan", "human", &["delivery.approval plan"]);
}

#[test]
fn full_proves_the_riskiest_part_before_the_rest() {
    let mut v = topic("full");
    approve(&mut v, ApprovalGate::Direction);
    plan(&mut v);
    approve(&mut v, ApprovalGate::Plan);
    let missing = ["delivery.proof CHK-FX-01"];
    expect(&v, &at_head(), "proof", "agent", &missing);

    pass(&mut v, 0);
    let stale = Signals {
        stale: vec!["CHK-FX-01".into()],
        ..at_head()
    };
    expect(&v, &stale, "proof", "agent", &missing);
    expect(
        &v,
        &at_head(),
        "approve_proof",
        "human",
        &["delivery.approval proof"],
    );
}

#[test]
fn build_and_verify_are_told_apart_by_what_the_gate_says() {
    for level in ["standard", "full"] {
        let mut v = ready_to_build(level);
        pass(&mut v, 0);
        let violation =
            |rule: &str, id: &str| json!({"rule": rule, "message": "m", "fix": "f", "ids": [id]});

        let nothing_yet = Signals {
            changed: 0,
            ..at_head()
        };
        expect(
            &v,
            &nothing_yet,
            "build",
            "agent",
            &["delivery.unverified CHK-FX-02"],
        );

        let failing = Signals {
            gate: vec![violation("check.fail", "CHK-FX-02")],
            ..at_head()
        };
        expect(&v, &failing, "build", "agent", &["check.fail CHK-FX-02"]);

        let unverified = Signals {
            gate: vec![violation("check.unverified", "CHK-FX-02")],
            ..at_head()
        };
        expect(
            &v,
            &unverified,
            "verify",
            "agent",
            &["check.unverified CHK-FX-02"],
        );
    }
}

#[test]
fn review_needs_another_session_and_the_current_code() {
    for level in ["standard", "full"] {
        let s = at_head();
        let mut v = reviewed(level);
        v["delivery"].as_object_mut().unwrap().remove("review");
        expect(&v, &s, "review", "other_agent", &["delivery.review"]);

        review(&mut v, "builder");
        expect(&v, &s, "review", "other_agent", &["delivery.review"]);

        // Someone who built it earlier, whose verdict was overwritten since.
        review(&mut v, "first-builder");
        v["delivery"]["builders"] = json!(["first-builder", "builder"]);
        expect(&v, &s, "review", "other_agent", &["delivery.review"]);

        review(&mut v, "reviewer");
        for moved in [
            Moved::Files(vec!["src/a.rs".into()]),
            Moved::Unknown("commit aaaaaaa is not in this repository".into()),
        ] {
            let s = Signals {
                since_review: moved,
                ..at_head()
            };
            expect(&v, &s, "review", "other_agent", &["delivery.review_stale"]);
        }

        v["delivery"]["review"]["verdict"] = json!("changes");
        v["delivery"]["review"]["findings"] = json!(["the limit resets too early"]);
        expect(&v, &s, "build", "agent", &["delivery.review"]);

        // Fixed in covered code: the old review is stale, so a reviewer is next again.
        let fixed = Signals {
            since_review: Moved::Files(vec!["src/a.rs".into()]),
            ..at_head()
        };
        expect(
            &v,
            &fixed,
            "review",
            "other_agent",
            &["delivery.review_stale"],
        );
    }
}

#[test]
fn the_result_is_approved_at_a_commit_and_full_records_the_release() {
    let s = at_head();
    for level in ["standard", "full"] {
        let mut v = reviewed(level);
        expect(
            &v,
            &s,
            "approve_final",
            "human",
            &["delivery.approval final"],
        );

        approve(&mut v, ApprovalGate::Final);
        let moved = Signals {
            since_final: Moved::Files(vec!["src/a.rs".into()]),
            ..at_head()
        };
        expect(
            &v,
            &moved,
            "approve_final",
            "human",
            &["delivery.approval final"],
        );

        if level == "full" {
            expect(&v, &s, "release", "agent", &["delivery.release"]);
            v["delivery"]["release"] = json!("https://example.com/v1");
        }
        expect(&v, &s, "done", "nobody", &[]);
    }
}

#[test]
fn an_approval_ends_when_its_meaning_changes_and_survives_a_verdict() {
    let s = at_head();
    let step = |v: &Value| at(v, &s).0;
    let v = ready_to_build("standard");
    assert_eq!(step(&v), "verify");

    let mut same = v.clone();
    pass(&mut same, 0);
    pass(&mut same, 1);
    same["checks"][0]["covers"] = json!(["src/**", "lib/**"]);
    same["checks"].as_array_mut().unwrap().reverse();
    assert_eq!(step(&same), "review");

    let edits: [(&str, Value); 6] = [
        ("/delivery/level", json!("full")),
        ("/brief/goal", json!("another goal")),
        ("/checks/0/text", json!("another promise")),
        ("/checks/0/how", json!("by eye")),
        ("/checks/0/layer", json!("fe")),
        ("/checks/0/retired", json!(true)),
    ];
    for (at, value) in edits {
        let mut changed = v.clone();
        match changed.pointer_mut(at) {
            Some(slot) => *slot = value,
            None => changed["checks"][0]["retired"] = value,
        }
        assert_eq!(step(&changed), "approve_direction", "{at}");
    }
    let mut added = v.clone();
    let mut check = added["checks"][0].clone();
    check["id"] = json!("CHK-FX-04");
    added["checks"].as_array_mut().unwrap().push(check);
    assert_eq!(step(&added), "approve_direction");
}

#[test]
fn a_changed_plan_needs_the_plan_and_the_proof_approved_again() {
    let mut v = ready_to_build("full");
    v["delivery"]["plan"]["summary"] = json!("ui first");
    expect(
        &v,
        &at_head(),
        "approve_plan",
        "human",
        &["delivery.approval plan"],
    );
    approve(&mut v, ApprovalGate::Plan);
    expect(
        &v,
        &at_head(),
        "approve_proof",
        "human",
        &["delivery.approval proof"],
    );
}

#[test]
fn a_question_found_while_building_does_not_reopen_the_spec() {
    let mut v = ready_to_build("standard");
    v["open_items"] =
        json!([{"id": "OI-01", "kind": "question", "text": "t", "owner": "PO", "status": "open"}]);
    assert_eq!(at(&v, &at_head()).0, "verify");
}

#[test]
fn the_state_carries_what_to_approve_and_the_timeline() {
    let v = topic("full");
    let out = delivery::state(&doc(&v), &at_head());
    assert_eq!(out["gate"], "direction");
    assert_eq!(out["subject"], json!(delivery::direction_subject(&doc(&v))));
    let steps = out["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 11);
    assert_eq!(steps[0]["status"], "done");
    assert_eq!(
        steps[1],
        json!({"id": "approve_direction", "status": "current"})
    );
    assert_eq!(steps[2]["status"], "todo");
}

#[test]
fn the_full_gate_lists_every_gap_and_the_lite_one_only_what_precedes_building() {
    let steps = delivery::steps(&doc(&topic("full")), &at_head());
    assert_eq!(delivery::current(&steps), Step::ApproveDirection);
    let rules = |full| -> Vec<String> {
        delivery::gate_rules(&steps, full)
            .iter()
            .map(|v| v["rule"].as_str().unwrap().to_owned())
            .collect()
    };
    let before = ["approval", "plan", "approval", "approval"].map(|r| format!("delivery.{r}"));
    assert_eq!(rules(false), before);
    let all = rules(true);
    assert!(all.contains(&"delivery.review".to_owned()), "{all:?}");
    assert!(all.contains(&"delivery.unverified".to_owned()), "{all:?}");
    assert!(!all.contains(&"delivery.release".to_owned()), "{all:?}");
}

#[test]
fn malformed_delivery_is_reported_where_it_is() {
    let mut v = reviewed("full");
    approve(&mut v, ApprovalGate::Final);
    let broken: [(&str, Value); 9] = [
        ("/delivery/reason", json!(" ")),
        ("/delivery/plan/summary", json!("")),
        ("/delivery/plan/tasks/1/id", json!("T1")),
        ("/delivery/plan/riskiest/0", json!("CHK-FX-99")),
        ("/delivery/approvals/0/subject", json!("yes")),
        ("/delivery/approvals/0/quote", json!(" ")),
        ("/delivery/review/evidence", json!(["evidence/run.log"])),
        ("/delivery/review/by/session", json!("")),
        ("/delivery/review/findings", json!(["still broken"])),
    ];
    for (at, value) in broken {
        let mut bad = v.clone();
        *bad.pointer_mut(at).unwrap() = value;
        let found = validate_source(Path::new("insight.json"), &bad.to_string()).unwrap_err();
        let hits: Vec<&str> = found.iter().map(|d| d.pointer.as_str()).collect();
        assert_eq!(hits, [at]);
    }
}
