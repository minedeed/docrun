import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Binary,
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Save,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import {
  base64ToBinaryFile,
  binaryFileToBase64,
  inspectBase64Payload,
  isTauriRuntime,
  pickLocalFile,
  pickSavePath,
  type Base64InspectResult,
} from "../lib/ipc";
import {
  decodeBase64Utf8,
  decodeHtmlEntities,
  encodeBase64Utf8,
  encodeHtmlEntities,
  escapeUnicode,
  unescapeUnicode,
} from "../lib/textTools";

export type EncodeDecodeTab = "b64-to-bin" | "bin-to-b64" | "text-codec";

interface EncodeDecodeModalProps {
  open: boolean;
  initialTab?: EncodeDecodeTab;
  initialSelectedText: string;
  fullDocumentText: string;
  onClose: () => void;
  onInsertAtCursor: (text: string) => void;
  onReplaceSelectionOrDoc: (text: string, hasSelection: boolean) => void;
  onShowToast: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Extract the longest plausible Base64 block from a Markdown note (e.g. stripping `# heading`).
 */
function extractLikelyBase64Block(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Data URI match first
  const dataUri = trimmed.match(/data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=_\-\s]+/i);
  if (dataUri) return dataUri[0].trim();

  // Group contiguous lines that consist solely of Base64 characters
  const lines = trimmed.replace(/\r\n/g, "\n").split("\n");
  let best = "";
  let current: string[] = [];
  const flush = () => {
    const joined = current.join("\n").trim();
    if (joined.replace(/\s+/g, "").length > best.replace(/\s+/g, "").length) {
      best = joined;
    }
    current = [];
  };
  for (const line of lines) {
    const t = line.trim();
    if (t.length >= 16 && /^[A-Za-z0-9+/=_-]+$/.test(t)) {
      current.push(t);
    } else if (t.length === 0 && current.length > 0) {
      flush();
    } else {
      flush();
    }
  }
  flush();
  return best.replace(/\s+/g, "").length >= 16 ? best : null;
}

function tryDecodeUtf8Preview(rawBase64: string, maxChars = 600): string | null {
  try {
    const trimmed = rawBase64.trim();
    const body = /^data:[^;]+;base64,/i.test(trimmed)
      ? trimmed.slice(trimmed.indexOf(";base64,") + 8)
      : trimmed;
    let clean = body.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    if (!clean) return null;
    // Only decode first ~2048 base64 chars for fast preview
    const sample = clean.slice(0, 2048);
    const alignedLen = Math.floor(sample.length / 4) * 4;
    if (alignedLen < 4) return null;
    const bin = atob(sample.slice(0, alignedLen));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    // Reject obvious binary (NUL bytes)
    let ctrlCount = 0;
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 0) return null;
      if (b < 0x09 || (b > 0x0d && b < 0x20)) ctrlCount++;
    }
    if (ctrlCount > bytes.length * 0.1) return null;
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return decoded.length > maxChars ? `${decoded.slice(0, maxChars)}...` : decoded;
  } catch {
    return null;
  }
}

