# Changelog

本文档记录 **DocRun** 各版本及未发布工作区（`Unreleased`）的重要功能新增、交互优化、性能改进与修复。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本（SemVer）](https://semver.org/lang/zh-CN/)。

---

## [0.1.26] - 2026-12-26

### Added（新增）

- **AI 工作台原生 SSH 远程 Linux 项目**
  - Rust 后端实现原生 SSH 远程执行与会话引擎（`src-tauri/src/ai_workbench.rs`、`src-tauri/src/commands/ai_workbench.rs`），Linux/macOS 自动启用 OpenSSH `ControlMaster=auto` + `ControlPersist=10m` 长连接复用，零远端守护进程部署。
  - 新增 `ai_wb_list_ssh_hosts` 命令，自动解析本机 `~/.ssh/config` 主机别名；全链路打通远端 `agy acp --stdio` 桥接、远端目录与 Git 状态检测、远端 `@文件` 模糊检索与上下文读取、右侧 Git Diff 审阅、单文件回滚以及远端 Git Worktree 创建/合并/清理。
  - 新增居中弹窗 `RemoteProjectModal.tsx`（左侧栏顶部服务器按钮、右键空白处/分组目录或空状态均可打开），支持快速选择 `~/.ssh/config` 主机、配置用户名/端口/私钥/远端 `agy` 路径、一键「测试连接」并支持后续编辑连接信息。
  - 左侧栏目录树、聊天区顶栏、独立悬浮窗与启动预热连接全面兼容远程项目展示与重连标识。

- **CLI 配额使用百分比展示与最小化收起**
  - 后端新增 `ai_wb_cli_quota` 命令（基于 `agy usage --json`），同时支持本机与各 SSH 远程主机独立获取配额快照并在每轮对话结束后自动刷新。
  - 左侧栏底部新增 `SidebarCliQuotaCard`（`CliQuotaBadge.tsx`），自动匹配当前模型分组并实时展示 **5 小时限额** 与 **每周限额** 的已用/剩余百分比、风险色阶进度条（翠绿 / 琥珀 / 玫红）与重置倒计时；支持展开完整分组明细与一键手动刷新。
  - 为左侧栏「CLI 已用」卡片新增 **最小化按钮**（`Minus`）及持久化状态（`localStorage`）；最小化后卡片收起释放侧边栏空间，并在底部引擎状态栏右侧保留紧凑百分比胶囊（`SidebarCliQuotaMinimizedPill`），点击即可随时恢复。
  - 主工作台与独立悬浮窗输入框底部新增紧凑用量胶囊（`ComposerCliQuotaPill`），窄分屏/小窗口自动收敛为峰值百分比，点击向上弹出完整配额详情。

- **新建分组目录 / 子目录弹窗与自定义目录选择器**
  - 新增居中弹窗 `CreateFolderModal.tsx`，将原左侧栏内联窄输入框升级为带遮罩的独立创建弹窗（兼容全部浅色/护眼/深色/水墨皮肤）。
  - 支持自动聚焦输入、回车创建（兼容中文 IME 组合态）、`Esc` / 点击遮罩关闭、目标路径面包屑展示以及同级重名实时校验。
  - 所属目录选择器采用 Portal 挂载的主题自适应自定义下拉组件替换原生 `<select>`，带层级阶梯缩进、目录超过 6 个时自动搜索筛选与完整键盘导航（`↑`/`↓`/`Home`/`End`/`Enter`/`Esc`）。
  - 左侧栏右键空白处「新建分组目录…」、右键目录「新建子目录…」、顶栏/悬浮新建按钮与空状态入口已统一接入该弹窗。

### Changed & Performance（优化与改进）

- **悬浮窗热备预池与零闪黑弹出**
  - Rust 侧新增隐藏 Standby 悬浮窗预热池（`ai_wb_prewarm_floating_window`、`ai_wb_mark_standby_ready`、`ai_wb_take_floating_bootstrap`、`ai_wb_reveal_floating_window`），弹出独立悬浮窗可即时复用预热窗口并等待首帧渲染就绪后显窗，消除 WebKitGTK 闪黑。
- **AI 工作台状态读写与流式处理优化**
  - Rust 侧 `ai_wb_load_state`、`ai_wb_save_state`、`ai_wb_patch_state` 迁移至 `tokio::task::spawn_blocking` 异步磁盘执行，避免阻塞异步运行时；单窗口模式下跳过冗余的 `ai-workbench://state-changed` 跨窗广播。
  - 前端新增 `applyAcpEventBatchToTurns`、`compactThreadForPersistence` 与 `splitMarkdownIntoStableBlocks`（`acpHelpers.ts`、`aiWorkbenchHelpers.ts`），支持批量合入流式事件、裁剪历史工具调用冗长载荷以控制状态文件体积，并以分块缓存加速流式 Markdown 渲染。

### Tests（测试）

- 补齐 Rust 单测：SSH 配置解析、Shell 转义与远端 Git 解析、`agy usage --json` 配额解析、悬浮窗 Standby 池绑定与清理等（工作区全部单测通过）。
- 补齐前端 Vitest 单测：SSH 远程配置规范化与比较、CLI 配额分组匹配与倒计时格式化、目录树下拉构建/面包屑/重名校验等（16 个测试集共 92 项单测通过）。

---

## [0.1.25] - 2026-12-26

### Added（新增）

- **剪贴板原生图片粘贴与多模态发送**：主工作台与独立悬浮窗支持 `Ctrl+V` 粘贴截图、拖拽/选图、自动压缩与预览放大；Rust 侧新增 `ai_wb_read_clipboard_images` 原生读图（Wayland/X11/macOS/Windows 兜底），通过 ACP `ContentBlock::Image` 直传 CLI。
- **底部工具栏单行紧凑化**：合并「默认审批」下拉框与「⚡ 全自动」为统一权限下拉选择器，启用容器查询防换行并与 `/plan` 联动。
- **CLI 自动后台预热连接**：启动应用与切换工作台/悬浮窗时按线程并发加锁自动预热连接，减少首轮等待。
- **跨窗口实时流式进度无缝同步**：Rust 维护权威 `ActiveTurnSnapshot` / `PendingPermissionSnapshot` 与全局递增 `seq`，主窗与悬浮窗切换不丢失思考过程、工具步骤与流式正文。
- **需求与交接文档**：新增 `docs/REQUIREMENTS.md` 汇总架构地图、防回归要点与演进路线。

---

## [0.1.24] - 2026-12-26

### Added（新增）

- **Codex 风格 AI 工作台**：支持无限层级项目分组目录、完整右键菜单、项目持久记忆、基于分屏拆分的上下文分支树（`forkedFromThreadId`）、Git Worktree 隔离与 Diff 审阅。
- **独立 OS 级 QQ 多标签悬浮对话窗**：每个会话可独立弹出为无边框圆角桌面窗口，支持窗口置顶、跨窗口拖拽合并为经典左侧垂直多标签、单标签拆出与拖回主窗口停靠。
- **系统托盘与独立生命周期**：关闭主窗口默认最小化到托盘且不影响已弹出的独立悬浮窗，支持托盘菜单一键唤起或彻底退出。
- **Markdown / HTML 导出图片 Base64 内联**：导出时自动内联本地与引用图片。
- **双语官网与文档同步更新**：刷新 `README.md`、`README_EN.md`、`ARCHITECTURE.md` 与 `docrun.ink` 官网文案。

### Fixed（修复）

- 修复 Android 条件编译下 `set_window_background_color` 移动端分支未使用的参数问题。
- Release 工作流新增清理陈旧草稿 Release 的保护逻辑，避免发布冲突。

---

## [0.1.23] - 2026-12-25

### Added（新增）

- 接入 Antigravity ACP Agent，精简顶栏与状态栏交互，并更新标准版与 DocRun Ink 水墨版应用图标。

---

## [0.1.22] - 2026-12-25

### Added & Fixed（新增与修复）

- 模块化重构 Rust、IPC 与设置页面架构；新增本地 MCP 服务、沙箱富媒体输出、AI Diff 代码修复、FSRS 闪卡复习与开源社区规范文档。
- 修复 macOS 无边框窗口最大化出现黑边的问题（按显示器工作区尺寸适配并同步窗口背景色）。
- 优化 GitHub Actions macOS 构建队列配置（`macos-15` 优先并自动回退）。
