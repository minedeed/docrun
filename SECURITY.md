# Security Policy & Threat Model

DocRun executes untrusted tutorial code locally, fetches arbitrary web pages, syncs user notes to third-party cloud storage, and exposes an opt-in local LAN Companion & MCP HTTP server. Security boundaries are treated as core product invariants.

---

## 1. Local Code Execution Sandbox (`crates/docrun-sandbox`)

All code snippets executed from Markdown notes, the clean web reader, LAN Companion, or MCP `sandbox_run_code` run inside OS-level isolation:

- **Linux (Primary: Bubblewrap `bwrap`)**:
  - Mounts host system paths (`/usr`, `/lib`, `/bin`, etc.) **read-only**.
  - Isolates `$HOME` and provides a fresh ephemeral writable `/workspace` directory that is destroyed on exit.
  - **Network disabled by default** (`--unshare-net`). Remote Companion and MCP calls forcibly lock `allow_network = false`.
  - Enforces physical memory caps, output byte truncation limits, and hard timeouts with process-group termination.
- **Linux (Fallback: Kernel Landlock + `rlimit`)**:
  - When `bwrap` is unavailable or blocked by container/AppArmor policies, DocRun falls back to pure-Rust Landlock LSM path restrictions + `setrlimit` and explicitly displays the active sandbox backend in the status bar.
- **macOS**: `sandbox-exec` (Apple Seatbelt profile blocking network and restricting writes to the temp workspace) + `setrlimit` + process-group kill.
- **Windows**: Win32 **Job Objects** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, memory & active-process limits) + isolated temp directory & sanitized environment.
- **Browser / Mobile**: Embedded JavaScript runs inside a sandboxed Web Worker with timeout termination.

> Note: User-configured custom runners (`.docrun/runners/*.toml`) inherit the same sandbox backend, timeout, and network defaults.

---

## 2. Cloud Sync End-to-End Encryption (`DOCRUN_E2EE_V1`)

Optional E2EE in `src-tauri/src/sync_common.rs` encrypts every uploaded file client-side before it reaches WebDAV, S3/R2, or Baidu Netdisk:

- **Key Derivation**: PBKDF2-HMAC-SHA256 (`60,000` rounds) with a random 16-byte salt.
- **Authenticated Encryption**: AES-256-GCM with a fresh random 12-byte nonce per file encryption.
- **Wire Frame**: `DOCRUN_E2EE_V1\0\0` (16B magic) || `salt` (16B) || `nonce` (12B) || `ciphertext + 16B GCM tag`.
- **Tamper & Passphrase Verification**: Any 1-bit modification to salt, nonce, ciphertext, or authentication tag fails decryption and aborts overwriting local data.
- **Remote Wipe Guard**: If a previously synced cloud root suddenly returns `0` files while `>= 3` previously synced files remain intact locally, DocRun refuses to delete local files and re-uploads instead.

---

## 3. Local Credential Store & Network Endpoints

- **Encrypted Secret Store (`src-tauri/src/secure_store.rs`)**: API keys, WebDAV/S3/Baidu secrets, and E2EE passphrases are stored encrypted on disk inside the app-local data directory rather than plain `localStorage` in Tauri native builds.
- **LAN Companion & MCP Server (`companion.rs` + `mcp.rs`)**:
  - **Opt-in only** (stopped by default until explicitly started by the user).
  - Protected by a random high-entropy pairing token (`X-DocRun-Token` or `Authorization: Bearer <token>`).
  - Per-IP authentication failure rate limiting locks out brute-force attempts (HTTP `429`).
  - Static asset serving enforces strict path-traversal rejection.
- **Reader & Rich Output Sanitization**:
  - Fetched web pages, e-book chapters, and sandbox `<svg>` outputs are sanitized with `DOMPurify` before rendering.

---

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities (especially sandbox escapes, E2EE flaws, or path traversal). Instead, report privately via GitHub Security Advisories on the repository so we can validate, patch, and coordinate disclosure responsibly.
