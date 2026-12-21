//! Work: tracker transports behind a read/write guard (BR-W01..W03, BR-X03).
//!
//! * [`guard`] decides whether a request may run for a host's [`guard::Access`].
//! * [`transport`] runs it: `glab api` / `gh api` as argv (no shell), or one HTTP request
//!   whose token is read from the environment at request time and only sent to the host of a
//!   connection that names that variable.
//! * [`upload`] attaches an image to a comment: core reads no local path the UI names.
//! * [`config`] is `work.json`: connections, views and per-host capabilities. No secret ever.

pub mod config;
pub mod guard;
pub(crate) mod list_cache;
pub mod transport;
pub mod upload;

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkError {
    /// Refused because the host only has read access (AC-W01) or a write needs a capability.
    Permission(String),
    /// The request is malformed or not allowed in any mode (unknown tool, flag, URL...).
    Invalid(String),
    /// The tool, the network or the tracker failed.
    Failed(String),
}

impl WorkError {
    /// Stable name the UI can switch on.
    pub fn kind(&self) -> &'static str {
        match self {
            WorkError::Permission(_) => "PermissionError",
            WorkError::Invalid(_) => "InvalidCommand",
            WorkError::Failed(_) => "CommandFailed",
        }
    }

    pub fn message(&self) -> &str {
        match self {
            WorkError::Permission(m) | WorkError::Invalid(m) | WorkError::Failed(m) => m,
        }
    }
}

impl fmt::Display for WorkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.kind(), self.message())
    }
}

impl std::error::Error for WorkError {}
