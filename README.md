# DocRun (`docrun.ink`)

[English README](README_EN.md) · [系统架构](ARCHITECTURE.md) · [安全模型](SECURITY.md) · [贡献指南](CONTRIBUTING.md) · [自定义 Runner](docs/RUNNERS.md)

本地优先的跨端编程学习、技术写作、沉浸阅读与本地 AI 编码工作台：**标准 Markdown 双模笔记 × Codex 风格本地 AI 工作台（Antigravity CLI / ACP）× 网页/RSS/原生电子书阅读空间 × 不限语言的本地隔离沙箱 × FSRS 闪卡与本地 MCP Server × 墨水屏（DocRun Ink）与全平台同步**。

> **核心闭环**：在沉浸阅读器里读网页教程、RSS 订阅或原版 EPUB/AZW3/PDF 电子书 → 原地修改并安全试跑教程里的代码 → 划词多色高亮、写批注或整理为标准 `.md` 笔记（导出支持图片自动 Base64 内嵌）→ 点击左上角图标一键切入 **AI 工作台模式**，在任意本地项目目录中多分支并行协作、审阅实时 Git Diff 与弹出独立桌面悬浮窗。

---

## 核心特性

- **Codex 风格本地 AI 工作台（Antigravity CLI / 可扩展 ACP 架构）**：
  - **一键无缝切换 & 持久记忆**：点击左上角 DocRun 图标或按 `Ctrl+Shift+A` 即可在笔记空间与 AI 工作台间随时切换并记住状态；支持无限嵌套的项目分组目录树、任意本地代码目录挂载、**项目级持久记忆**与重启自动续接上下文。
  - **上下文分支拆分 & 递归分支树**：支持向右 / 向下无限拆分聊天界面——拆分时自动**克隆当前上下文与记忆分叉出独立分支路线**，启动各自独立的 CLI 进程互不干扰，并在左侧边栏以递归分支目录树清晰呈现。
  - **独立原生桌面悬浮窗 & 经典 QQ 左侧多标签合并**：任意会话可弹出为真正脱离主软件本体的原生桌面窗口（支持置顶、缩放、拖回主窗口停靠）；按住悬浮窗标题标签拖到另一个悬浮窗即可合并为**经典 QQ 左侧竖排会话栏**，并支持将单个会话拖出重新拆回独立窗；内置**系统托盘状态栏**，关闭主窗口隐藏到托盘不关闭桌面悬浮窗。
  - **Git Worktree 隔离、全自动审批与编辑部极简排版**：支持多线程并发执行、Git Worktree 隔离与一键合并回主分支、实时统一 Diff 审阅与单文件回滚、`⚡ 全自动 / 需审批` 动态切换、`@文件` 与 `@笔记` 引用 DocRun 笔记库、`/` 快捷指令、编辑部极简流排版、单行收拢思考与工具步骤，以及 60fps 丝滑流式输出动画（水墨屏自动禁用动画）。
