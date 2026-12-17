// Prevents additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
fn apply_linux_webkit_workarounds() {
    use std::env;
    use std::path::Path;

    // Allow power users to explicitly opt out of automatic WebKitGTK GPU workarounds.
    if env::var_os("DOCRUN_KEEP_DMABUF").is_some()
        || env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_some()
    {
        return;
    }

    // WebKitGTK 4.1 + Wayland on proprietary NVIDIA drivers (or container/VM GPUs)
    // frequently hits blank/black window frames with DMA-BUF enabled.
    let has_nvidia = Path::new("/proc/driver/nvidia/version").exists()
        || Path::new("/sys/module/nvidia").exists();
    let is_wayland = env::var("XDG_SESSION_TYPE")
        .map(|v| v.eq_ignore_ascii_case("wayland"))
        .unwrap_or(false)
        || env::var_os("WAYLAND_DISPLAY").is_some();

    if has_nvidia && is_wayland {
        // Safety: invoked on the main thread before Tauri/GTK spawns any threads.
        unsafe {
            env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    apply_linux_webkit_workarounds();

    docrun_lib::run()
}
