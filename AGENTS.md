# DocRun Agent Guidelines (`AGENTS.md`)

## 本地 `.deb` 打包与安装约定

- 每次在 Linux 本地打包完 `.deb`（如 `pnpm tauri build --bundles deb`）后，**直接调用系统授权命令安装最新的 `.deb` 包**，由用户直接弹窗输入密码授权，而不要仅输出命令让用户手动复制执行：
  ```bash
  pkexec apt install -y --reinstall /home/deed/projects/note/target/release/bundle/deb/DocRun_<version>_amd64.deb
  ```
- 注意事项：
  - 必须传入 `.deb` 的**绝对路径**（`pkexec` 提权后会切换工作目录）。
  - 必须附带 `--reinstall`，避免本地反复调试同一版本号时被 `apt` 跳过安装。
  - 若当前环境无桌面会话（无 `DISPLAY` / `WAYLAND_DISPLAY`）或无 `pkexec`，再回退提示用户手动执行 `sudo apt install --reinstall ...`。

## 工程与体验约定

- **水墨屏（E-Ink）边界**：仅在 `eink` 水墨皮肤与 `DocRun Ink` 模式下禁用过渡/侧边栏抽屉动画；其他所有浅色/护眼/深色皮肤应保留平滑动画。
- **验证要求**：提交或打包前优先运行 `cargo test --workspace`、`pnpm typecheck` 与 `pnpm --dir frontend test`。
- **发版节奏**：先本地出 `.deb` 供用户安装实测；待用户确认无误后，再统一升级版本号、提交 Git 并推送 tag 触发全平台 CI 构建。