- **100% 本地标准 `.md` 文件 & 三向安全云同步**：不锁死用户数据，磁盘上始终保存干净的 CommonMark + GFM `.md` 文件（导出 `.md` 与 `.html` 自动将本地图片转为 **Base64 内嵌**，单文件随处便携不丢图），支持重命名笔记/文件夹自动同步重写全库 `[[wikilinks]]`、目录树拖拽移动、笔记置顶、历史快照、回收站、孤立图片/附件（`assets/`、`**/assets/**` 与散落图）缩略图预览与按项清理（支持同步清理云端）；内置 **百度网盘官方 OpenAPI**、**WebDAV（坚果云 / Nextcloud / Alist）**、**S3 / Cloudflare R2 / OSS / MinIO** 三向双向云同步与多目标备份，以及 **Git 一键同步**——支持双向删除与重命名传播、远程清空保护、RSS/电子书进度与批注 JSON 智能合并、打开/保存/定时自动同步、**同步冲突可视化合并**、**本机 AES-256-GCM 凭据加密库**，以及可选 **端到端加密（E2EE）云同步**。
- **双模编辑器、富媒体输出与 BYOK AI 协作**：所见即所得（TipTap）与纯源码模式（CodeMirror 6）随时无损切换（`Ctrl+/`），支持 `/` 快捷插入块、`[[` 双向链接自动补全、KaTeX 数学公式、Mermaid 流程图按需懒加载预览、YAML Frontmatter、折叠块、Callout、脚注、文档内正则查找跳转、`Ctrl+滚轮` 全局缩放与粘贴截图自动落盘 `assets/`；内置 **BYOK 本地 / 云端 AI 写作与知识助手**（直连本机 **Ollama** 或 DeepSeek / OpenAI / SiliconFlow / OpenRouter 兼容接口，支持当前笔记上下文、全库 FTS5 RAG 检索问答、流式输出以及**沙箱报错 AI 一键诊断与行级 Diff 应用修复**）。
- **FSRS 间隔重复闪卡 & 内置本地 MCP Server**：
  - **FSRS 闪卡复习（跨端云同步 + 墨水屏适配）**：一键同步阅读高亮、生词本 `Vocabulary.md` 与笔记 `Q:/A:`、`词条 :: 释义` 问答生成复习队列，通过 `.docrun/srs_cards.json` 参与三向云同步与智能合并，支持键盘与墨水屏音量键操作及 Anki TSV 导出；
  - **内置本地 MCP Server（`POST /mcp`）**：在伴侣服务中以标准 JSON-RPC 2.0 Streamable HTTP 暴露 8 个本地工具（`vault_search` / `vault_read_note` / `vault_write_note` / `vault_list_notes` / `vault_list_tags` / `vault_get_backlinks` / `reader_list_highlights` / `sandbox_run_code`），支持在伴侣弹窗一键复制 Claude Code / Cursor / Antigravity 配置 JSON。
- **三合一沉浸阅读空间 × 全局批注沉淀**：
  - **类简悦网页阅读器 & 浏览器剪藏扩展**：Rust 侧 `reqwest` 抓取任意网页并缓存防盗链图片，Readability + DOMPurify 清洗正文，支持 9 套浅色/护眼/深色/E-Ink 主题、原网页/内置窗口切换、划词多色高亮与点击浮窗批注、摘录回链卡片、**划词查词翻译与生词本（`Vocabulary.md`）**、**语音朗读（TTS）**，以及**教程代码块原地断网沙箱试运行**；附带 Chrome / Edge MV3 **浏览器剪藏插件（`extensions/web-clipper`）**，通过本地 Companion `/api/clip` 直接剪藏已登录渲染好的网页（公众号/知乎/付费专栏/内网文档）；
  - **原生电子书 & PDF.js 直读（EPUB / AZW3 / MOBI / TXT / CBZ 漫画 / PDF）**：PDF 采用 **PDF.js 原生 Canvas + TextLayer 引擎**，支持目录、全文搜索、页码记忆、夜间反色/水墨高对比滤镜、音量键翻页与划词高亮批注；EPUB/AZW3/TXT 支持跨章无缝滚动、左右翻页与宽屏双栏对开、章节 TTS 朗读、阅读时长统计与书内全文搜索；
  - **RSS / Atom 订阅阅读 & 官方 RSS Bridge**：接入 `docrun.ink/rss` 官方热榜/动态推荐源目录、OPML 分类导入导出、GB18030/UTF-8 编码自动识别、未读/星标过滤、全文抓取与打开/后台定时自动刷新；
  - **全局高亮与批注汇总中心**：跨所有电子书、PDF 与网页文章统一检索筛选高亮与想法，支持一键跳回原文章节/页码，并**按章节一键生成或增量更新为 `Reading Notes/<标题>.md` 读书笔记**（自动保留手写总结）。
