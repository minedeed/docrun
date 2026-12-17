use crate::SandboxCapability;

pub fn probe_capability() -> SandboxCapability {
    SandboxCapability {
        platform: std::env::consts::OS.to_string(),
        backend: "embedded-worker-or-companion".to_string(),
        available: true,
        fs_isolation: true,
        net_isolation: true,
        note: Some(
            "Mobile runs JavaScript locally in an isolated Web Worker, and connects to a LAN Desktop Companion for Python/C/C++/Rust/Go."
                .to_string(),
        ),
    }
}
