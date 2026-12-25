/**
 * DocRun Official Website Assets (`https://docrun.ink`)
 * Served directly from Cloudflare Workers edge alongside `/oauth/baidu/*`.
 */

export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="16" fill="#0f172a"/>
  <path d="M18 16h16c10.5 0 18 6.8 18 16s-7.5 16-18 16H18V16zm8 7v18h8c5.8 0 10-3.6 10-9s-4.2-9-10-9h-8z" fill="#38bdf8"/>
  <circle cx="46" cy="18" r="5" fill="#34d399"/>
</svg>`;

export const ROBOTS_TXT = `User-agent: *
Allow: /
Disallow: /oauth/
`;

export const HOME_HTML = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>DocRun — 本地优先的编程笔记、AI 工作台、沉浸阅读与多语言沙箱</title>
  <meta name="description" content="DocRun (docrun.ink)：100% 本地标准 Markdown 双模笔记 × Codex 风格本地 AI 工作台（多分支拆分 / 独立多标签悬浮窗 / Git Diff）× 网页/RSS/EPUB/AZW3/PDF 原生阅读空间 × 不限语言的本地隔离沙箱 × 墨水屏（DocRun Ink）与全平台加密同步。" />
  <meta property="og:title" content="DocRun — 写笔记、读好书、跑代码、控 AI" />
  <meta property="og:description" content="本地优先的跨端编程学习、技术写作、沉浸阅读与本地 AI 编码工作台，支持 Linux / Windows / macOS / Android / 墨水屏。" />
  <meta property="og:url" content="https://docrun.ink/" />
  <meta property="og:type" content="website" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <style>
    :root {
      --bg: #f8fafc;
      --bg-elev: #ffffff;
      --bg-soft: #f1f5f9;
      --border: #e2e8f0;
      --border-strong: #cbd5e1;
      --text: #0f172a;
      --text-muted: #475569;
      --text-subtle: #64748b;
      --accent: #0284c7;
      --accent-hover: #0369a1;
      --accent-soft: rgba(2, 132, 199, 0.10);
      --green: #059669;
      --green-soft: rgba(5, 150, 105, 0.12);
      --amber: #d97706;
      --code-bg: #0f172a;
      --code-fg: #e2e8f0;
      --shadow: 0 20px 50px -20px rgba(15, 23, 42, 0.14), 0 4px 14px -4px rgba(15, 23, 42, 0.06);
      --radius: 16px;
      --trans: 180ms ease;
    }

    html[data-theme="dark"] {
      --bg: #090e1a;
      --bg-elev: #111827;
      --bg-soft: #1e293b;
      --border: #1f2937;
      --border-strong: #334155;
      --text: #f8fafc;
      --text-muted: #94a3b8;
      --text-subtle: #64748b;
      --accent: #38bdf8;
      --accent-hover: #0ea5e9;
      --accent-soft: rgba(56, 189, 248, 0.14);
      --green: #34d399;
      --green-soft: rgba(52, 211, 153, 0.14);
      --amber: #fbbf24;
      --code-bg: #050811;
      --code-fg: #e2e8f0;
      --shadow: 0 24px 60px -18px rgba(0, 0, 0, 0.65);
    }

    html[data-theme="eink"] {
      --bg: #ffffff;
      --bg-elev: #ffffff;
      --bg-soft: #ffffff;
      --border: #000000;
      --border-strong: #000000;
      --text: #000000;
      --text-muted: #111111;
      --text-subtle: #222222;
      --accent: #000000;
      --accent-hover: #000000;
      --accent-soft: #f2f2f2;
      --green: #000000;
      --green-soft: #f2f2f2;
      --amber: #000000;
      --code-bg: #ffffff;
      --code-fg: #000000;
      --shadow: none;
      --trans: 0ms linear;
    }

    html[data-theme="eink"] *, html[data-theme="eink"] *::before, html[data-theme="eink"] *::after {
      transition: none !important;
      animation: none !important;
      box-shadow: none !important;
    }

    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: "Inter", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif;
      line-height: 1.65;
      -webkit-font-smoothing: antialiased;
    }

    a { color: inherit; text-decoration: none; }
    code, pre { font-family: "JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace; }

    .container { max-width: 1120px; margin: 0 auto; padding: 0 20px; }

    /* Top Nav */
    header {
      position: sticky; top: 0; z-index: 40;
      background: color-mix(in srgb, var(--bg) 86%, transparent);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
    }
    html[data-theme="eink"] header { backdrop-filter: none; background: #fff; }
    .nav {
      display: flex; align-items: center; justify-content: space-between;
      height: 62px; gap: 14px;
    }
    .brand {
      display: inline-flex; align-items: center; gap: 10px;
      font-weight: 800; font-size: 17px; letter-spacing: -0.02em;
    }
    .brand-mark {
      width: 30px; height: 30px; border-radius: 8px; display: inline-flex;
      align-items: center; justify-content: center;
      background: var(--text); color: var(--bg); font-weight: 800; font-size: 14px;
    }
    .nav-links { display: flex; align-items: center; gap: 22px; font-size: 14px; color: var(--text-muted); }
    .nav-links a:hover { color: var(--text); }
    .nav-actions { display: flex; align-items: center; gap: 8px; }

    .pill-switch {
      display: inline-flex; align-items: center; padding: 2px;
      border: 1px solid var(--border); border-radius: 999px; background: var(--bg-elev);
    }
    .pill-switch button {
      border: 0; background: transparent; color: var(--text-muted);
      font-size: 12px; padding: 4px 10px; border-radius: 999px; cursor: pointer;
      transition: background var(--trans), color var(--trans);
    }
    .pill-switch button.active {
      background: var(--accent); color: #ffffff; font-weight: 600;
    }
    html[data-theme="dark"] .pill-switch button.active { color: #051320; }
    html[data-theme="eink"] .pill-switch button.active { background: #000; color: #fff; }

    .btn-ghost {
      display: inline-flex; align-items: center; gap: 6px;
      border: 1px solid var(--border); background: var(--bg-elev); color: var(--text);
      padding: 6px 12px; border-radius: 10px; font-size: 12px; font-weight: 500; cursor: pointer;
      transition: border-color var(--trans), background var(--trans);
    }
    .btn-ghost:hover { border-color: var(--border-strong); background: var(--bg-soft); }

    /* Hero */
    .hero { padding: 64px 0 44px; text-align: center; }
    .badge-row {
      display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px;
      margin-bottom: 20px;
    }
    .badge {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 5px 12px; border-radius: 999px; font-size: 12px; font-weight: 600;
      border: 1px solid var(--border); background: var(--bg-elev); color: var(--text-muted);
    }
    .badge-accent {
      border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
      background: var(--accent-soft); color: var(--accent);
    }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--green); display: inline-block; }

    h1 {
      margin: 0 auto 18px; max-width: 820px;
      font-size: clamp(32px, 5vw, 54px); font-weight: 850; line-height: 1.14;
      letter-spacing: -0.03em;
    }
    .hero-sub {
      margin: 0 auto 30px; max-width: 680px;
      font-size: clamp(15px, 1.8vw, 18px); color: var(--text-muted);
    }
    .cta-row {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 12px;
      margin-bottom: 14px;
    }
    .btn-primary {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 13px 24px; border-radius: 12px; border: 1px solid transparent;
      background: var(--accent); color: #ffffff; font-weight: 700; font-size: 15px;
      cursor: pointer; transition: transform var(--trans), background var(--trans);
    }
    html[data-theme="dark"] .btn-primary { color: #041320; }
    html[data-theme="eink"] .btn-primary { background: #000; color: #fff; border-color: #000; }
    .btn-primary:hover { background: var(--accent-hover); transform: translateY(-1px); }

    .btn-secondary {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 13px 20px; border-radius: 12px; border: 1px solid var(--border-strong);
      background: var(--bg-elev); color: var(--text); font-weight: 600; font-size: 15px;
      transition: background var(--trans), border-color var(--trans);
    }
    .btn-secondary:hover { background: var(--bg-soft); }

    .platform-note { font-size: 12px; color: var(--text-subtle); margin-bottom: 42px; }

    /* Interactive Split Workspace Preview */
    .preview-shell {
      text-align: left; border-radius: 18px; border: 1px solid var(--border-strong);
      background: var(--bg-elev); box-shadow: var(--shadow); overflow: hidden;
    }
    .preview-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 10px 14px; border-bottom: 1px solid var(--border); background: var(--bg-soft);
      font-size: 12px; color: var(--text-muted);
    }
    .traffic { display: inline-flex; gap: 6px; }
    .traffic span { width: 10px; height: 10px; border-radius: 50%; background: var(--border-strong); display: inline-block; }
    .preview-grid { display: grid; grid-template-columns: 1.15fr 0.85fr; }
    .pane { padding: 20px 22px; min-width: 0; }
    .pane + .pane { border-left: 1px solid var(--border); background: color-mix(in srgb, var(--bg-soft) 45%, var(--bg-elev)); }
    .pane-tag {
      display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 700;
      text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent); margin-bottom: 10px;
    }
    .pane h3 { margin: 0 0 8px; font-size: 18px; }
    .pane p { margin: 0 0 12px; font-size: 13px; color: var(--text-muted); }

    .code-card {
      border-radius: 12px; border: 1px solid var(--border-strong); overflow: hidden;
      background: var(--code-bg); color: var(--code-fg); font-size: 12.5px;
    }
    .code-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: 8px 12px; border-bottom: 1px solid rgba(148,163,184,0.2);
      font-size: 11px; color: #94a3b8;
    }
    html[data-theme="eink"] .code-head { color: #000; border-bottom-color: #000; }
    .run-btn {
      border: 0; border-radius: 7px; padding: 4px 10px; font-size: 11px; font-weight: 700;
      background: #0ea5e9; color: #fff; cursor: pointer;
    }
    html[data-theme="eink"] .run-btn { background: #000; color: #fff; }
    .code-card pre { margin: 0; padding: 12px 14px; overflow-x: auto; line-height: 1.55; }
    .code-out {
      padding: 10px 14px; border-top: 1px dashed rgba(148,163,184,0.28);
      font-size: 12px; color: #34d399; background: rgba(16, 185, 129, 0.08);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    html[data-theme="eink"] .code-out { color: #000; background: #f2f2f2; border-top-color: #000; }

    .hl {
      background: rgba(250, 204, 21, 0.28); padding: 1px 4px; border-radius: 4px;
      border-bottom: 2px solid #eab308; color: var(--text);
    }
    html[data-theme="eink"] .hl { background: #e5e5e5; border-bottom: 2px solid #000; }
    .clip-note {
      margin-top: 12px; padding: 10px 12px; border-radius: 10px;
      border: 1px solid var(--border); background: var(--bg-elev); font-size: 12px;
    }
    .clip-note strong { display: block; margin-bottom: 4px; font-size: 12px; }

    /* Sections */
    section.block { padding: 56px 0; }
    .section-head { text-align: center; margin-bottom: 34px; }
    .section-head h2 { margin: 0 0 10px; font-size: clamp(24px, 3vw, 34px); letter-spacing: -0.02em; }
    .section-head p { margin: 0 auto; max-width: 620px; font-size: 15px; color: var(--text-muted); }

    .grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
    .card {
      border-radius: var(--radius); border: 1px solid var(--border);
      background: var(--bg-elev); padding: 22px;
      transition: border-color var(--trans), transform var(--trans);
    }
    .card:hover { border-color: var(--border-strong); transform: translateY(-2px); }
    .card-icon {
      width: 38px; height: 38px; border-radius: 10px; margin-bottom: 14px;
      display: inline-flex; align-items: center; justify-content: center;
      background: var(--accent-soft); color: var(--accent); font-size: 18px; font-weight: 700;
    }
    .card h3 { margin: 0 0 8px; font-size: 16px; }
    .card p { margin: 0; font-size: 13.5px; color: var(--text-muted); }

    /* Download Section */
    .dl-toolbar {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
      margin-bottom: 18px; padding: 12px 16px; border-radius: 12px;
      border: 1px solid var(--border); background: var(--bg-elev); font-size: 13px;
    }
    .dl-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 14px; }
    .dl-card {
      display: flex; flex-direction: column; gap: 10px;
      border-radius: 14px; border: 1px solid var(--border); background: var(--bg-elev); padding: 18px;
    }
    .dl-card.recommended { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .dl-card h4 { margin: 0; font-size: 15px; display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .dl-tag {
      font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
      background: var(--green-soft); color: var(--green);
    }
    .dl-desc { font-size: 12px; color: var(--text-muted); margin: 0; flex: 1; }
    .dl-btns { display: flex; flex-direction: column; gap: 7px; }
    .dl-btn {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 8px 11px; border-radius: 9px; font-size: 12.5px; font-weight: 600;
      border: 1px solid var(--border-strong); background: var(--bg-soft); color: var(--text);
      transition: border-color var(--trans), background var(--trans);
    }
    .dl-btn:hover { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
    .dl-btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    html[data-theme="dark"] .dl-btn.primary { color: #041320; }
    html[data-theme="eink"] .dl-btn.primary { background: #000; color: #fff; border-color: #000; }

    /* Trust / Privacy Banner */
    .trust-box {
      border-radius: 18px; border: 1px solid var(--border); background: var(--bg-elev);
      padding: 28px; display: grid; grid-template-columns: 1.3fr 1fr; gap: 24px; align-items: center;
    }
    .trust-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; font-size: 13.5px; color: var(--text-muted); }
    .trust-list li { display: flex; gap: 8px; align-items: flex-start; }
    .trust-list span.chk { color: var(--green); font-weight: 800; }

    footer {
      border-top: 1px solid var(--border); padding: 28px 0 44px; margin-top: 24px;
      font-size: 13px; color: var(--text-subtle);
    }
    .foot-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px; }
    .foot-links { display: flex; flex-wrap: wrap; gap: 18px; }
    .foot-links a:hover { color: var(--text); text-decoration: underline; }

    @media (max-width: 980px) {
      .dl-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .grid-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .preview-grid, .trust-box { grid-template-columns: 1fr; }
      .pane + .pane { border-left: 0; border-top: 1px solid var(--border); }
    }
    @media (max-width: 640px) {
      .nav-links { display: none; }
      .grid-3, .dl-grid { grid-template-columns: 1fr; }
      .hero { padding-top: 40px; }
    }
  </style>
</head>
<body>
  <header>
    <div class="container nav">
      <a href="/" class="brand">
        <span class="brand-mark">D</span>
        <span>DocRun</span>
      </a>
      <nav class="nav-links">
        <a href="#features" data-i18n="navFeatures">核心特性</a>
        <a href="#download" data-i18n="navDownload">全平台下载</a>
        <a href="/privacy" data-i18n="navPrivacy">隐私政策</a>
        <a href="https://github.com/minedeed/docrun" target="_blank" rel="noopener">GitHub</a>
      </nav>
      <div class="nav-actions">
        <div class="pill-switch" role="group" aria-label="Theme">
          <button type="button" data-set-theme="light" class="active">浅色</button>
          <button type="button" data-set-theme="dark">深色</button>
          <button type="button" data-set-theme="eink">水墨</button>
        </div>
        <button type="button" id="langToggle" class="btn-ghost">EN</button>
      </div>
    </div>
  </header>

  <main>
    <section class="hero">
      <div class="container">
        <div class="badge-row">
          <span class="badge badge-accent"><span class="dot"></span><span id="versionBadge">最新发布加载中...</span></span>
          <span class="badge" data-i18n="heroBadge2">100% 本地标准 .md · 零数据锁死</span>
          <span class="badge" data-i18n="heroBadgeAI">内置 Codex 风格本地 AI 工作台</span>
          <span class="badge" data-i18n="heroBadge3">支持墨水屏 DocRun Ink</span>
        </div>
        <h1 data-i18n="heroTitle">写笔记、读好书、跑代码、控 AI</h1>
        <p class="hero-sub" data-i18n="heroSub">
          本地优先的跨端编程学习、技术写作、沉浸阅读与 AI 编码工作台：标准 Markdown 双模编辑器 × Codex 风格本地 AI 工作台（多分支拆分 / 独立多标签悬浮窗 / Git Worktree &amp; Diff）× 网页/RSS/原生电子书阅读空间 × 不限语言的本地隔离沙箱 × 端到端加密云同步。
        </p>
        <div class="cta-row">
          <a id="primaryDownloadBtn" href="#download" class="btn-primary">
            <span id="primaryDownloadText">立即下载 DocRun</span>
          </a>
          <a href="#download" class="btn-secondary" data-i18n="allPlatforms">全部平台与墨水屏版</a>
          <a href="https://github.com/minedeed/docrun" target="_blank" rel="noopener" class="btn-secondary">GitHub</a>
        </div>
        <div class="platform-note" id="platformNote" data-i18n="platformNote">
          支持 Linux (.deb / .AppImage) · Windows · macOS (Apple Silicon / Intel) · Android 标准版 &amp; DocRun Ink 墨水屏版
        </div>

        <!-- Interactive Split Workspace Mockup -->
        <div class="preview-shell">
          <div class="preview-bar">
            <div class="traffic"><span></span><span></span><span></span></div>
            <div style="font-family: ui-monospace, monospace;">DocRun · 笔记空间 ⇄ AI 工作台（Antigravity CLI / ACP）</div>
            <div>独立多标签悬浮窗 · bwrap 沙箱 · 9套皮肤</div>
          </div>
          <div class="preview-grid">
            <div class="pane">
              <div class="pane-tag">Markdown 双模笔记 + 本地多语言沙箱</div>
              <h3>Rust 所有权与零拷贝练习</h3>
              <p>任意代码块按 <code>Ctrl+Enter</code> 即刻在本地隔离沙箱运行，支持实时 Stdin、富媒体图表、报错 AI Diff 一键修复与 Markdown 图片 Base64 导出。</p>
              <div class="code-card">
                <div class="code-head">
                  <span>rust · sandbox (no-network, 15s)</span>
                  <button type="button" class="run-btn" id="demoRunBtn">▶ 运行代码</button>
                </div>
<pre>fn main() {
    let items = ["Markdown", "AI Workbench", "Reader", "Sandbox"];
    for (i, name) in items.iter().enumerate() {
        println!("[{}] DocRun :: {}", i + 1, name);
    }
}</pre>
                <div class="code-out" id="demoOutput">✓ 点击右上角「运行代码」预览本地隔离沙箱输出</div>
              </div>
            </div>
            <div class="pane">
              <div class="pane-tag">Codex 风格 AI 工作台 × 三合一沉浸阅读</div>
              <h3>多分支并行 Agent · 独立悬浮窗 · 网页与电子书直读</h3>
              <p>点击左上角图标一键切入 <strong>AI 工作台</strong>：基于当前上下文分叉多条独立分支、弹出脱离本体的经典 QQ 多标签悬浮窗、内置 <strong>Git Worktree &amp; Diff</strong> 审阅；或切回专注单窗阅读 <strong>EPUB / AZW3 / PDF / RSS</strong>：</p>
              <p>「<span class="hl">好工具应该把数据留在用户自己手里，把阅读、写代码、AI 协作与知识沉淀压缩成一条无缝闭环。</span>」</p>
              <div class="clip-note">
                <strong>✦ AI 工作台已接入 @笔记 引用与项目持久记忆 · 本地 MCP Server 就绪</strong>
                <span style="color:var(--text-muted)">支持百度网盘、WebDAV、S3/R2 与 Git 三向双向加密同步（可选 E2EE 端到端加密）。</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section id="features" class="block">
      <div class="container">
        <div class="section-head">
          <h2 data-i18n="featTitle">为技术学习与深度阅读打造的一体化工作台</h2>
          <p data-i18n="featSub">拒绝云端黑盒与格式绑架，所有核心能力原生运行在 Rust + Tauri v2 之上。</p>
        </div>
        <div class="grid-3">
          <div class="card">
            <div class="card-icon">✦</div>
            <h3 data-i18n="fAI_Title">Codex 风格本地 AI 工作台</h3>
            <p data-i18n="fAI_Desc">接入 Antigravity CLI 与可扩展 ACP 协议，支持无限嵌套项目树、基于当前上下文分叉拆分分支路线、独立桌面悬浮窗与经典 QQ 左侧多标签合并、系统托盘驻留、Git Worktree 隔离合并、全自动审批、@笔记 引用与项目持久记忆。</p>
          </div>
          <div class="card">
            <div class="card-icon">M↓</div>
            <h3 data-i18n="f1Title">100% 本地标准 Markdown</h3>
            <p data-i18n="f1Desc">磁盘永远保存干净的 GFM .md 文件，导出支持本地图片自动转为 Base64 单文件内嵌。所见即所得与 CodeMirror 6 无损切换，支持 / 块菜单、[[ 双链重写、KaTeX、Mermaid、FSRS 间隔重复闪卡与 SQLite FTS5 中文全文检索。</p>
          </div>
          <div class="card">
            <div class="card-icon">&gt;_</div>
            <h3 data-i18n="f2Title">不限语言的本地隔离沙箱</h3>
            <p data-i18n="f2Desc">Linux 优先 Bubblewrap + Landlock 兜底，macOS 使用 Seatbelt，Windows 使用 Win32 Job Objects。内置 12 种语言模板并支持 TOML 自定义扩展、实时 Stdin、matplotlib 富媒体图表输出与 AI 报错 Diff 一键修复。</p>
          </div>
          <div class="card">
            <div class="card-icon">📖</div>
            <h3 data-i18n="f3Title">网页 · 电子书 · RSS 三合一阅读</h3>
            <p data-i18n="f3Desc">极简专注单窗阅读：网页正文净化单行顶栏与多色批注、原生书架直读 EPUB/AZW3/MOBI/TXT/CBZ/PDF.js、RSS 自动刷新与批注汇总同步读书笔记，教程代码原地试跑并附带浏览器剪藏插件。</p>
          </div>
          <div class="card">
            <div class="card-icon">◐</div>
            <h3 data-i18n="f4Title">墨水屏专版（DocRun Ink）</h3>
            <p data-i18n="f4Desc">专为电纸书和平板打磨独立共存的 DocRun Ink APK：纯黑白高对比、全链路零动画无残影、音量键翻页与闪卡复习、内容感知自适应分页，同时支持系统「打开方式」与「分享到 DocRun」。</p>
          </div>
          <div class="card">
            <div class="card-icon">☁</div>
            <h3 data-i18n="f5Title">三向加密云同步与本地 MCP Server</h3>
            <p data-i18n="f5Desc">支持百度网盘、WebDAV、S3/R2/OSS 与 Git 三向同步及可选 E2EE 端到端加密、AES-256-GCM 本地凭据库；内置标准 JSON-RPC 2.0 MCP Server 与局域网跨端伴侣，以及 EmEditor 风格文本效率工具箱。</p>
          </div>
        </div>
      </div>
    </section>

    <section id="download" class="block">
      <div class="container">
        <div class="section-head">
          <h2 data-i18n="dlTitle">下载 DocRun</h2>
          <p data-i18n="dlSub">自动同步最新 GitHub Release 构建产物，提供官方直连与国内加速镜像切换。</p>
        </div>

        <div class="dl-toolbar">
          <div>
            <strong id="dlReleaseTag">最新版本：加载中...</strong>
            <span id="dlReleaseDate" style="margin-left:8px;color:var(--text-subtle);font-size:12px;"></span>
          </div>
          <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;user-select:none;">
            <input type="checkbox" id="mirrorToggle" />
            <span data-i18n="mirrorLabel">国内网络下载加速（ghfast.top 镜像）</span>
          </label>
        </div>

        <div class="dl-grid" id="dlGrid">
          <div class="dl-card" data-os="linux">
            <h4>Linux <span class="dl-tag" style="display:none">推荐</span></h4>
            <p class="dl-desc">支持 Ubuntu / Debian / Arch / Fedora，含 Bubblewrap 沙箱隔离。</p>
            <div class="dl-btns">
              <a class="dl-btn primary" data-asset="deb" href="https://github.com/minedeed/docrun/releases/latest"><span>Debian / Ubuntu</span><span>.deb</span></a>
              <a class="dl-btn" data-asset="appimage" href="https://github.com/minedeed/docrun/releases/latest"><span>通用便携包</span><span>.AppImage</span></a>
            </div>
          </div>
          <div class="dl-card" data-os="windows">
            <h4>Windows <span class="dl-tag" style="display:none">推荐</span></h4>
            <p class="dl-desc">支持 Windows 10 / 11 (x64)，内置 Win32 Job Objects 沙箱。</p>
            <div class="dl-btns">
              <a class="dl-btn primary" data-asset="exe" href="https://github.com/minedeed/docrun/releases/latest"><span>安装包 (NSIS)</span><span>.exe</span></a>
              <a class="dl-btn" data-asset="msi" href="https://github.com/minedeed/docrun/releases/latest"><span>企业安装包</span><span>.msi</span></a>
            </div>
          </div>
          <div class="dl-card" data-os="macos">
            <h4>macOS <span class="dl-tag" style="display:none">推荐</span></h4>
            <p class="dl-desc">支持 Apple Silicon (M 系列) 与 Intel 芯片，内置 Seatbelt 沙箱。</p>
            <div class="dl-btns">
              <a class="dl-btn primary" data-asset="dmg_arm" href="https://github.com/minedeed/docrun/releases/latest"><span>Apple Silicon</span><span>aarch64.dmg</span></a>
              <a class="dl-btn" data-asset="dmg_x64" href="https://github.com/minedeed/docrun/releases/latest"><span>Intel Mac</span><span>x64.dmg</span></a>
            </div>
          </div>
          <div class="dl-card" data-os="android">
            <h4>Android 标准版 <span class="dl-tag" style="display:none">推荐</span></h4>
            <p class="dl-desc">手机和平板全彩流畅版，支持系统分享剪藏、电子书直读与云同步。</p>
            <div class="dl-btns">
              <a class="dl-btn primary" data-asset="apk_std" href="https://github.com/minedeed/docrun/releases/latest"><span>ARM64 安装包</span><span>.apk</span></a>
            </div>
          </div>
          <div class="dl-card" data-os="eink">
            <h4>DocRun Ink <span class="dl-tag">墨水屏专版</span></h4>
            <p class="dl-desc">纯黑白零残影、音量键翻页、可与标准版并存安装于文石/掌阅/海信等电纸书。</p>
            <div class="dl-btns">
              <a class="dl-btn primary" data-asset="apk_ink" href="https://github.com/minedeed/docrun/releases/latest"><span>E-Ink 专版</span><span>Ink.apk</span></a>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="block">
      <div class="container">
        <div class="trust-box">
          <div>
            <h2 style="margin:0 0 10px;font-size:24px;" data-i18n="trustTitle">本地优先，隐私透明</h2>
            <p style="margin:0 0 16px;font-size:14px;color:var(--text-muted);" data-i18n="trustSub">
              DocRun 不设云端账号体系、不收集遥测数据。你选择的百度网盘 / WebDAV / Git 同步全部由本机客户端直连对应服务商完成。
            </p>
            <a href="/privacy" class="btn-secondary" style="padding:9px 16px;font-size:13px;" data-i18n="readPrivacy">阅读完整隐私政策 →</a>
          </div>
          <ul class="trust-list">
            <li><span class="chk">✓</span><span>所有笔记以明文标准 <code>.md</code> 保存于你的本地文件夹</span></li>
            <li><span class="chk">✓</span><span>本地代码沙箱默认完全断网并隔离宿主机目录</span></li>
            <li><span class="chk">✓</span><span><code>docrun.ink</code> 仅提供无状态 OAuth 回调转发，零存储任何笔记或令牌</span></li>
            <li><span class="chk">✓</span><span>开源代码与自动构建 Release 附带 SHA-256 校验，可随时审计</span></li>
          </ul>
        </div>
      </div>
    </section>
  </main>

  <footer>
    <div class="container foot-row">
      <div>© 2026 DocRun (docrun.ink) · Local-First Knowledge &amp; Code Workspace</div>
      <div class="foot-links">
        <a href="https://github.com/minedeed/docrun" target="_blank" rel="noopener">GitHub</a>
        <a href="https://github.com/minedeed/docrun/releases" target="_blank" rel="noopener">Releases</a>
        <a href="https://github.com/minedeed/docrun/blob/main/docs/RUNNERS.md" target="_blank" rel="noopener">自定义语言文档</a>
        <a href="/privacy">隐私政策 / Privacy</a>
      </div>
    </div>
  </footer>

  <script>
    (function () {
      // 1. Theme Switcher (Light / Dark / E-Ink)
      var themeBtns = document.querySelectorAll("[data-set-theme]");
      function applyTheme(t) {
        document.documentElement.setAttribute("data-theme", t);
        try { localStorage.setItem("docrun_site_theme", t); } catch (e) {}
        themeBtns.forEach(function (b) {
          b.classList.toggle("active", b.getAttribute("data-set-theme") === t);
        });
      }
      try {
        var saved = localStorage.getItem("docrun_site_theme");
        if (saved === "light" || saved === "dark" || saved === "eink") applyTheme(saved);
        else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) applyTheme("dark");
      } catch (e) {}
      themeBtns.forEach(function (b) {
        b.addEventListener("click", function () { applyTheme(b.getAttribute("data-set-theme")); });
      });

      // 2. Bilingual toggle (zh-CN / en)
      var I18N = {
        en: {
          navFeatures: "Features",
          navDownload: "Downloads",
          navPrivacy: "Privacy",
          heroBadge2: "100% Local Standard .md · Zero Lock-in",
          heroBadgeAI: "Built-In Codex-Style AI Workbench",
          heroBadge3: "Dedicated E-Ink Edition (DocRun Ink)",
          heroTitle: "Write Notes, Read Deeply, Run Code & Drive AI",
          heroSub: "A local-first cross-platform workspace uniting dual-mode Markdown, Codex-style local AI Workbench (context-forking branches, detached multi-tab floating windows, Git Worktree & Diff), Web/RSS/EPUB/PDF Reader, multi-language sandbox, and E2EE cloud sync.",
          allPlatforms: "All Platforms & E-Ink",
          platformNote: "Available for Linux (.deb / .AppImage) · Windows · macOS (Apple Silicon / Intel) · Android & DocRun Ink E-Ink",
          featTitle: "One Focused Workspace for Technical Learning & AI Coding",
          featSub: "No proprietary cloud silos. Native speed powered by Rust & Tauri v2.",
          fAI_Title: "Codex-Style Local AI Workbench",
          fAI_Desc: "Powered by Antigravity CLI & extensible ACP: nested project trees, context-forking split branches, detached OS floating windows with classic QQ multi-tab merge, system tray, Git Worktree & Diff review, full-auto mode, @note mentions, and project memory.",
          f1Title: "100% Local Standard Markdown",
          f1Desc: "Clean CommonMark + GFM .md files on disk with Base64 image inlining on export. Lossless WYSIWYG / CodeMirror 6 toggle, slash commands, wikilinks, KaTeX, Mermaid, FSRS flashcards, and SQLite FTS5 search.",
          f2Title: "Language-Agnostic Local Sandbox",
          f2Desc: "Bubblewrap + Landlock on Linux, Seatbelt on macOS, Job Objects on Windows. 12 built-in languages + custom TOML runners, live stdin, rich matplotlib charts, and 1-click AI diff fixes.",
          f3Title: "Web, E-Book & RSS Reader",
          f3Desc: "Focused single-pane reading: compact web reader bar with multi-color highlights, native EPUB/AZW3/MOBI/TXT/CBZ/PDF.js shelf, scheduled RSS refresh, runnable tutorial snippets, and browser web clipper.",
          f4Title: "DocRun Ink for E-Ink Readers",
          f4Desc: "Co-installable monochrome APK engineered for E-Ink tablets: zero animations, zero ghosting, volume-key paging & flashcard review, adaptive pagination, and Android share/open-with intents.",
          f5Title: "E2EE Cloud Sync & Built-In MCP Server",
          f5Desc: "3-way sync via Baidu Netdisk, WebDAV, S3/R2/OSS, or Git with optional E2EE encryption and AES-256-GCM secret store; built-in JSON-RPC 2.0 MCP Server, LAN Companion, and EmEditor-style text workbench.",
          dlTitle: "Download DocRun",
          dlSub: "Live builds synced directly from GitHub Releases with optional China download mirror.",
          mirrorLabel: "Use China Download Mirror (ghfast.top)",
          trustTitle: "Local-First & Transparent Privacy",
          trustSub: "No proprietary accounts, no telemetry. All cloud sync traffic goes directly from your device to your chosen storage provider.",
          readPrivacy: "Read Privacy Policy →"
        }
      };
      var zhCache = {};
      document.querySelectorAll("[data-i18n]").forEach(function (el) {
        zhCache[el.getAttribute("data-i18n")] = el.textContent;
      });
      var lang = "zh";
      var langBtn = document.getElementById("langToggle");
      langBtn.addEventListener("click", function () {
        lang = lang === "zh" ? "en" : "zh";
        langBtn.textContent = lang === "zh" ? "EN" : "中文";
        document.querySelectorAll("[data-i18n]").forEach(function (el) {
          var k = el.getAttribute("data-i18n");
          el.textContent = lang === "en" ? (I18N.en[k] || zhCache[k]) : zhCache[k];
        });
      });

      // 3. Interactive Demo Sandbox Run Button
      var demoBtn = document.getElementById("demoRunBtn");
      var demoOut = document.getElementById("demoOutput");
      if (demoBtn && demoOut) {
        demoBtn.addEventListener("click", function () {
          demoOut.textContent = "⏳ 正在 bwrap 无网络隔离沙箱中编译运行...";
          setTimeout(function () {
            demoOut.innerHTML = "[1] DocRun :: Markdown<br>[2] DocRun :: AI Workbench<br>[3] DocRun :: Reader<br>[4] DocRun :: Sandbox<br><span style='opacity:0.75'>✓ exit_code=0 · 42ms · network=blocked · host_fs=read-only</span>";
          }, 260);
        });
      }

      // 4. OS Detection + Live GitHub Release Loader via Edge-Cached /api/latest-release
      var ua = navigator.userAgent || "";
      var detectedOs = "linux";
      if (/Android/i.test(ua)) detectedOs = "android";
      else if (/Windows/i.test(ua)) detectedOs = "windows";
      else if (/Macintosh|Mac OS X/i.test(ua)) detectedOs = "macos";

      var recCard = document.querySelector('.dl-card[data-os="' + detectedOs + '"]');
      if (recCard) {
        recCard.classList.add("recommended");
        var tagEl = recCard.querySelector(".dl-tag");
        if (tagEl) tagEl.style.display = "inline-block";
      }

      var rawAssetUrls = {};
      var mirrorToggle = document.getElementById("mirrorToggle");
      var primaryBtn = document.getElementById("primaryDownloadBtn");
      var primaryText = document.getElementById("primaryDownloadText");

      function wrapUrl(url) {
        if (!url) return "https://github.com/minedeed/docrun/releases/latest";
        if (mirrorToggle && mirrorToggle.checked && url.indexOf("https://github.com/") === 0) {
          return "https://ghfast.top/" + url;
        }
        return url;
      }

      function refreshDownloadLinks(releaseTag) {
        document.querySelectorAll("[data-asset]").forEach(function (a) {
          var key = a.getAttribute("data-asset");
          if (rawAssetUrls[key]) a.setAttribute("href", wrapUrl(rawAssetUrls[key]));
        });
        var osPrimaryMap = {
          linux: { key: "deb", label: "下载 Linux (.deb)" },
          windows: { key: "exe", label: "下载 Windows (.exe)" },
          macos: { key: "dmg_arm", label: "下载 macOS (Apple Silicon)" },
          android: { key: "apk_std", label: "下载 Android (.apk)" }
        };
        var pick = osPrimaryMap[detectedOs];
        if (pick && rawAssetUrls[pick.key]) {
          primaryBtn.setAttribute("href", wrapUrl(rawAssetUrls[pick.key]));
          primaryText.textContent = pick.label + (releaseTag ? " · " + releaseTag : "");
        }
      }

      if (mirrorToggle) {
        mirrorToggle.addEventListener("change", function () { refreshDownloadLinks(window.__docrunTag || ""); });
      }

      fetch("/api/latest-release")
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (!data || !data.tag) return;
          window.__docrunTag = data.tag;
          document.getElementById("versionBadge").textContent = "最新版本 " + data.tag;
          document.getElementById("dlReleaseTag").textContent = "当前版本：" + data.tag;
          if (data.published_at) {
            document.getElementById("dlReleaseDate").textContent = "发布于 " + data.published_at.slice(0, 10);
          }
          var assets = data.assets || [];
          assets.forEach(function (a) {
            var n = (a.name || "").toLowerCase();
            if (n.endsWith(".deb")) rawAssetUrls.deb = a.url;
            else if (n.endsWith(".appimage")) rawAssetUrls.appimage = a.url;
            else if (n.endsWith("-setup.exe") || n.endsWith(".exe")) rawAssetUrls.exe = a.url;
            else if (n.endsWith(".msi")) rawAssetUrls.msi = a.url;
            else if (n.includes("aarch64") && n.endsWith(".dmg")) rawAssetUrls.dmg_arm = a.url;
            else if (n.includes("x64") && n.endsWith(".dmg")) rawAssetUrls.dmg_x64 = a.url;
            else if (n.includes("ink") && n.endsWith(".apk")) rawAssetUrls.apk_ink = a.url;
            else if (n.endsWith(".apk")) rawAssetUrls.apk_std = a.url;
          });
          refreshDownloadLinks(data.tag);
        })
        .catch(function () {
          document.getElementById("versionBadge").textContent = "开源跨平台发行版";
          document.getElementById("dlReleaseTag").textContent = "前往 GitHub Releases 获取最新版";
        });
    })();
  </script>
</body>
</html>`;

