//! `seamdeck-core`: Compound records, graph navigation, release checks, and the Work transports
//! with their read/write guard.
//!
//! All business logic lives here (BR-X08); the CLI is a thin shell.

pub mod accounts;
pub mod clipboard;
pub mod codemap;
pub mod compound;
pub mod files;
pub mod graph;
pub mod ladder;
pub mod migration;
pub mod notify;
pub mod projects;
pub mod prompt;
pub mod release;
pub mod repo;
pub mod rpc;
pub mod schema;
#[cfg(unix)]
pub mod scoped;
#[cfg(unix)]
pub mod serve;
pub mod web;
pub mod work;
