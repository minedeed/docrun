# DocRun (`docrun.ink`)

[中文说明](README.md) · [Architecture](ARCHITECTURE.md) · [Security Model](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Custom Runners](docs/RUNNERS.md)

**Local-first cross-platform programming notebook, Codex-style AI coding workbench, immersive reader, and isolated multi-language sandbox — with E-Ink (`DocRun Ink`), FSRS flashcards, and a built-in local MCP Server.**

> **Core Loop**: Read web tutorials, RSS feeds, or native EPUB/AZW3/PDF books → edit and safely run tutorial code snippets inline inside an offline sandbox → highlight, annotate, and export portable `.md` notes (with automatic Base64 image inlining) → switch into **AI Workbench Mode** (`Ctrl+Shift+A`) to run concurrent Antigravity CLI agents across local projects with context-forking split panes, independent desktop floating chat windows, and live Git Diff review.

---

## Key Features

- **Codex-Style Local AI Workbench (Antigravity CLI / Extensible ACP)**:
  - **One-Click Mode Switch & Persistent Memory**: Toggle between Notes and AI Workbench via the top-left DocRun icon or `Ctrl+Shift+A`; manage unlimited nested project folders, per-project persistent memory, and restart-safe session continuity.
  - **Context-Forking Split Panes & Recursive Branch Tree**: Splitting right or down forks a brand-new independent conversation branch inheriting full prior history and memory on its own concurrent CLI process, organized as a recursive branch tree in the sidebar.
  - **Detached Native Floating Windows, Classic QQ Multi-Tab Merge & System Tray**: Pop out any chat into a true OS-level independent desktop window (with Always-on-Top pin & drag-back docking); drag one floating window onto another to merge into a classic QQ left-vertical session bar and tear tabs back out anytime; closing the main window hides to the system tray while keeping desktop floating windows alive.
  - **Git Worktree Isolation, Full-Auto Approval & Editorial Stream UX**: Built-in unified Git Diff review & single-file revert, Worktree creation and one-click merge back to main, live Full-Auto / Manual approval toggle, `@file` & `@笔记` (Vault note) context mentions, `/` slash commands, editorial typography, single-row collapsed tool activity pills, and 60fps smooth streaming animations (auto-disabled on E-Ink).
- **100% Standard Local Markdown & 3-Way Encrypted Cloud Sync**:
  - Clean CommonMark + GFM `.md` files stored directly on disk with zero vendor lock-in (exporting `.md` / `.html` automatically inlines local Vault images as self-contained **Base64 Data URIs**); automatic vault-wide `[[wikilink]]` rewriting on rename/move, drag-and-drop folder tree, version history, recycle bin, and orphan image/asset cleanup.
  - 3-way bidirectional sync & multi-destination backup for **WebDAV**, **S3 / Cloudflare R2 / OSS / MinIO**, **Baidu Netdisk OpenAPI**, and **Git**, featuring remote wipe protection, smart JSON merge for reading progress/highlights/RSS/FSRS decks, visual diff merge, local AES-256-GCM secret storage, and optional **End-to-End Encryption (E2EE, `DOCRUN_E2EE_V1`)**.
- **Dual-Mode Editor, Rich Sandbox Outputs & BYOK AI**:
  - Lossless switching (`Ctrl+/`) between WYSIWYG (TipTap) and raw source (CodeMirror 6), with `/` slash blocks, `[[` wikilink autocomplete, KaTeX math, lazy Mermaid diagrams, YAML Frontmatter, Callouts, and footnotes.
  - **Rich Media Sandbox Output**: Supports `__DOCRUN_RICH__` charts/PNG/SVG/collapsible JSON trees/tables, standalone `<svg>` auto-rendering, and automatic headless `matplotlib` `plt.show()` inline PNG capture.
  - **BYOK Local/Cloud AI Assistant & One-Click Error Diff Fix**: Connect directly to local **Ollama** or OpenAI-compatible endpoints (DeepSeek, OpenAI, SiliconFlow, OpenRouter) for note Q&A, FTS5 RAG, and **one-click AI error diagnosis with line-by-line diff apply** directly inside failed code blocks.
- **Built-In Local MCP Server (`POST /mcp`)**:
  - Expose your local Markdown Vault, reading highlights, and offline isolated sandbox via standard **Model Context Protocol (JSON-RPC 2.0 Streamable HTTP)** to Claude Code, Cursor, Antigravity, or any MCP client (`vault_list_notes`, `vault_search`, `vault_read_note`, `vault_write_note`, `vault_list_tags`, `vault_get_backlinks`, `reader_list_highlights`, `sandbox_run_code`), with 1-click JSON config copy in the Companion panel.
- **3-in-1 Immersive Reader × FSRS Spaced-Repetition Flashcards**:
  - **Clean Web Reader & MV3 Web Clipper (`extensions/web-clipper`)**: Readability + DOMPurify extraction, multi-color highlights, inline code sandbox execution, dictionary lookup + `Vocabulary.md`, and TTS read-aloud.
  - **Native E-Book & PDF.js Reader**: EPUB / AZW3 / MOBI / TXT / CBZ / PDF with TOC, book-wide search, reading timer, dual-column spread, and global Highlights Hub that syncs structured `Reading Notes/<Title>.md`.
  - **RSS / Atom Reader**: OPML import/export, automatic GB18030/UTF-8 decoding, scheduled background refresh.
  - **FSRS Spaced-Repetition Flashcards**: One-click import from reading highlights, `Vocabulary.md`, and Markdown `Q: / A:` or `Term :: Definition` notes; syncs across devices via `.docrun/srs_cards.json`; supports Anki TSV export and E-Ink volume-key review.
- **Language-Agnostic Isolated Local Sandbox**:
  - **Linux**: Unprivileged **Bubblewrap (`bwrap`)** namespaces (read-only host, isolated `$HOME`, offline by default, memory/timeout limits), with automatic pure-Rust **Landlock + `rlimit`** fallback.
  - **macOS**: `sandbox-exec` (Seatbelt) + `setrlimit` + process-group cleanup.
  - **Windows**: Win32 **Job Objects** (forced process-tree kill, process count & memory caps).
  - 12 built-in TOML runners (Python, JS, TS, built-in SQLite SQL, C, C++, Rust, Go, Java, Ruby, Zig, Bash), live interactive stdin/EOF, plus a visual Custom Runner manager (`.docrun/runners/*.toml`).
- **Mobile & E-Ink (`DocRun Ink`) Native Adaptation**:
  - Separate co-installable Android standard & **DocRun Ink** APKs: zero-animation E-Ink theme, pure-white high contrast, hardware volume-key paging & flashcard review, adaptive content-aware pagination, and LAN Desktop Companion pairing.

---

## Quick Start (Development)

### Prerequisites
- Rust (stable) & Cargo
- Node.js 22+ & `pnpm` 10+
- On Linux (Ubuntu / Debian):
  ```bash
  sudo apt update && sudo apt install -y \
    build-essential git curl wget file pkg-config \
    libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev \
    librsvg2-dev libxdo-dev bubblewrap
  ```

### Run & Test
```bash
pnpm install
pnpm tauri:dev
```

Run the full verification suite:
```bash
pnpm typecheck
pnpm --dir frontend test
cargo test --workspace
```

---

## License

Dual-licensed under [MIT](https://opensource.org/licenses/MIT) or [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0).