- **日记月历与写作/阅读统计热力图**：提供交互式月历视图（一键打开或新建任意日期日记）、近半年 GitHub 风格活跃热力图、连续记录天数（Streak）、累计字数与累计阅读时长统计。
- **移动端与墨水屏（DocRun Ink）深度适配**：
  - 提供独立共存的 Android 标准版与 **DocRun Ink 墨水屏版** APK：水墨皮肤零动画无残影（其余皮肤保留流畅侧边栏与抽屉动画）、纯白高对比、音量键翻页、内容感知自适应分页、系统「打开方式」与「分享到 DocRun」、Android 预测性返回手势栈及移动端全屏单栏弹窗布局。
- **不限制语言的本地沙箱引擎**：
  - **Linux**：优先使用 **Bubblewrap (`bwrap`)** 无特权命名空间（只读宿主机、隔离 `$HOME`、默认断网、物理 RSS 内存限额、临时 `/workspace` 可写、超时自动强杀），无 `bwrap` 或受 AppArmor 限制时自动降级为纯 Rust **Landlock + `rlimit`**；
  - **macOS**：`sandbox-exec`（Apple Seatbelt 策略）+ `setrlimit` + 进程组清理；
  - **Windows**：Win32 **Job Objects**（强制进程树销毁 + 进程数与内存上限 + 隔离环境）；
  - **实时交互输入、富媒体图表输出与可视化扩展**：支持代码块运行时实时交互标准输入（**Live Stdin + EOF**）、`__DOCRUN_RICH__` 图表/SVG/折叠 JSON 树富媒体渲染与 Python `matplotlib` `plt.show()` 自动内联 PNG 输出；内置 **12 种语言模板**（Python / JavaScript / TypeScript / SQL(内置SQLite) / C / C++ / Rust / Go / Java / Ruby / Zig / Bash），并在设置页内置 **自定义 Runner（`<Vault>/.docrun/runners/*.toml`）可视化管理器**（详见 [docs/RUNNERS.md](docs/RUNNERS.md)）；
  - **移动端 / 浏览器**：内置离线 **Web Worker** 本地运行 JavaScript，并可一键配对同 Wi-Fi 下的 **局域网桌面伴侣**（带按 IP 认证速率保护）远程读写笔记/图片/书架/文章库并调用桌面沙箱执行多语言代码。
- **知识管理、自动更新与专业效率工具箱**：
  - SQLite FTS5 + 中文子串全文检索（`Ctrl+K` / `Ctrl+P`）、`#tag` 标签聚合、双向链接知识图谱、跨文档正则批量替换；
  - EmEditor 风格工具套件：文本清洗与批量替换、CSV/TSV 表格编辑器、超大文件流式查看与拆分合并、文档差异对比与合并、二进制/十六进制 Base64 检视器、JavaScript 自动化宏脚本；
  - 编译/运行报错行号自动解析、CodeMirror 红色出错行高亮与中文排错建议；支持导出独立离线 HTML、附带最新运行输出的 Markdown 与打印/PDF；内置 **SHA-256 校验与可选镜像加速** 的跨端自动更新器（Linux 支持 `.deb` 与 AppImage 原地更新）。

---

## 架构概览

```text
├── crates/
│   ├── docrun-sandbox/   # 跨平台本地沙箱 Trait（Linux bwrap 主力 + landlock 兜底）
│   ├── docrun-runner/    # 声明式 TOML 多语言调度、工具链探测与 Vault 自定义覆写
│   ├── docrun-vault/     # 本地 .md 读写、SQLite FTS5 索引、冲突扫描、孤儿清理与写作热力图统计
│   └── docrun-reader/    # 网页抓取、RSS、原生电子书/PDF、全局批注汇总与词典查词翻译
├── extensions/
│   └── web-clipper/      # Chrome / Edge MV3 浏览器剪藏扩展（对接本地 Companion /api/clip）
├── runners/              # 内置语言 TOML 模板（打包时随安装包自动分发）
├── src-tauri/            # Tauri v2 跨端壳子、三向加密云同步、本地加密凭据库与 BYOK AI 流式代理
├── frontend/             # React 19 + TypeScript + Tailwind CSS v4 + TipTap + CodeMirror 6 + PDF.js（按需懒加载）
└── docs/RUNNERS.md       # 自定义多语言 Runner TOML 编写指南
```