export default function EncodeDecodeModal({
  open,
  initialTab = "b64-to-bin",
  initialSelectedText,
  fullDocumentText,
  onClose,
  onInsertAtCursor,
  onReplaceSelectionOrDoc,
  onShowToast,
}: EncodeDecodeModalProps) {
  const [tab, setTab] = useState<EncodeDecodeTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  // Tab 1: Base64 -> Binary
  const [b64Input, setB64Input] = useState("");
  const [inspectInfo, setInspectInfo] = useState<Base64InspectResult | null>(null);
  const [inspectErr, setInspectErr] = useState<string | null>(null);
  const [showHex, setShowHex] = useState(true);
  const [dumpSuccess, setDumpSuccess] = useState<string | null>(null);

  // Tab 2: Binary -> Base64
  const [lineWrap76, setLineWrap76] = useState(false);
  const [urlSafe, setUrlSafe] = useState(false);
  const [includeDataUri, setIncludeDataUri] = useState(false);
  const [binFileName, setBinFileName] = useState<string | null>(null);
  const [binSize, setBinSize] = useState<number>(0);
  const [binMime, setBinMime] = useState<string>("");
  const [binHex, setBinHex] = useState<string>("");
  const [b64Output, setB64Output] = useState<string>("");
  const [binStatus, setBinStatus] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Tab 3: Plain-Text Codec
  const [codecSource, setCodecSource] = useState("");
  const [codecResult, setCodecResult] = useState("");
  const [codecErr, setCodecErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setDumpSuccess(null);
    setBinStatus(null);
    setCodecErr(null);

    const sel = initialSelectedText.trim();
    if (sel) {
      setB64Input(sel);
      setCodecSource(sel);
    } else {
      const extracted = extractLikelyBase64Block(fullDocumentText);
      setB64Input(extracted ?? fullDocumentText.trim());
      setCodecSource(fullDocumentText);
    }
    setCodecResult("");
  }, [open, initialTab, initialSelectedText, fullDocumentText]);

  // Live Base64 validation & magic-byte detection (debounced)
  useEffect(() => {
    if (!open || tab !== "b64-to-bin") return;
    const trimmed = b64Input.trim();
    if (!trimmed) {
      setInspectInfo(null);
      setInspectErr(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void inspectBase64Payload(trimmed)
        .then((res) => {
          if (cancelled) return;
          setInspectInfo(res);
          setInspectErr(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setInspectInfo(null);
          setInspectErr(String(err));
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, tab, b64Input]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const utf8Preview = useMemo(() => {
    if (!inspectInfo || !b64Input.trim()) return null;
    if (inspectInfo.detected_mime.startsWith("image/")) return null;
    return tryDecodeUtf8Preview(b64Input);
  }, [inspectInfo, b64Input]);

  const imagePreviewSrc = useMemo(() => {
    if (!inspectInfo || !inspectInfo.detected_mime.startsWith("image/")) return null;
    if (inspectInfo.byte_size > 2 * 1024 * 1024) return null;
    const trimmed = b64Input.trim();
    if (/^data:image\//i.test(trimmed)) return trimmed.replace(/\s+/g, "");
    const clean = trimmed.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    return `data:${inspectInfo.detected_mime};base64,${clean}`;
  }, [inspectInfo, b64Input]);

  const formatEncodedB64 = useCallback(
    (rawStandard: string, mime: string): string => {
      let s = rawStandard;
      if (urlSafe) {
        s = s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      }
      if (lineWrap76) {
        s = s.replace(/.{1,76}/g, "$&\n").trimEnd();
      }
      if (includeDataUri) {
        s = `data:${mime || "application/octet-stream"};base64,${s}`;
      }
      return s;
    },
    [includeDataUri, lineWrap76, urlSafe]
  );

  const encodeBrowserFile = useCallback(
    (file: File) => {
      setBusy(true);
      setBinStatus(null);
      const reader = new FileReader();
      reader.onload = () => {
        const bytes = new Uint8Array(reader.result as ArrayBuffer);
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const rawB64 = btoa(bin);
        const mime = file.type || "application/octet-stream";
        const formatted = formatEncodedB64(rawB64, mime);
        setBinFileName(file.name);
        setBinSize(bytes.length);
        setBinMime(mime);
        setB64Output(formatted);
        const hexRows: string[] = [];
        const lim = Math.min(bytes.length, 64);
        for (let row = 0; row < lim; row += 16) {
          const chunk = bytes.slice(row, Math.min(row + 16, lim));
          const hex = Array.from(chunk)
            .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
            .join(" ");
          const asc = Array.from(chunk)
            .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : "."))
            .join("");
          hexRows.push(
            `${row.toString(16).toUpperCase().padStart(4, "0")}: ${hex.padEnd(47, " ")}  ${asc}`
          );
        }
        setBinHex(hexRows.join("\n"));
        setBinStatus(`编码完成：${file.name}（${formatBytes(bytes.length)} → ${formatted.length.toLocaleString()} 字符）`);
        setBusy(false);
      };
      reader.onerror = () => {
        setBinStatus("读取文件失败");
        setBusy(false);
      };
      reader.readAsArrayBuffer(file);
    },
    [formatEncodedB64]
  );

  const handlePickNativeBinaryFile = async (exportDirectToFile: boolean) => {
    if (!isTauriRuntime()) {
      fileInputRef.current?.click();
      return;
    }
    const picked = await pickLocalFile({
      title: exportDirectToFile
        ? "选择大文件直接导出为 Base64 文件"
        : "选择本地二进制文件转为 Base64",
    });
    if (!picked || picked.length === 0) return;
    const inputPath = picked[0];

    let outPath: string | null = null;
    if (exportDirectToFile) {
      outPath = await pickSavePath({
        title: "选择 Base64 文本文件保存路径",
        defaultPath: `${inputPath}.b64.txt`,
      });
      if (!outPath) return;
    }

    setBusy(true);
    setBinStatus(null);
    try {
      const res = await binaryFileToBase64({
        inputPath,
        outputPath: outPath,
        lineWrap: lineWrap76 ? 76 : 0,
        includeDataUri,
      });
      setBinFileName(inputPath.split(/[\\/]/).pop() ?? inputPath);
      setBinSize(res.byte_size);
      setBinMime(`${res.detected_mime} (.${res.suggested_ext})`);
      setBinHex(res.hex_preview);
      let outText = res.base64_text ?? "";
      if (outText && urlSafe && !includeDataUri) {
        outText = outText.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      }
      setB64Output(outText);
      if (res.output_path) {
        setBinStatus(
          `已导出到文件：${res.output_path}（原文件 ${formatBytes(res.byte_size)}，${res.base64_len.toLocaleString()} 字符）`
        );
        onShowToast(`已导出 Base64 文件：${res.output_path}`);
      } else {
        setBinStatus(
          `编码完成：${formatBytes(res.byte_size)} → ${res.base64_len.toLocaleString()} 字符`
        );
      }
    } catch (err) {
      setBinStatus(`编码失败：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDumpBase64ToDisk = async () => {
    if (!b64Input.trim()) return;
    setBusy(true);
    setDumpSuccess(null);
    try {
      const ext = inspectInfo?.suggested_ext || "bin";
      const suggested = `decoded.${ext}`;
      if (isTauriRuntime()) {
        const outPath = await pickSavePath({
          title: "转储二进制文件到磁盘",
          defaultPath: suggested,
        });
        if (!outPath) {
          setBusy(false);
          return;
        }
        const res = await base64ToBinaryFile({
          base64Text: b64Input,
          outputPath: outPath,
        });
        const msg = `已转储：${res.output_path}（${formatBytes(res.byte_size)}）`;
        setDumpSuccess(msg);
        onShowToast(msg);
      } else {
        const trimmed = b64Input.trim();
        const body = /^data:[^;]+;base64,/i.test(trimmed)
          ? trimmed.slice(trimmed.indexOf(";base64,") + 8)
          : trimmed;
        let clean = body.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
        if (clean.length % 4 === 2) clean += "==";
        else if (clean.length % 4 === 3) clean += "=";
        const rawBin = atob(clean);
        const bytes = new Uint8Array(rawBin.length);
        for (let i = 0; i < rawBin.length; i++) bytes[i] = rawBin.charCodeAt(i);
        const blob = new Blob([bytes], { type: "application/octet-stream" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = suggested;
        a.click();
        URL.revokeObjectURL(url);
        const msg = `已下载二进制文件：${suggested}（${formatBytes(bytes.length)}）`;
        setDumpSuccess(msg);
        onShowToast(msg);
      }
    } catch (err) {
      setInspectErr(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDumpFromLocalB64File = async () => {
    const picked = await pickLocalFile({ title: "选择本地 Base64 文本文件" });
    if (!picked || picked.length === 0) return;
    const outPath = await pickSavePath({
      title: "选择还原后的二进制保存路径",
      defaultPath: "restored.bin",
    });
    if (!outPath) return;
    setBusy(true);
    try {
      const res = await base64ToBinaryFile({
        inputFile: picked[0],
        outputPath: outPath,
      });
      const msg = `已从文件还原并转储：${res.output_path}（${formatBytes(res.byte_size)} · ${res.detected_mime}）`;
      setDumpSuccess(msg);
      setInspectInfo({
        byte_size: res.byte_size,
        detected_mime: res.detected_mime,
        suggested_ext: res.suggested_ext,
        hex_preview: res.hex_preview,
        had_data_uri: false,
      });
      onShowToast(msg);
    } catch (err) {
      setInspectErr(String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  const hasInitialSelection = initialSelectedText.trim().length > 0;

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 shadow-2xl sm:h-auto sm:max-h-[86vh] sm:max-w-3xl sm:rounded-2xl sm:border sm:border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <div className="flex items-center gap-2">
            <Binary className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              编码与解码 · 二进制与 Base64 互转
            </h2>
            {hasInitialSelection && (
              <span className="rounded bg-sky-500/15 px-2 py-0.5 text-[11px] text-sky-300">
                已自动载入当前选区
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="flex items-center gap-1 border-b border-slate-800 bg-slate-950/50 px-5 py-2 text-xs">
          {(
            [
              { id: "b64-to-bin", label: "Base64 转二进制文件", icon: Download },
              { id: "bin-to-b64", label: "二进制文件转 Base64", icon: Upload },
              { id: "text-codec", label: "纯文本编码 / 解码", icon: Code2 },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                  tab === item.id
                    ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5 text-xs">
          {/* TAB 1: Base64 -> Binary File */}
          {tab === "b64-to-bin" && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-200">
                  输入或粘贴 Base64 文本（自动忽略空格、换行与数据前缀）
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const extracted = extractLikelyBase64Block(fullDocumentText);
                      if (extracted) {
                        setB64Input(extracted);
                      } else {
                        setInspectErr("当前文档中未找到连续的 Base64 编码块");
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                  >
                    <Sparkles className="h-3 w-3 text-sky-400" />
                    <span>自动提取文档中的 Base64</span>
                  </button>
                  {isTauriRuntime() && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDumpFromLocalB64File()}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                    >
                      <FolderOpen className="h-3 w-3" />
                      <span>从本地 Base64 文件直接转储</span>
                    </button>
                  )}
                </div>
              </div>

              <textarea
                value={b64Input}
                onChange={(e) => setB64Input(e.target.value)}
                rows={6}
                spellCheck={false}
                placeholder="在此粘贴 Base64 编码内容..."
                className="w-full resize-y rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-200 focus:border-sky-500 focus:outline-none"
              />

              {/* Validation & Magic-byte Inspection Card */}
              {inspectErr && (
                <div className="flex items-start justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-rose-200">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <div>
                      <div className="font-medium">当前内容不是合法的 Base64 编码</div>
                      <div className="mt-0.5 font-mono text-[11px] opacity-85">{inspectErr}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const extracted = extractLikelyBase64Block(b64Input);
                      if (extracted) setB64Input(extracted);
                    }}
                    className="shrink-0 rounded bg-rose-500/20 px-2 py-1 text-[11px] text-rose-100 hover:bg-rose-500/30"
                  >
                    提取有效片段
                  </button>
                </div>
              )}

              {inspectInfo && (
                <div className="space-y-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-emerald-300">
                      <Check className="h-4 w-4 shrink-0" />
                      <span className="font-semibold">校验通过</span>
                      <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-200">
                        {formatBytes(inspectInfo.byte_size)}
                      </span>
                      <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-sky-300">
                        {inspectInfo.detected_mime} (.{inspectInfo.suggested_ext})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowHex((v) => !v)}
                      className="text-[11px] text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline"
                    >
                      {showHex ? "收起十六进制" : "查看十六进制"}
                    </button>
                  </div>

                  {imagePreviewSrc && (
                    <div className="flex items-center justify-center rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                      <img
                        src={imagePreviewSrc}
                        alt="解码图片预览"
                        className="max-h-40 max-w-full rounded object-contain"
                      />
                    </div>
                  )}

                  {utf8Preview && (
                    <div>
                      <div className="mb-1 text-[10px] text-slate-400">
                        检测到可读文本内容预览：
                      </div>
                      <pre className="m-0 max-h-32 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] text-slate-200">
                        {utf8Preview}
                      </pre>
                    </div>
                  )}

                  {showHex && inspectInfo.hex_preview && (
                    <div>
                      <div className="mb-1 text-[10px] text-slate-400">
                        文件头十六进制预览（前 64 字节）：
                      </div>
                      <pre className="m-0 overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] leading-relaxed text-emerald-200">
                        {inspectInfo.hex_preview}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {dumpSuccess && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-sky-200">
                  {dumpSuccess}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                {utf8Preview && (
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        const decoded = decodeBase64Utf8(b64Input.replace(/\s+/g, ""));
                        onReplaceSelectionOrDoc(decoded, hasInitialSelection);
                        onShowToast("已将解码后的纯文本写回笔记");
                        onClose();
                      } catch (err) {
                        setInspectErr(String(err));
                      }
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-slate-200 hover:bg-slate-700"
                  >
                    作为纯文本写回笔记
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || !inspectInfo}
                  onClick={() => void handleDumpBase64ToDisk()}
                  className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 font-medium text-white hover:bg-sky-400 disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>
                    转储为二进制文件
                    {inspectInfo ? ` (.${inspectInfo.suggested_ext})` : ""}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: Binary File -> Base64 */}
          {tab === "bin-to-b64" && (
            <div className="space-y-4">
              {/* Dropzone + Picker */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) encodeBrowserFile(file);
                }}
                className={`flex flex-col items-center justify-center gap-2.5 rounded-xl border-2 border-dashed p-6 text-center transition ${
                  isDragging
                    ? "border-sky-400 bg-sky-500/10"
                    : "border-slate-700/80 bg-slate-950/50"
                }`}
              >
                <FileCode2 className="h-8 w-8 text-sky-400/80" />
                <div className="text-sm font-medium text-slate-200">
                  拖放任意二进制文件到此处，或点击下方选择文件
                </div>
                <div className="text-[11px] text-slate-400">
                  支持图片、压缩包、可执行程序、证书、音频等任意格式，无损转为 Base64
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handlePickNativeBinaryFile(false)}
                    className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-1.5 font-medium text-white hover:bg-sky-400 disabled:opacity-40"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>选择二进制文件</span>
                  </button>
                  {isTauriRuntime() && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePickNativeBinaryFile(true)}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>大文件直接导出为 Base64 文件</span>
                    </button>
                  )}
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) encodeBrowserFile(file);
                    e.target.value = "";
                  }}
                />
              </div>

              {/* Encoding Options */}
              <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-800 bg-slate-950/50 px-3.5 py-2.5 text-slate-300">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={lineWrap76}
                    onChange={(e) => setLineWrap76(e.target.checked)}
                  />
                  每 76 字符自动换行
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={urlSafe}
                    onChange={(e) => setUrlSafe(e.target.checked)}
                  />
                  网址安全字符集
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={includeDataUri}
                    onChange={(e) => setIncludeDataUri(e.target.checked)}
                  />
                  附带数据链接前缀
                </label>
              </div>

              {binStatus && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-sky-200">
                  {binStatus}
                  {binFileName && (
                    <span className="ml-2 font-mono text-[11px] text-slate-400">
                      [{binMime} · {formatBytes(binSize)}]
                    </span>
                  )}
                </div>
              )}

              {binHex && (
                <pre className="m-0 overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] text-emerald-200">
                  {binHex}
                </pre>
              )}

              {b64Output && (
                <div className="space-y-2">
                  <textarea
                    readOnly
                    value={b64Output}
                    rows={6}
                    className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200"
                  />
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(b64Output);
                        setCopied(true);
                        onShowToast("已复制 Base64 编码结果");
                        window.setTimeout(() => setCopied(false), 1500);
                      }}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
                    >
                      {copied ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copied ? "已复制" : "复制 Base64"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onInsertAtCursor(b64Output);
                        onShowToast("已将 Base64 插入到当前笔记");
                        onClose();
                      }}
                      className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-1.5 font-medium text-white hover:bg-sky-400"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>插入到当前笔记</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Plain-Text Encode/Decode */}
          {tab === "text-codec" && (
            <div className="space-y-3">
              <div>
                <div className="mb-1.5 font-medium text-slate-300">源文本</div>
                <textarea
                  value={codecSource}
                  onChange={(e) => setCodecSource(e.target.value)}
                  rows={5}
                  spellCheck={false}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(
                  [
                    ["Base64 编码", () => encodeBase64Utf8(codecSource)],
                    ["Base64 解码", () => decodeBase64Utf8(codecSource)],
                    ["网址编码", () => encodeURIComponent(codecSource)],
                    ["网址解码", () => decodeURIComponent(codecSource)],
                    ["网页实体编码", () => encodeHtmlEntities(codecSource)],
                    ["网页实体解码", () => decodeHtmlEntities(codecSource)],
                    ["统一码转义", () => escapeUnicode(codecSource)],
                    ["统一码反转义", () => unescapeUnicode(codecSource)],
                  ] as [string, () => string][]
                ).map(([label, fn]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => {
                      try {
                        setCodecResult(fn());
                        setCodecErr(null);
                      } catch (err) {
                        setCodecErr(`${label}失败：${String(err)}`);
                      }
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-slate-200 transition hover:border-sky-500/50 hover:bg-slate-800"
                  >
                    {label}
                  </button>
                ))}
              </div>

              {codecErr && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-200">
                  {codecErr}
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-medium text-slate-300">转换结果</span>
                  {codecResult && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(codecResult);
                        onShowToast("已复制转换结果");
                      }}
                      className="text-[11px] text-sky-400 hover:underline"
                    >
                      复制结果
                    </button>
                  )}
                </div>
                <textarea
                  readOnly
                  value={codecResult}
                  rows={5}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-emerald-200"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={!codecResult}
                  onClick={() => {
                    onReplaceSelectionOrDoc(codecResult, hasInitialSelection);
                    onShowToast("已应用转换结果到笔记");
                    onClose();
                  }}
                  className="rounded-lg bg-sky-500 px-4 py-1.5 font-medium text-white hover:bg-sky-400 disabled:opacity-40"
                >
                  {hasInitialSelection ? "替换选中文本" : "应用到当前笔记"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
