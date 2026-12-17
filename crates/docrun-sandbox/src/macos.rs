use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use async_trait::async_trait;
use tokio::process::Command as TokioCommand;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tracing::debug;

use crate::common::{
    build_seatbelt_profile, supervise_child_with, MAX_FILE_WRITE_BYTES, MAX_OPEN_FILES,
};
use crate::{ExecCommand, ExecOutcome, RunEvent, SandboxBackend, SandboxCapability, SandboxPolicy};

const SANDBOX_EXEC_PATH: &str = "/usr/bin/sandbox-exec";

pub fn is_seatbelt_available() -> bool {
    Path::new(SANDBOX_EXEC_PATH).is_file()
}

pub fn probe_capability() -> SandboxCapability {
    if is_seatbelt_available() {
        SandboxCapability {
            platform: "macos".to_string(),
            backend: "seatbelt".to_string(),
            available: true,
            fs_isolation: true,
            net_isolation: true,
            note: Some("macOS sandbox-exec (Seatbelt) + rlimit process-group sandbox ready.".to_string()),
        }
    } else {
        SandboxCapability {
            platform: "macos".to_string(),
            backend: "rlimit-pgroup".to_string(),
            available: true,
            fs_isolation: false,
            net_isolation: false,
            note: Some("sandbox-exec not found; using POSIX rlimit + process-group isolation.".to_string()),
        }
    }
}

pub fn default_backend() -> Arc<dyn SandboxBackend> {
    Arc::new(SeatbeltBackend)
}

fn apply_macos_rlimits(timeout: Duration) -> std::io::Result<()> {
    let cpu_secs = timeout.as_secs().saturating_add(2).max(2);
    set_rlimit_capped(libc::RLIMIT_CPU, cpu_secs)?;
    set_rlimit_capped(libc::RLIMIT_FSIZE, MAX_FILE_WRITE_BYTES)?;
    set_rlimit_capped(libc::RLIMIT_NOFILE, MAX_OPEN_FILES)?;
    Ok(())
}

fn set_rlimit_capped(resource: libc::c_int, desired: u64) -> std::io::Result<()> {
    let mut current = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    let rc = unsafe { libc::getrlimit(resource, &mut current) };
    if rc != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let capped = if current.rlim_max == libc::RLIM_INFINITY {
        desired
    } else {
        desired.min(current.rlim_max)
    };
    let next = libc::rlimit {
        rlim_cur: capped,
        rlim_max: capped,
    };
    let rc = unsafe { libc::setrlimit(resource, &next) };
    if rc != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// macOS Seatbelt (`sandbox-exec`) + POSIX process-group + `setrlimit` backend.
#[derive(Debug, Default)]
pub struct SeatbeltBackend;

#[async_trait]
impl SandboxBackend for SeatbeltBackend {
    fn capability(&self) -> SandboxCapability {
        probe_capability()
    }

    async fn execute(
        &self,
        cmd: ExecCommand,
        policy: SandboxPolicy,
        stdin_rx: mpsc::Receiver<String>,
        event_tx: mpsc::Sender<RunEvent>,
        cancel: CancellationToken,
    ) -> Result<ExecOutcome> {
        let use_seatbelt = is_seatbelt_available();
        let mut command = if use_seatbelt {
            let profile = build_seatbelt_profile(&cmd.workdir, &policy);
            debug!(program = %cmd.program, "spawning macOS sandbox-exec");
            let mut c = TokioCommand::new(SANDBOX_EXEC_PATH);
            c.arg("-p")
                .arg(profile)
                .arg("--")
                .arg(&cmd.program)
                .args(&cmd.args);
            c
        } else {
            let mut c = TokioCommand::new(&cmd.program);
            c.args(&cmd.args);
            c
        };

        command
            .current_dir(&cmd.workdir)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut has_path = false;
        for (k, v) in &cmd.env {
            if k == "PATH" {
                has_path = true;
            }
            command.env(k, v);
        }
        if !has_path {
            command.env("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");
        }
        command
            .env("HOME", &cmd.workdir)
            .env("TMPDIR", "/tmp")
            .env("LANG", "C.UTF-8")
            .env("PYTHONUNBUFFERED", "1");

        let timeout = policy.timeout;
        unsafe {
            command.pre_exec(move || {
                libc::setpgid(0, 0);
                apply_macos_rlimits(timeout)
            });
        }

        let child = command
            .spawn()
            .with_context(|| format!("failed to spawn macOS sandbox for {}", cmd.program))?;

        supervise_child_with(child, &policy, stdin_rx, event_tx, cancel, |_child, pid| {
            if let Some(p) = pid {
                unsafe {
                    libc::kill(-(p as i32), libc::SIGKILL);
                }
            }
        })
        .await
    }
}
