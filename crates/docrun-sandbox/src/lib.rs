use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub mod common;

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(any(target_os = "android", target_os = "ios"))]
pub mod mobile;
#[cfg(target_os = "windows")]
pub mod windows;

/// Security policy enforced when running a code block locally.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxPolicy {
    /// Network access is disabled by default (strictly enforced for Reader snippets).
    pub allow_network: bool,
    /// Hard execution wall-clock timeout.
    pub timeout: Duration,
    /// Memory limit hint in MiB.
    pub memory_limit_mb: u64,
    /// Maximum processes/threads hint (enforced via cgroups v2 when available).
    pub max_pids: u64,
    /// Maximum combined stdout + stderr bytes before truncating output stream.
    pub max_output_bytes: usize,
    /// Additional host directories mounted read-only (e.g., ~/.rustup, ~/.local/node).
    pub extra_ro_paths: Vec<PathBuf>,
}

impl Default for SandboxPolicy {
    fn default() -> Self {
        Self {
            allow_network: false,
            timeout: Duration::from_secs(10),
            memory_limit_mb: 256,
            max_pids: 32,
            max_output_bytes: 1024 * 1024,
            extra_ro_paths: Vec::new(),
        }
    }
}

/// Platform-agnostic command specification executed inside a sandboxed workdir.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecCommand {
    pub program: String,
    pub args: Vec<String>,
    pub workdir: PathBuf,
    pub env: Vec<(String, String)>,
}

/// Streaming events emitted during compilation and execution.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RunEvent {
    Stage {
        name: String,
    },
    Stdout {
        chunk: String,
    },
    Stderr {
        chunk: String,
    },
    Truncated,
    Finished {
        exit_code: Option<i32>,
        elapsed_ms: u64,
        timed_out: bool,
        cancelled: bool,
    },
}

/// Result summary returned by a single `SandboxBackend::execute` invocation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecOutcome {
    pub exit_code: Option<i32>,
    pub elapsed_ms: u64,
    pub timed_out: bool,
    pub cancelled: bool,
}

/// Human- and UI-friendly description of the active sandbox backend on this platform.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxCapability {
    pub platform: String,
    pub backend: String,
    pub available: bool,
    pub fs_isolation: bool,
    pub net_isolation: bool,
    pub note: Option<String>,
}

#[async_trait]
pub trait SandboxBackend: Send + Sync {
    fn capability(&self) -> SandboxCapability;

    /// Execute `cmd` under `policy`, streaming Stdout/Stderr/Truncated events to `event_tx`.
    /// Note: callers (e.g. multi-stage runners) are responsible for emitting `RunEvent::Stage`
    /// and `RunEvent::Finished` so compile + run stages compose cleanly.
    async fn execute(
        &self,
        cmd: ExecCommand,
        policy: SandboxPolicy,
        stdin_rx: mpsc::Receiver<String>,
        event_tx: mpsc::Sender<RunEvent>,
        cancel: CancellationToken,
    ) -> anyhow::Result<ExecOutcome>;
}

/// Detect the strongest available local sandbox capability on the current OS.
pub fn probe_capability() -> SandboxCapability {
    #[cfg(target_os = "linux")]
    {
        linux::probe_capability()
    }
    #[cfg(target_os = "macos")]
    {
        macos::probe_capability()
    }
    #[cfg(target_os = "windows")]
    {
        windows::probe_capability()
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        mobile::probe_capability()
    }
    #[cfg(not(any(
        target_os = "linux",
        target_os = "macos",
        target_os = "windows",
        target_os = "android",
        target_os = "ios"
    )))]
    {
        SandboxCapability {
            platform: std::env::consts::OS.to_string(),
            backend: "unsupported".to_string(),
            available: false,
            fs_isolation: false,
            net_isolation: false,
            note: Some("No local sandbox backend registered for this target.".to_string()),
        }
    }
}

/// Instantiate the strongest available local sandbox backend on the current OS.
pub fn default_backend() -> anyhow::Result<Arc<dyn SandboxBackend>> {
    #[cfg(target_os = "linux")]
    {
        Ok(linux::default_backend())
    }
    #[cfg(target_os = "macos")]
    {
        Ok(macos::default_backend())
    }
    #[cfg(target_os = "windows")]
    {
        Ok(windows::default_backend())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        anyhow::bail!(
            "Local native process sandbox is unavailable on {}; use the embedded JS runtime or connect to a LAN Desktop Companion.",
            std::env::consts::OS
        )
    }
}
