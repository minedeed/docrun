# DocRun 产品需求与开发交接文档（Requirements & Handoff）

> **更新日期**：2026-12-26  
> **当前发布版本**：`v0.1.25`  
> **文档用途**：汇总本阶段所有产品需求、交互决策、已完成项、工程防回归要点与后续演进 Backlog，便于直接切入 **DocRun AI 工作台** 接手持续开发（在输入框使用 `@docs/REQUIREMENTS.md` 即可直接引用全文）。

---

## 1. 项目概览与仓库地图

**DocRun**（[docrun.ink](https://docrun.ink) / `minedeed/docrun`）是一款基于 **Tauri v2 + Rust Workspace + React 19 + TypeScript + Tailwind CSS v4** 的本地优先跨端桌面/移动应用，融合三大核心场景：
1. **Markdown 笔记库**（双模式编辑、双向链接、大纲、历史版本、Git / WebDAV / S3 / 百度网盘同步）
2. **Codex 风格本地 AI 工作台**（多项目、多线程、上下文分支拆分、独立 OS 级 QQ 多标签悬浮窗、Git Worktree & Diff 审阅）
3. **沉浸阅读与本地代码沙箱**（网页净化阅读、RSS、EPUB/AZW3/MOBI/TXT/CBZ/PDF 电子书架、多语言本地隔离执行）

### 仓库目录速查
| 目录 / 文件 | 职责 |
| :--- | :--- |
| `src-tauri/src/lib.rs` | Tauri 主入口、单实例处理、**系统托盘菜单**、主窗与 `ai-float-*` 窗口事件生命周期 |
| `src-tauri/src/ai_workbench.rs` | 多线程并发 ACP 进程管理、Provider 注册表、Git Diff / Worktree 引擎、状态原子持久化、`build_acp_prompt_blocks` |
| `src-tauri/src/commands/ai_workbench.rs` | AI 工作台 IPC 命令（会话、Diff、Worktree、互斥锁状态补丁 `ai_wb_patch_state`、独立悬浮窗控制） |
| `src-tauri/src/commands/system.rs` | 系统窗口背景透明圆角、最大化修复、系统字体、应用退出 `quit_docrun_cleanly` |
| `frontend/src/components/ai-workbench/` | AI 工作台核心 UI（`AiWorkbenchView`、`WorkbenchSidebar`、`WorkbenchChatCanvas`、`WorkbenchComposer`、`WorkbenchInspector`、`FloatingChatApp`） |
| `frontend/src/lib/aiWorkbenchHelpers.ts` | 纯逻辑层：状态序列化/解析、无限嵌套目录树、上下文分支 Fork、分屏树操作、QQ 多标签合并/拆出、图片压缩与统一权限选项 |
| `frontend/src/lib/exporter.ts` | Markdown / HTML 导出引擎（含图片自动 Base64 内联） |
| `frontend/src/components/ReaderPane.tsx` | 网页阅读器与书架单行顶栏 UI |
| `infra/baidu-oauth-worker/site.js` | Cloudflare Worker 中英双语官网（`docrun.ink`） |
| `AGENTS.md` | Agent 强制开发规范（`.deb` 安装、水墨屏边界、测试与发版节奏） |

---

## 2. 产品铁律与工程边界（务必遵守）

1. **主题色彩边界**：
   - **禁止使用紫罗兰色（violet/purple）**；所有 AI 工作台、徽章、按钮、悬浮窗与排版必须严格跟随 DocRun 当前皮肤主题（浅色/护眼/深色/水墨自适应）。
2. **水墨屏（E-Ink）边界**：
   - **仅在 `eink` 水墨皮肤与 `DocRun Ink` 模式下**禁用过渡/抽屉/流式打字机动画；其他所有浅色/护眼/深色皮肤必须保留平滑动画。
3. **窗口与工作流极简原则**：
   - 保持工具栏精简克制，能合并为一个控件的绝不并列两个重复控件；
   - **不默认挂载当前笔记库作为 AI 项目**（用户主动添加任意本地项目目录，笔记通过 `@笔记` 按需引用）；
   - **RSS 阅读与 Markdown 笔记保持单窗口独占**，不允许同时打开多个独立主内容窗口造成混乱。
4. **本地 `.deb` 打包与安装规范（`AGENTS.md`）**：
   - 每次执行 `pnpm tauri build --bundles deb` 后，直接执行带绝对路径与 `--reinstall` 的授权安装命令：
     ```bash
     pkexec apt install -y --reinstall /home/deed/projects/note/target/release/bundle/deb/DocRun_<version>_amd64.deb
     ```
5. **发版与验证节奏**：
   - 每次提交或打包前必须通过：`cargo test --workspace`、`pnpm typecheck`、`pnpm --dir frontend test`、`pnpm build`；
   - 先本地出 `.deb` 实测确认无误，再统一升级版本号（`Cargo.toml`、`package.json`、`frontend/package.json`、`src-tauri/tauri.conf.json`）、提交并推送 `v*` tag 触发全平台 CI。

---

## 3. 全量需求清单（按模块整理）

状态图例：✅ 已上线（`v0.1.24` / `v0.1.25`）｜📋 后续规划

### 模块 A：Codex 风格本地 AI 工作台与模式切换
| 编号 | 需求描述 | 状态 | 关键实现说明 |
| :--- | :--- | :---: | :--- |
| A1 | 独立的 Codex 风格 AI 模式窗口，初期接入本地 **Antigravity CLI（`agy acp --stdio`）**，同时预留自定义 ACP / Codex CLI / Claude Code 适配器扩展位 | ✅ | `src-tauri/src/ai_workbench.rs` 实现按 `thread_id` 并发隔离的 ACP 子进程池；支持动态拉取模型、推理深度（Thinking Level）与执行模式 |
| A2 | 左上角 DocRun 小图标一键切换「笔记模式 / AI 模式」（支持 `Ctrl+Shift+A`），**不保留多余的“AI 模式”按钮与“返回笔记”按钮** | ✅ | 切换入口收口至左上角应用图标，界面清爽无重复入口 |
| A3 | AI 模式与普通笔记模式可自由切换且**保持状态与对话记忆不丢失** | ✅ | 状态持久化至 `<app_local_data_dir>/ai_workbench_state.json`，切换模式不销毁运行中线程；重启软件后自动构建历史上下文续接前导（`buildSessionContinuityPreamble`） |
| A4 | AI 抽屉（笔记侧辅助）以**侧边栏内嵌方式打开**，而非遮挡正文的居中悬浮弹窗 | ✅ | `AiAssistantModal` 支持 `docked` 侧边栏模式 |
| A5 | **不自动挂载当前笔记库**为 AI 工作区项目 | ✅ | AI 工作台保持项目列表纯净，由用户通过左侧栏主动添加本地项目目录 |

### 模块 B：左侧树级项目目录、右键操作与分支管理
| 编号 | 需求描述 | 状态 | 关键实现说明 |
| :--- | :--- | :---: | :--- |
| B1 | 左侧树级目录支持**无限层级新建子目录**（像项目管理一样自由分组整理项目） | ✅ | `AiFolder.parentId` 树形结构 + 环路防护 `isDescendantFolder` + 删除文件夹自动提升子目录 `deleteFolderPromotingChildren` |
| B2 | AI 模式左侧栏支持完整的**右键上下文菜单**（新建文件夹、新建子目录、添加项目、新建对话、新建 Worktree 线程、重命名、置顶、删除等） | ✅ | `WorkbenchSidebar.tsx` + `ContextMenu.tsx` |
| B3 | **项目持久记忆（Project Memory）**：每个项目可保存关键约定/结论，新开线程或重启后自动注入 CLI 会话；回复操作栏提供「记住」按钮 | ✅ | `AiProject.memories` + `buildSessionContinuityPreamble` |
| B4 | **基于窗口拆分的分支目录树**：当一个会话向右/向下拆分为独立上下文分支时，左侧目录中该父会话下**递归展开子分支树**（而非按问答轮次展开） | ✅ | `AiThread.forkedFromThreadId` 标识父子分支血缘，`WorkbenchSidebar` 递归渲染分支子节点 |

### 模块 C：上下文引用、审批模式合并与图片粘贴
| 编号 | 需求描述 | 状态 | 关键实现说明 |
| :--- | :--- | :---: | :--- |
| C1 | 支持 `@文件` 引用当前项目文件、**`@笔记` 直接引用 DocRun 笔记库中的任意文档**；**移除冗余的“当前笔记”开关按钮** | ✅ | `WorkbenchComposer.tsx` 支持 `@` 模糊搜索与 `@笔记:` 快捷过滤，发送时自动读取真实文件内容注入上下文 |
| C2 | 审批支持**全自动免确认模式**（自动批准工具、改文件与命令执行，不弹窗打断） | ✅ | `agy acp --stdio --dangerously-skip-permissions` + 协议层自动选 `allow_always` / `allow_once` 兜底 |
| C3 | **合并“默认审批”下拉框与“⚡ 全自动”按钮为同一个下拉选择器，并紧凑化底部工具栏单行排布** | ✅ | `WorkbenchComposer.tsx` 使用 `CompactToolbarSelect` + `buildUnifiedPermissionOptions` 合并为单一紧凑下拉框并启用容器查询防换行；切出全自动自动记忆 `preferredModeId`，`/plan` 同步联动 |
| C4 | **聊天框支持直接粘贴图片**（`Ctrl+V` 截图）、拖拽图片与按钮选图，并原生发给 Antigravity CLI 识图 | ✅ | 前端支持剪贴板粘贴/拖拽/选图、自动压缩超大截图、缩略图预览与点击放大、纯图发送；Rust 侧新增 `ai_wb_read_clipboard_images` 原生读图（Wayland `wl-paste` / X11 `xclip` / macOS / Windows 兜底 WebKitGTK 吞图问题），后端按 ACP `ContentBlock::Image` 透传 |
| C5 | **CLI 初始化自动后台预热连接**（零等待就绪） | ✅ | 应用启动与切入工作台/悬浮窗时按线程并发加锁自动预热连接 CLI，发送消息时平滑复用进行中的握手 |
| C6 | **悬浮窗与主窗口实时流式进度无缝同步**（含窗口最大化独立边界恢复） | ✅ | Rust 维护权威 `ActiveTurnSnapshot` / `PendingPermissionSnapshot` 与全局单调递增 `seq`，跨窗口广播 `PromptStarted`/`PromptFinished`/`PermissionResolved`，切窗不丢思考/工具步骤与流式正文 |

### 模块 D：对话排版、过程折叠与流式动效
| 编号 | 需求描述 | 状态 | 关键实现说明 |
| :--- | :--- | :---: | :--- |
| D1 | 采用 **Design A · 极简杂志流（Editorial Minimal Flow）** 排版方案，解决 Markdown 回复排版杂乱、表格挤压、代码块溢出问题 | ✅ | `frontend/src/index.css` 新增主题自适应 `.docrun-ai-prose` 与 `.docrun-ai-table-wrap` 横向滚动卡片；消息去重边框，操作栏微弱幽灵态悬停显现 |
| D2 | **思考过程 + 工具调用步骤缩减合并到同一行胶囊**，默认折叠，避免刷屏；点击按需展开查看命令/Diff/输出 | ✅ | 单行 `flex-nowrap` 双胶囊（`思考 · N字` + `已完成 N 步 · X 文件 · Y 命令`），展开带柔和过渡动画 |
| D3 | 聊天界面增加**流式输出动画**与入场动效（非水墨屏模式下） | ✅ | `useSmoothStreamText` 60fps 自适应平滑打字机揭示 + 流式闪烁光标 + 顶部 shimmer 进度条 + 思考等待三点动效；E-Ink 模式下自动关闭 |
| D4 | 点击切换分屏/聚焦时，右上角 **`Diff` 按钮不得忽隐忽现导致顶栏跳动** | ✅ | `WorkbenchChatCanvas` 中只要传入 `onToggleInspector` 即稳定渲染 `Diff` 按钮，避免 `mousedown` 引起的水平位移 |

### 模块 E：多窗口拆分与独立 OS 级 QQ 多标签悬浮窗
| 编号 | 需求描述 | 状态 | 关键实现说明 |
| :--- | :--- | :---: | :--- |
| E1 | 右键聊天区（或顶栏图标）支持**向右拆分 / 向下拆分**，基于**当前对话上下文与记忆分叉出独立新路线**（独立 CLI 进程、独立后续历史，**不带入无关新对话**） | ✅ | `createForkedBranchThread` 深拷贝当前上下文历史与 `preferredModeId`，在分屏树中创建独立分支线程；支持拖拽分隔线调整比例 |
| E2 | **独立 OS 级悬浮聊天窗口**：每个会话可弹出为脱离主应用本体的原生桌面窗口（支持窗口置顶、自由拖动/缩放、多开不互相吞掉） | ✅ | Tauri `WebviewWindowBuilder` 创建独立 `ai-float-*` 窗口；通过 `.initialization_script` 注入 `window.__DOCRUN_FLOATING_WIN_ID__` 加载 `<FloatingChatApp />` |
| E3 | **拆分弹出边界修复**：拆分状态下弹出其中一个窗格时，**只弹出单个窗口，不合并其余窗格**；主窗口不保留丑陋的“空闲分屏区域”占位卡片；弹出后原窗格正确清掉且不再复活 | ✅ | `openThreadFloating` 不错误折叠无关分屏；`sanitizeSplitNode` 保留显式 `null`；空白分屏叶渲染为安静画布（仅悬停右上角显示关闭 `×`） |
| E4 | **经典老 QQ 左侧垂直多标签合并体验**：拖住悬浮窗标题栏左侧把手到另一悬浮窗上即可合并为多标签窗口；支持将单个标签拖出拆回独立窗口、拖入另一悬浮窗，或**拖回 DocRun 主窗口直接停靠回去** | ✅ | HTML5 DnD + `emit("ai-workbench://drag-state")` 跨窗口事件广播（兼容 Linux Wayland/X11）+ `.disable_drag_drop_handler()` + 标题栏「合并其他悬浮窗」菜单兜底 |

### 模块 F：系统托盘、圆角无边框与窗口生命周期
| 编号 | 需求描述 | 状态 | 关键实现说明 |
| :--- | :--- | :---: | :--- |
| F1 | **系统托盘状态栏**：关闭 DocRun 主窗口时隐藏到系统托盘，**不一起关闭已弹出的独立悬浮对话窗** | ✅ | `src-tauri/src/lib.rs` 集成 `TrayIconBuilder`（显示主窗口 / 打开 AI 工作台 / 显示全部悬浮对话窗 / 彻底退出 DocRun）；仅当所有悬浮窗均关闭或用户点“彻底退出”时清理子进程退出 |
| F2 | **整体窗口圆角**：主窗口与所有独立悬浮窗均为无边框圆角窗口（最大化时自动切回直角贴边） | ✅ | `tauri.conf.json` 开启 `decorations: false` + `transparent: true`；`set_window_background_color` 保持桌面透明背景让 CSS `rounded-2xl` 干净裁切 |

### 模块 G：笔记、阅读器、导出与主界面精简
| 编号 | 需求描述 | 状态 | 关键实现说明 |
| :--- | :--- | :---: | :--- |
| G1 | **主界面顶栏极简**：移除冗余的“阅读 / 笔记”切换按钮；分屏 / 渲染 / 源码模式整合为单一循环切换按钮；本地沙箱语言管理移入「设置」中 | ✅ | 顶栏控件大幅精简，空间更专注写作与阅读 |
| G2 | **RSS 阅读与 Markdown 笔记单窗口独占**（不允许多个同类窗口同时并排打开） | ✅ | 统一主视口互斥切换逻辑 |
| G3 | **书架 / 网页阅读器顶栏重构**：拆分原混合地址栏，次要操作收纳进菜单，并压实为**单行紧凑顶栏** | ✅ | `ReaderPane.tsx` 单行布局与菜单收纳 |
| G4 | **Markdown 支持内嵌图片，导出 Markdown / HTML 时自动将本地/引用图片转成 Base64 内联导出** | ✅ | `frontend/src/lib/exporter.ts` 实现 `inlineMarkdownImagesAsBase64`（含 3 项 Vitest 单测） |

### 模块 H：官网、README 与全平台 CI/CD
| 编号 | 需求描述 | 状态 | 关键实现说明 |
| :--- | :--- | :---: | :--- |
| H1 | 更新双语官网（`docrun.ink`）、中英文 `README`、`ARCHITECTURE.md` 与 Release 文案 | ✅ | 已提交并合入 `v0.1.24`（注：官网 `infra/baidu-oauth-worker/site.js` 需按需执行 `wrangler deploy` 部署上线） |
| H2 | 全平台 GitHub Actions CI + Release（Linux `.deb`/`.AppImage`、Windows `.msi`/`.exe`、macOS `aarch64`+`x64` `.dmg`、Android 标准版 + DocRun Ink 水墨版 APK） | ✅ | `v0.1.24` 全绿发布，并已加入未发布草稿 Release 自动清理防冲突机制 |

---

## 4. 关键防回归技术备忘（踩坑总结）

后续在 DocRun AI 工作台里继续迭代时，下面 6 条坑点务必保留在上下文或项目记忆中：

1. **Tauri v2 生产构建会吞掉/编码 `WebviewUrl::App("index.html?foo=bar")` 的 query 参数**  
   - **正确做法**：独立悬浮窗统一加载 `WebviewUrl::App("index.html".into())`，通过 `.initialization_script("window.__DOCRUN_FLOATING_WIN_ID__ = ...")` 同步注入窗口 ID，并在 `frontend/src/main.tsx` 增加 `currentWindow.label` 兜底识别。
2. **Linux Wayland 跨窗口拖拽合并必须配合 Tauri 全局事件广播**  
   - Wayland 下 HTML5 `dataTransfer.getData()` 跨原生 Webview 窗口可能被限制，且 Tauri 默认原生文件拖拽处理器会拦截 HTML5 `drop`。  
   - **正确做法**：`ai-float-*` 窗口保持 `.disable_drag_drop_handler()`，拖拽起止同步 `emitFloatingDragState` 广播，目标窗口优先读 `dataTransfer` 并无缝回退到 `activeDragRef`。注意输入框图片拖拽时必须排除 `application/x-docrun-ai-float`！
3. **多窗口并发写状态必须走 Rust 互斥锁局部补丁 `ai_wb_patch_state`**  
   - 切勿让多个悬浮窗同时全量覆写 `ai_workbench_state.json`，否则后写窗口会覆盖先写窗口的 `floatingChats` 或 `threads`。
4. **Android 条件编译边界（`#[cfg(mobile)]` / `#[cfg(not(desktop))]`）**  
   - `src-tauri/Cargo.toml` 中 `tray-icon` 与 `tauri-plugin-single-instance` 必须保持在 `[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]` 下；
   - 新增或修改 `#[tauri::command]` 时，**函数参数和返回值类型不能使用 `#[cfg(desktop)]` 修饰**，函数体内 `#[cfg(mobile)]` / `#[cfg(not(desktop))]` 分支务必严格检查变量名（之前曾因 `_color` vs `color` 导致 Android CI 失败）。
5. **Tauri 2.13+ 窗口透明与圆角**  
   - `macOSPrivateApi` 在 Tauri 2.12.1+ 已是内置无操作项，`"transparent": true` 可跨 Linux/Windows/macOS 通用；不要在桌面端 `set_window_background_color` 覆盖不透明背景色，否则会破坏 `rounded-2xl` 圆角裁切。
6. **Git 忽略项提醒**  
   - `Cargo.lock` 在 `.gitignore` 中，不要尝试 `git add Cargo.lock`；发版升版本只改 4 个文件：`Cargo.toml`、`package.json`、`frontend/package.json`、`src-tauri/tauri.conf.json`。

---

## 5. 后续待办与推荐演进路线（Backlog）

### 近期优先（P0 / P1）
- [ ] **部署最新官网到 Cloudflare Worker（`docrun.ink`）**：将已提交的 `infra/baidu-oauth-worker/site.js` 执行 `wrangler deploy` 上线。
- [ ] **主窗口本地图片拖拽支持增强**：检查主窗口是否需要通过 Tauri `onDragDropEvent` 支持从系统文件管理器直接拖图片文件到 AI 输入框（当前 `Ctrl+V` 粘贴与点击「图片」按钮在主窗口/悬浮窗均已完全可用，悬浮窗同时支持 HTML5 拖拽）。

### 中期演进（P2）
- [ ] **接入更多本地 CLI 引擎适配器**：`src-tauri/src/ai_workbench.rs` 已预留 `AgentProviderKind::Codex` 与 `AgentProviderKind::Claude` 枚举与本地可执行文件探测，可逐步实现其流式事件与工具调用适配器。
- [ ] **AI 侧边栏（笔记模式 `AiAssistantModal` / `AntigravityAgentTab`）同步支持粘贴图片**：目前完整图片粘贴已覆盖 AI 工作台主窗口与悬浮窗，可按需复用到笔记侧边栏的 ACP 标签页。
- [ ] **独立悬浮窗增强**：支持记住每个悬浮窗的屏幕坐标位置、快捷键全局唤起/隐藏悬浮窗、未读消息系统通知或托盘角标提示。
- [ ] **分支对比与合并视图**：利用左侧目录已建立的父子分支血缘（`forkedFromThreadId`），支持一键并排对比两条探索分支的结论或汇总结果回写到 DocRun 笔记。

---

## 6. 切入 DocRun AI 工作台开发速查

把本项目目录 `/home/deed/projects/note` 添加到 **DocRun AI 工作台** 左侧后，推荐这样开始：

1. **建议先加入当前项目的「持久记忆」**：
   - `本项目技术栈为 Tauri v2 + Rust Workspace + React 19 + TypeScript + Tailwind CSS v4，包管理器使用 pnpm。`
   - `开发与发版规范严格遵守仓库根目录 AGENTS.md：禁止使用紫罗兰色、仅在 eink/DocRun Ink 下禁用动画、打包 .deb 后直接 pkexec apt install -y --reinstall <绝对路径>、提交前运行 cargo test --workspace && pnpm typecheck && pnpm --dir frontend test。`
   - `修改 src-tauri 命令时必须保证 #[cfg(mobile)] / #[cfg(not(desktop))] 分支无编译错误，确保 Android CI 一次通过。`
2. **首轮对话推荐直接引用本文档**：
   - 输入 `@docs/REQUIREMENTS.md` 和 `@AGENTS.md`，例如：  
     > `请先阅读 @docs/REQUIREMENTS.md 和 @AGENTS.md，了解项目现状与开发规范，接下来我们继续推进 P0/P1 需求。`
3. **常用本地命令**：
   ```bash
   # 全量验证（提交/打包前必跑）
   cargo test --workspace && pnpm typecheck && pnpm --dir frontend test && pnpm build

   # 本地打包 .deb 并授权重装实测
   pnpm tauri build --bundles deb
   pkexec apt install -y --reinstall /home/deed/projects/note/target/release/bundle/deb/DocRun_0.1.25_amd64.deb
   ```
