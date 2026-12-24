const endpointEl = document.getElementById("endpoint");
const tokenEl = document.getElementById("token");
const scopeEl = document.getElementById("scope");
const tagsEl = document.getElementById("tags");
const connBadge = document.getElementById("connBadge");
const statusEl = document.getElementById("status");

function setStatus(msg, cls = "") {
  statusEl.textContent = msg;
  statusEl.className = cls;
}

async function loadSettings() {
  const saved = await chrome.storage.local.get(["docrunEndpoint", "docrunToken"]);
  endpointEl.value = saved.docrunEndpoint || "http://127.0.0.1:43210";
  tokenEl.value = saved.docrunToken || "";
  void pingCompanion();
}

async function saveSettings() {
  await chrome.storage.local.set({
    docrunEndpoint: endpointEl.value.trim().replace(/\/+$/, ""),
    docrunToken: tokenEl.value.trim(),
  });
}

async function pingCompanion() {
  const base = endpointEl.value.trim().replace(/\/+$/, "");
  const token = tokenEl.value.trim();
  if (!base || !token) {
    connBadge.textContent = "待填 Token";
    connBadge.className = "badge";
    return;
  }
  try {
    const resp = await fetch(`${base}/api/ping`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (resp.ok) {
      connBadge.textContent = "已连接";
      connBadge.className = "badge ok";
    } else {
      connBadge.textContent = `HTTP ${resp.status}`;
      connBadge.className = "badge";
    }
  } catch {
    connBadge.textContent = "未连接";
    connBadge.className = "badge";
  }
}

function extractPagePayload(scope) {
  const title = document.title || location.hostname;
  const url = location.href;
  const siteName =
    document.querySelector('meta[property="og:site_name"]')?.getAttribute("content") ||
    location.hostname;
  const byline =
    document.querySelector('meta[name="author"]')?.getAttribute("content") || null;

  if (scope === "selection") {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : "";
    let html = "";
    if (sel && sel.rangeCount > 0) {
      const wrap = document.createElement("div");
      wrap.appendChild(sel.getRangeAt(0).cloneContents());
      html = wrap.innerHTML;
    }
    return {
      url,
      title,
      site_name: siteName,
      byline,
      html: html ? `<article>${html}</article>` : "",
      markdown: text,
    };
  }

  const root =
    document.querySelector("article") ||
    document.querySelector("main") ||
    document.querySelector("#js_content") ||
    document.body;
  const clone = root.cloneNode(true);
  clone
    .querySelectorAll("script, style, noscript, iframe, nav, footer, aside")
    .forEach((n) => n.remove());

  // Resolve lazy-loaded images (`data-src` used by WeChat/Zhihu) and relative URLs
  clone.querySelectorAll("img").forEach((img) => {
    const src =
      img.getAttribute("data-src") ||
      img.getAttribute("data-original") ||
      img.getAttribute("src");
    if (src) {
      try {
        img.setAttribute("src", new URL(src, location.href).href);
      } catch {
        // ignore
      }
    }
  });

  const textLines = (clone.innerText || "")
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n\n");

  return {
    url,
    title,
    site_name: siteName,
    byline,
    html: `<article>${clone.innerHTML}</article>`,
    markdown: textLines,
  };
}

async function clip(mode) {
  await saveSettings();
  const base = endpointEl.value.trim().replace(/\/+$/, "");
  const token = tokenEl.value.trim();
  if (!base || !token) {
    setStatus("请先在 DocRun 开启「局域网伴侣」并填写地址与 Token。", "err");
    return;
  }

  setStatus("正在提取当前页面已渲染内容...");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("未找到活动标签页");

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractPagePayload,
      args: [scopeEl.value],
    });
    const payload = results?.[0]?.result;
    if (!payload) throw new Error("无法读取当前页面内容");

    const tags = tagsEl.value
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const resp = await fetch(`${base}/api/clip`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...payload, mode, tags }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    if (mode === "note") {
      setStatus(`✓ 已保存为笔记：${data.rel_path}`, "ok");
    } else {
      setStatus(`✓ 已保存到 DocRun 阅读器：${data.title}`, "ok");
    }
  } catch (err) {
    setStatus(`剪藏失败：${err.message || err}`, "err");
  }
}

endpointEl.addEventListener("change", () => {
  void saveSettings().then(pingCompanion);
});
tokenEl.addEventListener("change", () => {
  void saveSettings().then(pingCompanion);
});
document.getElementById("clipReader").addEventListener("click", () => void clip("reader"));
document.getElementById("clipNote").addEventListener("click", () => void clip("note"));

void loadSettings();