---

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl+Shift+A` | 一键切换笔记空间 / AI 工作台模式（也可点击左上角 DocRun 图标） |
| `Ctrl+K` / `Ctrl+P` | 打开全局命令面板与全文搜索（`>` 过滤命令、`#` 过滤标签） |
| `Ctrl+Enter` | 在当前代码块内运行代码 |
| `Ctrl+/` | 切换所见即所得渲染 / 纯 Markdown 源码模式 |
| `Ctrl+S` | 立即保存当前笔记 |
| `Ctrl+N` | 新建 Markdown 笔记 |
| `Ctrl+O` | 打开其他本地文件夹作为 Vault |
| `Ctrl+B` / `Ctrl+\` | 显示/隐藏左侧边栏 / 右侧阅读器 |
| `Ctrl+滚轮` / `Ctrl+=` / `-` / `0` | 放大 / 缩小 / 还原全局界面缩放（75%–200%） |
| `/` | 正文唤起快捷插入块菜单（标题/代码块/KaTeX/Mermaid/表格） |
| `[[` | 正文唤起双向链接自动补全 |

---

## Linux 开发与打包依赖

### Ubuntu / Debian

```bash
sudo apt update && sudo apt install -y \
  build-essential git curl wget file pkg-config \
  libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev \
  librsvg2-dev libxdo-dev bubblewrap
```

### Arch Linux

```bash
sudo pacman -S --needed base-devel webkit2gtk-4.1 openssl appmenu-gtk-module \
  libappindicator-gtk3 librsvg xdotool bubblewrap
```

### Fedora

```bash
sudo dnf install -y webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel bubblewrap
```

---

## 启动开发与测试

```bash
pnpm install
pnpm tauri:dev
```

运行全量前后端测试：

```bash
pnpm --dir frontend test
pnpm typecheck
cargo test --workspace
```

---

## Linux 打包发布（`.deb` / `.AppImage`）

```bash
# 同时构建 .deb 与 .AppImage（产物位于 target/release/bundle/）
pnpm tauri:build

# 仅构建 .deb（Ubuntu / Debian）
pnpm tauri build --bundles deb

# 仅构建 .AppImage（跨发行版便携包）
pnpm tauri build --bundles appimage
```

安装本地构建出的 `.deb` 包：

```bash
sudo apt install ./target/release/bundle/deb/DocRun_*.deb
```

---

## Linux 桌面兼容性说明

1. **Wayland + NVIDIA 显卡**：DocRun 在检测到 Wayland + NVIDIA 驱动环境时会自动设置 `WEBKIT_DISABLE_DMABUF_RENDERER=1` 避免 WebKitGTK 4.1 出现白屏/黑屏；如需手动关闭自动兜底，可设置环境变量 `DOCRUN_KEEP_DMABUF=1`。
2. **中文输入法（fcitx5 / ibus）**：所有弹出菜单（`/` 块菜单、`[[` 双链补全、`Ctrl+K` 搜索面板）均已处理 `isComposing` 组合态，拼音选词按 `Enter` 不会误触菜单确认。若在 XWayland 下遇到候选框位置异常，建议使用 Wayland 原生输入法协议或配置 `GTK_IM_MODULE=fcitx`。
3. **Ubuntu 24.04+ AppArmor 沙箱**：系统自带 `bubblewrap` AppArmor 策略时自动启用完整 `bwrap` 命名空间隔离（含断网隔离）；在无 `bwrap` 或受限容器环境下会自动平滑降级至内核 **Landlock + `rlimit`** 文件隔离并提示状态。
