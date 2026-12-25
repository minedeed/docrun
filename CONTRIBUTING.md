# Contributing to DocRun

Thank you for your interest in contributing to **DocRun**! Whether you are fixing a bug, adding a language runner template, improving E-Ink ergonomics, or expanding translations, contributions are welcome.

---

## Development Setup

### 1. Toolchain
- **Rust** (stable via `rustup`)
- **Node.js 22+** and **pnpm 10+**
- **Linux (Ubuntu / Debian)** system libraries:
  ```bash
  sudo apt update && sudo apt install -y \
    build-essential git curl wget file pkg-config \
    libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev \
    librsvg2-dev libxdo-dev bubblewrap
  ```

### 2. Install & Run
```bash
pnpm install
pnpm tauri:dev
```

---

## Verification Checklist (Required Before PR)

Run all three checks locally before opening a pull request:

```bash
pnpm typecheck
pnpm --dir frontend test
cargo test --workspace
```

For production bundle verification:
```bash
pnpm build
```

---

## Project Conventions

1. **E-Ink Boundary**: Disable transition/drawer animations **only** when the active theme is `eink` or running under `DocRun Ink` edition. Keep smooth animations for all standard light/sepia/dark themes.
2. **Modular Boundaries**:
   - New Tauri commands go into the matching domain module under `src-tauri/src/commands/` and are registered in `src-tauri/src/lib.rs`.
   - New frontend IPC wrappers go into `frontend/src/lib/ipc/<domain>.ts` (automatically re-exported by `frontend/src/lib/ipc.ts`).
   - Core sync invariants and metadata mergers belong in `src-tauri/src/sync_common.rs` with unit tests.
3. **Custom Language Runners**:
   - Built-in runners live in `runners/*.toml`. See [docs/RUNNERS.md](docs/RUNNERS.md) for the TOML schema and placeholder variables (`{file}`, `{bin}`, `{dir}`).
   - When adding a new runner, please include a snippet test in `crates/docrun-runner/`.

---

## Good First Contributions

- Add or improve built-in language templates in `runners/*.toml`
- Expand English UI translations in `frontend/src/lib/i18n.ts`
- Add unit tests for Markdown/TipTap round-trips, RSS feeds, or e-book parsers
- Improve accessibility and keyboard navigation across modals
