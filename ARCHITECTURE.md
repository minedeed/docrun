# DocRun Architecture

DocRun is a local-first desktop & mobile application built with **Tauri v2**, a modular **Rust workspace**, and a **React 19 + TypeScript + Tailwind CSS v4** frontend.

---

## High-Level System Overview

```mermaid
flowchart TB
    UI["Frontend (React 19 + TipTap + CodeMirror 6 + PDF.js)"]
    IPC["Domain IPC Layer (frontend/src/lib/ipc/*)"]
    CMD["Tauri Commands (src-tauri/src/commands/*)"]
    STATE["AppState & SaveWorker (src-tauri/src/state.rs)"]

    VAULT["crates/docrun-vault (Markdown CRUD, SQLite FTS5, Graph, Large Files)"]
    READER["crates/docrun-reader (Web Fetch, RSS, EPUB/AZW3/PDF, Highlights)"]
    RUNNER["crates/docrun-runner (TOML Runners, Snippet Wrapping, SQLite SQL)"]
    SANDBOX["crates/docrun-sandbox (Linux bwrap/Landlock, macOS Seatbelt, Win Job Objects)"]
    SYNC["Cloud Sync & E2EE (sync_common, webdav, s3_backup, baidu_pan)"]
    COMP["LAN Companion & MCP Server (companion.rs + mcp.rs)"]

    UI --> IPC
    IPC --> CMD
    CMD --> STATE
    CMD --> VAULT
    CMD --> READER
    CMD --> RUNNER
    CMD --> SYNC
    CMD --> COMP
    RUNNER --> SANDBOX
    COMP --> VAULT
    COMP --> READER
    COMP --> RUNNER
```

---

## Rust Workspace Crates

| Crate / Module | Responsibility |
| :--- | :--- |
| `crates/docrun-sandbox` | Cross-platform process isolation trait (`SandboxBackend`): Linux `bwrap` + Landlock fallback, macOS Seatbelt, Windows Job Objects, and mobile stub. |
| `crates/docrun-runner` | Declarative TOML runner registry (`runners/*.toml` + Vault overlay `.docrun/runners/*.toml`), auto-wrapping partial snippets (Rust/C/C++/Go/Java/Zig), line-number remapping, and embedded SQLite runner. |
| `crates/docrun-vault` | Local `.md` CRUD with atomic writes, path-traversal guards, SQLite FTS5 + CJK search, tag/backlink/graph index, trash, revision history, backups, Git sync, orphan asset cleanup, and streaming large-file / Base64 tools. |
| `crates/docrun-reader` | HTTP page fetcher + anti-hotlink image cache, RSS/Atom + OPML engine, non-destructive native e-book shelf (EPUB / AZW3 / MOBI / TXT / CBZ / PDF), global highlights hub, reading note markdown sync, and dictionary lookup. |
| `src-tauri/src/state.rs` | `AppState`, single-threaded coalescing `SaveWorker` (keeps UI/IPC non-blocking and SQLite contention-free), recursive file watcher with internal-write suppression, and launch open-file queue. |
| `src-tauri/src/commands/*` | Domain-split Tauri command handlers: `vault.rs`, `sync.rs`, `reader.rs`, `runner.rs`, `tools.rs`, `ai.rs`, `acp.rs`, `ai_workbench.rs`, `system.rs`. |
| `src-tauri/src/ai_workbench.rs` & `acp.rs` | Concurrent multi-thread Codex-style AI Workbench runtime (`Antigravity CLI` / custom ACP), full-auto & interactive permission flow, Git Diff/revert, Worktree create/merge, independent native desktop floating windows (`ai-float-*`), mutex-guarded atomic state patching, and desktop system tray lifecycle. |
| `src-tauri/src/sync_common.rs` | Authoritative 3-way sync engine: path filter, remote wipe guard, conflict strategies, commutative JSON semantic merge (RSS, ebook progress/annotations, highlights, FSRS deck), and `DOCRUN_E2EE_V1` AES-256-GCM encryption. |
| `src-tauri/src/companion.rs` & `mcp.rs` | Authenticated local/LAN HTTP server serving Mobile PWA, browser Web Clipper (`/api/clip`), remote sandbox execution, and standard JSON-RPC 2.0 **MCP Server** (`POST /mcp`). |
| `src-tauri/src/secure_store.rs` | App-local AES-256-GCM encrypted credential store for API keys, sync secrets, and E2EE passphrases. |

---

## Frontend Structure (`frontend/src/`)

- **`lib/ipc/*`**: Domain-split IPC wrappers (`sharedTypes`, `transport`, `vault`, `sync`, `runner`, `reader`, `ebook`, `rss`, `tools`, `system`, `ai`, `acp`, `aiWorkbench`) re-exported through `lib/ipc.ts`, with transparent fallback to LAN Companion or in-memory preview when running outside Tauri.
- **`components/ai-workbench/*` & `lib/aiWorkbenchHelpers.ts`**: Full Codex-style AI Workbench (`AiWorkbenchView`, `WorkbenchSidebar`, `WorkbenchChatCanvas`, `WorkbenchComposer`, `WorkbenchInspector`, `FloatingChatApp`) featuring recursive context-forking branch trees, independent OS floating windows with cross-window classic QQ vertical multi-tab drag-merge, editorial Markdown typography, and 60fps streaming reveal.
- **`store/docrunStore.ts`**: Global Zustand store for Vault snapshot, active note, theme, runners, Notebook context mode, and persisted settings.
- **`components/MarkdownEditor.tsx` & `RunnableCodeBlock.tsx`**: Dual-mode TipTap WYSIWYG + CodeMirror 6 editor with lazy CodeMirror mounting, Notebook context stitching, rich media output (`RichOutputPanel.tsx`), and BYOK AI error diagnosis with Diff apply (`CodeAiFixPanel.tsx`).
- **`components/settings/*`**: Modular settings tabs (`GeneralTab`, `AppearanceTab`, `EditorTab`, `SyncTab`, `BackupTab`, `KeymapsTab`, `SandboxTab`) backed by `useSyncBackupState.ts`.
- **`components/FlashcardsModal.tsx` & `lib/fsrs.ts`**: FSRS-4.5/5 spaced-repetition scheduler syncing to `.docrun/srs_cards.json` across desktop, Android, and DocRun Ink.

---

## Vault On-Disk Layout

```text
<VaultRoot>/
├── *.md                           # User's 100% standard Markdown notes
├── assets/                        # Pasted screenshots & localized images
├── Reading Notes/                 # Auto-synced reading notes from highlights
├── Vocabulary.md                  # Saved dictionary lookups
└── .docrun/
    ├── index.sqlite               # Local-only FTS5 & graph index (not synced)
    ├── history/                   # Local revision snapshots (not synced)
    ├── trash/                     # Local recycle bin (not synced)
    ├── runners/*.toml             # Custom language runners (synced)
    ├── srs_cards.json             # FSRS flashcard deck & review log (synced + merged)
    ├── reader/                    # RSS feeds, saved articles & highlights (synced + merged)
    └── books/<book_id>/           # Native e-book shelf; progress & annotations synced + merged
```
