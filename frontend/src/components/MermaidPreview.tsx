import { useEffect, useId, useState } from "react";
import { AlertTriangle, Check, Copy } from "lucide-react";
import { THEME_BY_ID, type AppTheme } from "../lib/themes";
import { useDocRunStore } from "../store/docrunStore";

type MermaidApi = typeof import("mermaid").default;
let mermaidPromise: Promise<MermaidApi> | null = null;
let lastMermaidTheme: AppTheme | null = null;

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((m) => m.default);
  }
  return mermaidPromise;
}

function ensureMermaidTheme(mermaid: MermaidApi, appTheme: AppTheme) {
  if (lastMermaidTheme === appTheme) return;
  const p = THEME_BY_ID[appTheme].mermaid;
  mermaid.initialize({
    startOnLoad: false,
    theme: "base",
    securityLevel: "strict",
    fontFamily:
      '"Inter", "Noto Sans CJK SC", system-ui, -apple-system, sans-serif',
    themeVariables: {
      darkMode: p.darkMode,
      background: p.background,
      primaryColor: p.primaryColor,
      primaryTextColor: p.primaryTextColor,
      primaryBorderColor: p.primaryBorderColor,
      secondaryColor: p.secondaryColor,
      tertiaryColor: p.tertiaryColor,
      lineColor: p.lineColor,
      textColor: p.textColor,
      mainBkg: p.primaryColor,
      nodeBorder: p.primaryBorderColor,
      clusterBkg: p.secondaryColor,
      clusterBorder: p.primaryBorderColor,
      edgeLabelBackground: p.background,
    },
  });
  lastMermaidTheme = appTheme;
}

interface MermaidPreviewProps {
  code: string;
}

export default function MermaidPreview({ code }: MermaidPreviewProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const appTheme = useDocRunStore((s) => s.appTheme);
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [copiedSvg, setCopiedSvg] = useState(false);

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg("");
      setError(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      const renderId = `docrun_mmd_${reactId}_${Date.now()}`;
      void loadMermaid()
        .then((mermaid) => {
          if (cancelled) return null;
          ensureMermaidTheme(mermaid, appTheme);
          return mermaid.render(renderId, trimmed);
        })
        .then((res) => {
          if (!cancelled && res) {
            setSvg(res.svg);
            setError(null);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setError(
              err instanceof Error ? err.message : String(err)
            );
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code, reactId, appTheme]);

  const handleCopySvg = async () => {
    if (!svg) return;
    try {
      await navigator.clipboard.writeText(svg);
      setCopiedSvg(true);
      window.setTimeout(() => setCopiedSvg(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  if (error) {
    return (
      <div className="flex items-start gap-2 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
        <div className="min-w-0">
          <div className="font-medium">Mermaid 语法解析失败</div>
          <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-rose-300/90">
            {error}
          </pre>
        </div>
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="px-4 py-6 text-center text-xs text-slate-500">
        输入 Mermaid 语法（如 <code>flowchart LR</code> 或{" "}
        <code>sequenceDiagram</code>）即可实时预览图表
      </div>
    );
  }

  return (
    <div className="relative overflow-x-auto px-4 py-4">
      <button
        type="button"
        onClick={() => void handleCopySvg()}
        className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900/90 px-2 py-1 text-[11px] text-slate-400 transition hover:text-slate-100"
        title="复制 SVG 源码"
      >
        {copiedSvg ? (
          <>
            <Check className="h-3 w-3 text-emerald-400" />
            <span>已复制 SVG</span>
          </>
        ) : (
          <>
            <Copy className="h-3 w-3" />
            <span>复制 SVG</span>
          </>
        )}
      </button>
      <div
        className="docrun-mermaid flex justify-center"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
}
