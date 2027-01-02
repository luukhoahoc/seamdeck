//! `seamdeck-core`: types, validator and schema generation for `insight.json` v1, and the Work
//! transports with their read/write guard.
//!
//! All business logic lives here (BR-X08); the CLI is a thin shell.

pub mod accounts;
pub mod against;
pub mod canonical;
pub mod clipboard;
pub mod codemap;
pub mod compound;
pub mod context;
pub mod delivery;
pub mod diagnostic;
pub mod export;
pub mod files;
pub mod flow;
pub mod gate;
pub mod graph;
pub mod insight;
pub mod ladder;
pub mod language;
pub mod migration;
pub mod model;
pub mod notify;
pub mod projects;
pub mod prompt;
pub mod release;
pub mod repo;
pub mod report;
pub mod rpc;
pub mod scan;
pub mod schema;
#[cfg(unix)]
pub mod scoped;
#[cfg(unix)]
pub mod serve;
pub mod validate;
pub mod verify;
pub mod web;
pub mod work;

pub use diagnostic::{Diagnostic, Severity};
pub use model::Insight;
