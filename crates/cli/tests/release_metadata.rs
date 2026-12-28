//! One release carries one version everywhere it is published, and the MCP Registry name in
//! `server.json` is the one the packages claim.

use std::path::Path;

use serde_json::Value;

fn read(path: &str) -> String {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    std::fs::read_to_string(root.join(path)).unwrap_or_else(|e| panic!("{path}: {e}"))
}

fn json(path: &str) -> Value {
    serde_json::from_str(&read(path)).unwrap_or_else(|e| panic!("{path}: {e}"))
}

#[test]
fn every_published_manifest_carries_the_crate_version() {
    let version = env!("CARGO_PKG_VERSION");
    for path in [
        "server.json",
        "hosts/antigravity/plugin.json",
        "hosts/claude-code/.claude-plugin/plugin.json",
        "hosts/claude-desktop/manifest.json",
        "hosts/codex/plugin/.codex-plugin/plugin.json",
        "hosts/openchamber/package.json",
        "hosts/vscode/package.json",
        "hosts/vscode/package-lock.json",
        "ui/package.json",
    ] {
        assert_eq!(json(path)["version"], version, "{path}");
    }
}

#[test]
fn the_registry_name_matches_what_the_packages_claim() {
    let server = json("server.json");
    let name = server["name"].as_str().unwrap();
    for package in server["packages"].as_array().unwrap() {
        assert_eq!(package["version"], env!("CARGO_PKG_VERSION"), "{package}");
    }
    assert!(read("README.md").contains(&format!("mcp-name: {name} -->")));
    assert!(read("build/npm/make.mjs").contains(&format!("mcpName: \"{name}\"")));
}
