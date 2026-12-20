use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Child;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::{ExecOutcome, RunEvent, SandboxPolicy};

pub const MAX_FILE_WRITE_BYTES: u64 = 32 * 1024 * 1024; // 32 MiB max single file write
pub const MAX_OPEN_FILES: u64 = 256;

/// Pump an async stdout/stderr pipe into `RunEvent`, enforcing combined `max_bytes` truncation
/// while continuing to drain the pipe so the child process never deadlocks on a full OS buffer.
pub async fn pump_stream<R: AsyncRead + Unpin>(
    mut reader: R,
    event_tx: mpsc::Sender<RunEvent>,
    total_bytes: Arc<AtomicUsize>,
    truncated_sent: Arc<AtomicBool>,
    max_bytes: usize,
    is_stderr: bool,
) {
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) => break,
            Ok(n) => {
                let prev = total_bytes.fetch_add(n, Ordering::Relaxed);
                if prev >= max_bytes {
                    if !truncated_sent.swap(true, Ordering::Relaxed) {
                        let _ = event_tx.send(RunEvent::Truncated).await;
                    }
                    continue;
                }
                let allowed = (max_bytes - prev).min(n);
                let chunk = String::from_utf8_lossy(&buf[..allowed]).into_owned();
                let ev = if is_stderr {
                    RunEvent::Stderr { chunk }
                } else {
                    RunEvent::Stdout { chunk }
                };
                if event_tx.send(ev).await.is_err() {
                    break;
                }
                if allowed < n && !truncated_sent.swap(true, Ordering::Relaxed) {
                    let _ = event_tx.send(RunEvent::Truncated).await;
                }
            }
            Err(_) => break,
        }
    }
}

/// Supervise a spawned sandbox child across platforms: stream stdout/stderr with truncation,
/// forward stdin, enforce wall-clock timeout and cancellation, and invoke `on_kill` before reaping.
pub async fn supervise_child_with<F>(
    mut child: Child,
    policy: &SandboxPolicy,
    mut stdin_rx: mpsc::Receiver<String>,
    event_tx: mpsc::Sender<RunEvent>,
    cancel: CancellationToken,
    mut on_kill: F,
) -> Result<ExecOutcome>
where
    F: FnMut(&mut Child, Option<u32>),
{
    let started = Instant::now();
    let child_pid = child.id();

    let total_bytes = Arc::new(AtomicUsize::new(0));
    let truncated_sent = Arc::new(AtomicBool::new(false));
    let max_bytes = policy.max_output_bytes;

    let stdin_task = child.stdin.take().map(|mut stdin| {
        tokio::spawn(async move {
            while let Some(chunk) = stdin_rx.recv().await {
                if stdin.write_all(chunk.as_bytes()).await.is_err() {
                    break;
                }
                let _ = stdin.flush().await;
            }
            let _ = stdin.shutdown().await;
        })
    });

    let stdout_task = child.stdout.take().map(|stdout| {
        let tx = event_tx.clone();
        let bytes = Arc::clone(&total_bytes);
        let trunc = Arc::clone(&truncated_sent);
        tokio::spawn(async move {
            pump_stream(stdout, tx, bytes, trunc, max_bytes, false).await;
        })
    });

    let stderr_task = child.stderr.take().map(|stderr| {
        let tx = event_tx.clone();
        let bytes = Arc::clone(&total_bytes);
        let trunc = Arc::clone(&truncated_sent);
        tokio::spawn(async move {
            pump_stream(stderr, tx, bytes, trunc, max_bytes, true).await;
        })
    });

    let mut timed_out = false;
    let mut cancelled = false;
    let mut mem_exceeded_mb: Option<u64> = None;

    let mem_limit_kb = policy.memory_limit_mb.saturating_mul(1024);
    let mem_poll = async {
        #[cfg(target_os = "linux")]
        {
            if mem_limit_kb == 0 {
                std::future::pending::<u64>().await
            } else if let Some(pid) = child_pid {
                loop {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    let rss_kb = read_linux_process_tree_rss_kb(pid);
                    if rss_kb > mem_limit_kb {
                        break rss_kb / 1024;
                    }
                }
            } else {
                std::future::pending::<u64>().await
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = mem_limit_kb;
            std::future::pending::<u64>().await
        }
    };

    let status = tokio::select! {
        res = child.wait() => {
            res.context("failed waiting on sandboxed process")?
        }
        used_mb = mem_poll => {
            mem_exceeded_mb = Some(used_mb);
            let _ = event_tx.send(RunEvent::Stderr {
                chunk: format!(
                    "\n[sandbox] 内存超限已终止进程：实际占用 {used_mb} MiB > 上限 {} MiB\n",
                    policy.memory_limit_mb
                ),
            }).await;
            on_kill(&mut child, child_pid);
            let _ = child.kill().await;
            child.wait().await.context("failed reaping memory-limited process")?
        }
        _ = tokio::time::sleep(policy.timeout) => {
            timed_out = true;
            on_kill(&mut child, child_pid);
            let _ = child.kill().await;
            child.wait().await.context("failed reaping timed-out process")?
        }
        _ = cancel.cancelled() => {
            cancelled = true;
            on_kill(&mut child, child_pid);
            let _ = child.kill().await;
            child.wait().await.context("failed reaping cancelled process")?
        }
    };

    if let Some(task) = stdin_task {
        task.abort();
    }
    if let Some(task) = stdout_task {
        let _ = tokio::time::timeout(Duration::from_millis(500), task).await;
    }
    if let Some(task) = stderr_task {
        let _ = tokio::time::timeout(Duration::from_millis(500), task).await;
    }

    Ok(ExecOutcome {
        exit_code: if timed_out || cancelled || mem_exceeded_mb.is_some() {
            None
        } else {
            status.code()
        },
        elapsed_ms: started.elapsed().as_millis() as u64,
        timed_out,
        cancelled,
    })
}

#[cfg(target_os = "linux")]
fn read_single_pid_rss_kb(pid: u32) -> u64 {
    let Ok(status) = std::fs::read_to_string(format!("/proc/{pid}/status")) else {
        return 0;
    };
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            if let Some(kb_str) = rest.split_whitespace().next() {
                return kb_str.parse::<u64>().unwrap_or(0);
            }
        }
    }
    0
}

