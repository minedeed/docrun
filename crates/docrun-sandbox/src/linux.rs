use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use async_trait::async_trait;
use landlock::{
    Access, AccessFs, PathBeneath, PathFd, Ruleset, RulesetAttr, RulesetCreatedAttr, ABI,
};
use tokio::process::Command as TokioCommand;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tracing::debug;

use crate::common::{supervise_child_with, MAX_FILE_WRITE_BYTES, MAX_OPEN_FILES};
use crate::{ExecCommand, ExecOutcome, RunEvent, SandboxBackend, SandboxCapability, SandboxPolicy};

/// Check whether unprivileged Bubblewrap (`bwrap`) is usable on this Linux host.
pub fn is_bwrap_available() -> bool {
    std::process::Command::new("bwrap")
        .args(["--ro-bind", "/", "/", "true"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

pub fn probe_capability() -> SandboxCapability {
    if is_bwrap_available() {
        SandboxCapability {
            platform: "linux".to_string(),
            backend: "bwrap".to_string(),
            available: true,
            fs_isolation: true,
            net_isolation: true,
            note: Some("Bubblewrap unprivileged namespaces ready.".to_string()),
        }
    } else {
        let apparmor_restricted = fs::read_to_string(
            "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
        )
        .map(|s| s.trim() == "1")
        .unwrap_or(false);
        let note = if apparmor_restricted {
            "Bubblewrap blocked by AppArmor userns restriction (common on Ubuntu 24.04+); automatically using Landlock + rlimit fallback."
        } else {
            "bwrap unavailable; automatically using Landlock + rlimit fallback. Install `bubblewrap` for full network namespace isolation."
        };
        SandboxCapability {
            platform: "linux".to_string(),
            backend: "landlock-fallback".to_string(),
            available: true,
            fs_isolation: true,
            net_isolation: false,
            note: Some(note.to_string()),
        }
    }
}

pub fn default_backend() -> Arc<dyn SandboxBackend> {
    if is_bwrap_available() {
        Arc::new(BwrapBackend)
    } else {
        Arc::new(LandlockBackend)
    }
}

/// Apply safe POSIX resource limits inside `pre_exec`.
/// Note:
/// - We avoid clamping `RLIMIT_AS` to small values like 256MB because V8 (Node.js), Go, and rustc
///   reserve multi-GB virtual address space while using tiny physical RSS.
/// - We avoid clamping `RLIMIT_NPROC` because on Linux it counts all processes owned by the host
///   UID across the entire machine, not just inside the sandbox.
fn apply_rlimits(timeout: Duration) -> std::io::Result<()> {
    let cpu_secs = timeout.as_secs().saturating_add(2).max(2);
    set_rlimit_capped(libc::RLIMIT_CPU, cpu_secs)?;
    set_rlimit_capped(libc::RLIMIT_FSIZE, MAX_FILE_WRITE_BYTES)?;
    set_rlimit_capped(libc::RLIMIT_NOFILE, MAX_OPEN_FILES)?;
    Ok(())
}

fn set_rlimit_capped(resource: libc::__rlimit_resource_t, desired: u64) -> std::io::Result<()> {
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

/// Bind a host path read-only inside bwrap, preserving top-level usr-merge symlinks (e.g. `/bin -> usr/bin`).
fn push_host_ro_mount(args: &mut Vec<String>, host_path: &str) {
    let path = Path::new(host_path);
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            if let Ok(target) = fs::read_link(path) {
                args.extend([
                    "--symlink".into(),
                    target.to_string_lossy().into_owned(),
                    host_path.into(),
                ]);
            }
        }
        Ok(_) => {
            args.extend(["--ro-bind".into(), host_path.into(), host_path.into()]);
        }
        Err(_) => {}
    }
}

/// Bubblewrap-based local sandbox backend (Linux primary implementation).
#[derive(Debug, Default)]
pub struct BwrapBackend;

impl BwrapBackend {
    /// Build bwrap arguments for an isolated command execution.
    pub fn build_bwrap_args(cmd: &ExecCommand, policy: &SandboxPolicy) -> Vec<String> {
        let workdir_str = cmd.workdir.to_string_lossy().into_owned();
        let mut args: Vec<String> = vec![
            "--unshare-all".into(),
            "--die-with-parent".into(),
            "--new-session".into(),
            "--clearenv".into(),
            "--tmpfs".into(),
            "/".into(),
            "--proc".into(),
            "/proc".into(),
            "--dev".into(),
            "/dev".into(),
            "--tmpfs".into(),
            "/tmp".into(),
        ];

        // Core read-only system runtime trees (usr-merge safe).
        for sys_path in [
            "/usr",
            "/lib",
            "/lib64",
            "/lib32",
            "/bin",
            "/sbin",
            "/etc/alternatives",
            "/etc/ld.so.cache",
            "/etc/ld.so.conf",
            "/etc/ld.so.conf.d",
            "/etc/localtime",
        ] {
            push_host_ro_mount(&mut args, sys_path);
        }

        if policy.allow_network {
            args.push("--share-net".into());
            for net_path in [
                "/etc/resolv.conf",
                "/etc/hosts",
                "/etc/nsswitch.conf",
                "/etc/ssl",
                "/etc/ca-certificates",
            ] {
                push_host_ro_mount(&mut args, net_path);
            }
        }

        // Mount user-installed toolchain roots read-only without exposing the rest of $HOME.
        let mut mounted: HashSet<PathBuf> = HashSet::new();
        for extra in &policy.extra_ro_paths {
            if !extra.exists() {
                continue;
            }
            if extra.starts_with("/usr")
                || extra.starts_with("/lib")
                || extra.starts_with("/bin")
                || extra.starts_with("/sbin")
            {
                continue;
            }
            if mounted.insert(extra.clone()) {
                let s = extra.to_string_lossy().into_owned();
                args.extend(["--ro-bind".into(), s.clone(), s]);
            }
        }

        // Only `/workspace` (bound to temp workdir) and `/tmp` are writable.
        args.extend([
            "--bind".into(),
            workdir_str,
            "/workspace".into(),
            "--chdir".into(),
            "/workspace".into(),
        ]);

        // Provide a clean minimal environment (prevents leaking host API keys / secrets).
        let mut has_path = false;
        for (k, v) in &cmd.env {
            if k == "PATH" {
                has_path = true;
            }
            args.extend(["--setenv".into(), k.clone(), v.clone()]);
        }
        if !has_path {
            args.extend([
                "--setenv".into(),
                "PATH".into(),
                "/usr/local/bin:/usr/bin:/bin".into(),
            ]);
        }
        args.extend([
            "--setenv".into(),
            "HOME".into(),
            "/workspace".into(),
            "--setenv".into(),
            "TMPDIR".into(),
            "/tmp".into(),
            "--setenv".into(),
            "LANG".into(),
            "C.UTF-8".into(),
            "--setenv".into(),
            "PYTHONUNBUFFERED".into(),
            "1".into(),
        ]);

        args.push("--".into());
        args.push(cmd.program.clone());
        args.extend(cmd.args.iter().cloned());
        args
    }
}

#[async_trait]
impl SandboxBackend for BwrapBackend {
    fn capability(&self) -> SandboxCapability {
        SandboxCapability {
            platform: "linux".to_string(),
            backend: "bwrap".to_string(),
            available: is_bwrap_available(),
            fs_isolation: true,
            net_isolation: true,
            note: Some("Bubblewrap unprivileged namespaces.".to_string()),
        }
    }

    async fn execute(
        &self,
        cmd: ExecCommand,
        policy: SandboxPolicy,
        stdin_rx: mpsc::Receiver<String>,
        event_tx: mpsc::Sender<RunEvent>,
        cancel: CancellationToken,
    ) -> Result<ExecOutcome> {
        let bwrap_args = Self::build_bwrap_args(&cmd, &policy);
        debug!(program = %cmd.program, ?bwrap_args, "spawning bwrap sandbox");

        let mut command = TokioCommand::new("bwrap");
        command
            .args(&bwrap_args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let timeout = policy.timeout;
        unsafe {
            command.pre_exec(move || {
                libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
                apply_rlimits(timeout)
            });
        }

        let child = command.spawn().context("failed to spawn bwrap process")?;
        supervise_child_with(child, &policy, stdin_rx, event_tx, cancel, |_c, _pid| {}).await
    }
}

/// Pure-Rust Landlock + rlimit fallback backend when `bwrap` is unavailable or blocked by AppArmor.
#[derive(Debug, Default)]
pub struct LandlockBackend;

impl LandlockBackend {
    fn apply_landlock(workdir: &Path, extra_ro_paths: &[PathBuf]) -> std::io::Result<()> {
        let abi = ABI::V3;
        let access_ro = AccessFs::from_read(abi);
        let access_rw = AccessFs::from_all(abi);

        let mut ruleset = Ruleset::default()
            .handle_access(access_rw)
            .map_err(|e| std::io::Error::other(e.to_string()))?
            .create()
            .map_err(|e| std::io::Error::other(e.to_string()))?;

        let ro_defaults = [
            "/usr", "/lib", "/lib64", "/lib32", "/bin", "/sbin", "/etc", "/proc", "/dev",
        ];
        for p in ro_defaults {
            if let Ok(fd) = PathFd::new(p) {
                ruleset = ruleset
                    .add_rule(PathBeneath::new(fd, access_ro))
                    .map_err(|e| std::io::Error::other(e.to_string()))?;
            }
        }
        for extra in extra_ro_paths {
            if let Ok(fd) = PathFd::new(extra) {
                ruleset = ruleset
                    .add_rule(PathBeneath::new(fd, access_ro))
                    .map_err(|e| std::io::Error::other(e.to_string()))?;
            }
        }
        for rw_dir in [workdir, Path::new("/tmp")] {
            if let Ok(fd) = PathFd::new(rw_dir) {
                ruleset = ruleset
                    .add_rule(PathBeneath::new(fd, access_rw))
                    .map_err(|e| std::io::Error::other(e.to_string()))?;
            }
        }

        ruleset
            .restrict_self()
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        Ok(())
    }
}

#[async_trait]
impl SandboxBackend for LandlockBackend {
    fn capability(&self) -> SandboxCapability {
        SandboxCapability {
            platform: "linux".to_string(),
            backend: "landlock-fallback".to_string(),
            available: true,
            fs_isolation: true,
            net_isolation: false,
            note: Some("Landlock filesystem isolation + rlimit (no network namespace).".to_string()),
        }
    }

    async fn execute(
        &self,
        cmd: ExecCommand,
        policy: SandboxPolicy,
        stdin_rx: mpsc::Receiver<String>,
        event_tx: mpsc::Sender<RunEvent>,
        cancel: CancellationToken,
    ) -> Result<ExecOutcome> {
        let mut command = TokioCommand::new(&cmd.program);
        command
            .args(&cmd.args)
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
            command.env("PATH", "/usr/local/bin:/usr/bin:/bin");
        }
        command
            .env("HOME", &cmd.workdir)
            .env("TMPDIR", "/tmp")
            .env("LANG", "C.UTF-8")
            .env("PYTHONUNBUFFERED", "1");

        let workdir = cmd.workdir.clone();
        let extra_ro = policy.extra_ro_paths.clone();
        let timeout = policy.timeout;

        unsafe {
            command.pre_exec(move || {
                // New process group so parent can kill the entire process tree cleanly.
                libc::setpgid(0, 0);
                libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
                apply_rlimits(timeout)?;
                if let Err(err) = Self::apply_landlock(&workdir, &extra_ro) {
                    // Best-effort on older kernels lacking Landlock; fail closed would break <5.13.
                    return Err(err);
                }
                Ok(())
            });
        }

        let child = command
            .spawn()
            .with_context(|| format!("failed to spawn {}", cmd.program))?;
        supervise_child_with(child, &policy, stdin_rx, event_tx, cancel, |_c, pid| {
            if let Some(p) = pid {
                unsafe {
                    libc::kill(-(p as i32), libc::SIGKILL);
                }
            }
        })
        .await
    }
}
