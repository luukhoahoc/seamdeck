//! `accounts`: the pool is a map of where an account may be used, never a secret store.

use std::fs;

use seamdeck_core::accounts;

fn pool() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    fs::write(
        d.path().join("accounts.json"),
        r#"{"accounts":[
          {"id":"qa-uat-1","project":"p/erp","env":"uat","role":"agent"},
          {"id":"qa-stage-1","project":"p/erp","env":"staging","role":"qc"},
          {"id":"prod-admin","project":"p/erp","env":"prod","role":"admin"}
        ]}"#,
    )
    .unwrap();
    d
}

#[test]
fn accounts_marks_prod_as_asking_first_and_filters_by_env() {
    let d = pool();
    let all = accounts::list(&d.path().join("accounts.json"), None, None).unwrap();
    assert_eq!(all["count"], 3);
    let prod = all["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == "prod-admin")
        .unwrap();
    assert_eq!(prod["requires_confirmation"], true);
    assert_eq!(prod["access"], "ask first");
    assert!(!all.to_string().contains("password"));

    let uat = accounts::list(&d.path().join("accounts.json"), Some("uat"), None).unwrap();
    assert_eq!(uat["count"], 1);
    assert_eq!(uat["accounts"][0]["id"], "qa-uat-1");
}

#[test]
fn accounts_rejects_a_pool_without_an_accounts_array() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("accounts.json");
    fs::write(&p, r#"{"version":1}"#).unwrap();
    assert!(accounts::list(&p, None, None).is_err());
}