#[cfg(target_os = "linux")]
fn read_linux_process_tree_rss_kb(root_pid: u32) -> u64 {
    let mut total = read_single_pid_rss_kb(root_pid);
    // Include direct children (e.g. bwrap -> python/node/compiled binary)
    if let Ok(tasks) = std::fs::read_dir(format!("/proc/{root_pid}/task")) {
        for entry in tasks.flatten() {
            let children_path = entry.path().join("children");
            if let Ok(raw) = std::fs::read_to_string(children_path) {
                for tok in raw.split_whitespace() {
                    if let Ok(cpid) = tok.parse::<u32>() {
                        total = total.saturating_add(read_single_pid_rss_kb(cpid));
                    }
                }
            }
        }
    }
    total
}

fn escape_seatbelt_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
}

/// Build an Apple Seatbelt (`.sb`) profile string for `sandbox-exec`.
/// Kept in `common` so policy invariants are unit-tested on all CI operating systems.
pub fn build_seatbelt_profile(workdir: &Path, policy: &SandboxPolicy) -> String {
    let canonical_workdir = std::fs::canonicalize(workdir).unwrap_or_else(|_| workdir.to_path_buf());
    let workdir_esc = escape_seatbelt_path(&canonical_workdir);

    let mut lines: Vec<String> = vec![
        "(version 1)".into(),
        "(deny default)".into(),
        "(allow process-exec process-fork signal)".into(),
        "(allow sysctl-read)".into(),
        "(allow mach-lookup)".into(),
        // Minimal read-only system and toolchain roots (never grants blanket $HOME read)
        "(allow file-read*".into(),
        "  (literal \"/\")".into(),
        "  (subpath \"/usr\")".into(),
        "  (subpath \"/bin\")".into(),
        "  (subpath \"/sbin\")".into(),
        "  (subpath \"/System\")".into(),
        "  (subpath \"/Library\")".into(),
        "  (subpath \"/opt/homebrew\")".into(),
        "  (subpath \"/private/etc\")".into(),
        "  (subpath \"/etc\")".into(),
        "  (subpath \"/dev\")".into(),
        "  (subpath \"/private/var/db\")".into(),
    ];

    let mut seen: HashSet<PathBuf> = HashSet::new();
    for extra in &policy.extra_ro_paths {
        if seen.insert(extra.clone()) {
            lines.push(format!("  (subpath \"{}\")", escape_seatbelt_path(extra)));
        }
    }
    lines.push(")".into());

    // Read+write strictly scoped to ephemeral workdir and temp directory
    lines.push(format!(
        "(allow file-read* file-write* (subpath \"{}\") (subpath \"/private/tmp\") (subpath \"/tmp\"))",
        workdir_esc
    ));
    lines.push("(allow file-write* (literal \"/dev/null\") (literal \"/dev/zero\"))".into());

    if policy.allow_network {
        lines.push("(allow network-outbound)".into());
        lines.push("(allow network-inbound (local ip))".into());
    } else {
        lines.push("(deny network*)".into());
    }

    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_seatbelt_profile_blocks_network_by_default_and_scopes_writes() {
        let workdir = Path::new("/tmp/docrun-test-ws");
        let mut policy = SandboxPolicy::default();
        policy.extra_ro_paths.push(PathBuf::from("/Users/alice/.rustup"));

        let offline = build_seatbelt_profile(workdir, &policy);
        assert!(offline.contains("(deny default)"));
        assert!(offline.contains("(deny network*)"));
        assert!(offline.contains("/Users/alice/.rustup"));
        assert!(offline.contains("/tmp/docrun-test-ws"));
        assert!(!offline.contains("(subpath \"/Users\")"));

        policy.allow_network = true;
        let online = build_seatbelt_profile(workdir, &policy);
        assert!(online.contains("(allow network-outbound)"));
        assert!(!online.contains("(deny network*)"));
    }
}
