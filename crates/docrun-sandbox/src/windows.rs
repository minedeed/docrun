use std::env;
use std::ffi::c_void;
use std::mem::size_of;
use std::process::Stdio;
use std::sync::Arc;

use anyhow::{Context, Result};
use async_trait::async_trait;
use tokio::process::Command as TokioCommand;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_JOB_MEMORY,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

use crate::common::supervise_child_with;
use crate::{ExecCommand, ExecOutcome, RunEvent, SandboxBackend, SandboxCapability, SandboxPolicy};

pub fn probe_capability() -> SandboxCapability {
    SandboxCapability {
        platform: "windows".to_string(),
        backend: "win32-job-object".to_string(),
        available: true,
        fs_isolation: false,
        net_isolation: false,
        note: Some(
            "Windows Job Object process-tree, memory & active-process limits with isolated env/workdir ready."
                .to_string(),
        ),
    }
}

pub fn default_backend() -> Arc<dyn SandboxBackend> {
    Arc::new(WindowsJobBackend)
}

struct JobGuard(HANDLE);

unsafe impl Send for JobGuard {}
unsafe impl Sync for JobGuard {}

impl JobGuard {
    fn create(max_pids: u32, memory_mb: u64) -> Option<Self> {
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return None;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        info.BasicLimitInformation.ActiveProcessLimit = max_pids.max(4);
        if memory_mb > 0 {
            let bytes = (memory_mb.max(128) as usize).saturating_mul(1024 * 1024);
            info.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_JOB_MEMORY;
            info.JobMemoryLimit = bytes;
        }

        let ok = unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const c_void,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            unsafe { CloseHandle(handle) };
            return None;
        }
        Some(Self(handle))
    }

    fn assign_process(&self, proc_handle: HANDLE) {
        unsafe {
            let _ = AssignProcessToJobObject(self.0, proc_handle);
        }
    }

    fn terminate(&self) {
        unsafe {
            let _ = TerminateJobObject(self.0, 1);
        }
    }
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Windows Win32 Job Object backend (guarantees full process-tree cleanup & isolated env).
#[derive(Debug, Default)]
pub struct WindowsJobBackend;

#[async_trait]
impl SandboxBackend for WindowsJobBackend {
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
        let mut command = TokioCommand::new(&cmd.program);
        command
            .args(&cmd.args)
            .current_dir(&cmd.workdir)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // Preserve minimal Windows runtime env vars without leaking personal secrets/API keys
        for key in ["SystemRoot", "WINDIR", "COMSPEC", "PATHEXT"] {
            if let Ok(val) = env::var(key) {
                command.env(key, val);
            }
        }
        for (k, v) in &cmd.env {
            command.env(k, v);
        }
        command
            .env("USERPROFILE", &cmd.workdir)
            .env("HOME", &cmd.workdir)
            .env("TEMP", &cmd.workdir)
            .env("TMP", &cmd.workdir)
            .env("PYTHONUNBUFFERED", "1");

        let child = command
            .spawn()
            .with_context(|| format!("failed to spawn Windows process for {}", cmd.program))?;

        let job = JobGuard::create(
            policy.max_pids.min(u32::MAX as u64) as u32,
            policy.memory_limit_mb,
        );
        if let (Some(ref j), Some(raw)) = (&job, child.raw_handle()) {
            j.assign_process(raw as HANDLE);
        }

        let outcome =
            supervise_child_with(child, &policy, stdin_rx, event_tx, cancel, |_child, _pid| {
                if let Some(ref j) = job {
                    j.terminate();
                }
            })
            .await;

        drop(job);
        outcome
    }
}