export const PRIVACY_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>隐私政策 — DocRun (docrun.ink)</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <style>
    body {
      margin: 0; background: #f8fafc; color: #0f172a;
      font-family: "Inter", "PingFang SC", "Noto Sans CJK SC", -apple-system, sans-serif;
      line-height: 1.75;
    }
    .wrap { max-width: 780px; margin: 0 auto; padding: 48px 20px 72px; }
    .top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 32px; }
    a { color: #0284c7; text-decoration: none; }
    a:hover { text-decoration: underline; }
    article {
      background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px;
      padding: 32px; box-shadow: 0 12px 30px -16px rgba(15, 23, 42, 0.08);
    }
    h1 { margin: 0 0 8px; font-size: 26px; }
    .meta { color: #64748b; font-size: 13px; margin-bottom: 24px; }
    h2 { margin: 26px 0 10px; font-size: 17px; border-bottom: 1px solid #f1f5f9; padding-bottom: 6px; }
    p, li { font-size: 14.5px; color: #334155; }
    code { background: #f1f5f9; padding: 1px 6px; border-radius: 5px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <a href="/">← 返回 DocRun 官网</a>
      <a href="https://github.com/minedeed/docrun" target="_blank" rel="noopener">GitHub 源码</a>
    </div>
    <article>
      <h1>DocRun 隐私政策（Privacy Policy）</h1>
      <div class="meta">更新日期：2026-12-21 · 适用产品：DocRun 桌面端 / Android 标准版 / DocRun Ink / docrun.ink</div>

      <h2>1. 本地优先原则（零强制云端收集）</h2>
      <p>DocRun 是一款本地优先（Local-First）软件。您的所有 Markdown 笔记、图片附件、电子书、阅读批注、RSS 订阅列表与本地快照均默认保存在您的设备本地磁盘中。DocRun 不要求注册自有账号，不植入任何广告 SDK，也不收集使用遥测或个人画像数据。</p>

      <h2>2. 百度网盘官方 OAuth 2.0 授权与同步说明</h2>
      <ul>
        <li>仅当您在「设置 → 同步与备份」中主动选择并授权百度网盘时，DocRun 才会请求百度网盘开放平台提供的 <code>basic,netdisk</code> 权限，且同步范围限定在应用专属目录（如 <code>/apps/docrun/Vault</code>）内。</li>
        <li><code>https://docrun.ink/oauth/baidu/*</code> 仅作为无状态 OAuth 2.0 回调与刷新中转服务，用于在服务端安全保护应用密钥（<code>SecretKey</code>），<strong>不连接任何数据库、不持久化存储用户的 Access Token / Refresh Token，也不接触或中转用户的任何笔记或网盘文件</strong>。</li>
        <li>授权成功后，您的凭证仅加密/本地保存在您本机设备中，所有文件列表、上传与下载请求均由您设备上的 DocRun 客户端直接与百度网盘官方服务器通信。</li>
        <li>您可随时在 DocRun 设置页点击「退出授权」清除本地凭证，或在百度网盘「设置 → 账号管理 → 授权管理」中随时撤销对 <code>docrun</code> 的授权。</li>
      </ul>

      <h2>3. WebDAV、Git 与局域网伴侣</h2>
      <ul>
        <li>若您选择 WebDAV 或 Git 同步，凭证仅保存在您本机，同步流量直连您配置的 WebDAV 服务器或 Git 远程仓库。</li>
        <li>局域网跨端伴侣仅在您主动开启时监听本地局域网端口，使用随机配对令牌鉴权，不经过任何外部公网中转服务器。</li>
      </ul>

      <h2>4. 本地代码沙箱与网页抓取</h2>
      <p>代码试跑默认在本地断网隔离沙箱内执行；网页阅读器与 RSS 订阅由您的设备直接请求您主动输入的目标网址，并将图片缓存在您的本地 Vault 目录中。</p>

      <h2>5. 开源透明与联系我们</h2>
      <p>DocRun 客户端与 <code>docrun.ink</code> OAuth 中转服务代码均已在 <a href="https://github.com/minedeed/docrun" target="_blank" rel="noopener">GitHub (minedeed/docrun)</a> 公开透明展示。如有任何隐私或安全问题，请通过 GitHub Issues 联系我们。</p>
    </article>
  </div>
</body>
</html>`;
