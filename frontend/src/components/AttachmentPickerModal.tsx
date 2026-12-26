import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Check,
  FilePlus2,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import {
  enhanceDocumentPhotoDataUrl,
  formatAttachmentSize,
  type PhotoConfirmCandidate,
} from "../lib/attachments";
import { isEinkEdition } from "../lib/themes";
import { useDocRunStore } from "../store/docrunStore";

export interface LargeFileWarningItem {
  fileName: string;
  sizeBytes: number;
}

export interface AttachmentPickerModalProps {
  mode: "closed" | "picker" | "photo-confirm" | "large-warning";
  canTakePhoto: boolean;
  isCompact: boolean;
  busy?: boolean;
  photoCandidate: PhotoConfirmCandidate | null;
  largeWarningItems: LargeFileWarningItem[];
  onClose: () => void;
  onChooseCamera: () => void;
  onChooseGallery: () => void;
  onChooseFiles: () => void;
  onRetakePhoto: () => void;
  onConfirmPhoto: (opts: {
    mode: "standard" | "original" | "document";
    caption: string;
    enhancedBase64?: string;
  }) => void;
  onConfirmLargeFiles: () => void;
}

export default function AttachmentPickerModal({
  mode,
  canTakePhoto,
  isCompact,
  busy = false,
  photoCandidate,
  largeWarningItems,
  onClose,
  onChooseCamera,
  onChooseGallery,
  onChooseFiles,
  onRetakePhoto,
  onConfirmPhoto,
  onConfirmLargeFiles,
}: AttachmentPickerModalProps) {
  const appTheme = useDocRunStore((s) => s.appTheme);
  const isEink = appTheme === "eink" || isEinkEdition();

  const [qualityMode, setQualityMode] = useState<
    "standard" | "original" | "document"
  >("standard");
  const [caption, setCaption] = useState("");
  const [enhancing, setEnhancing] = useState(false);
  const [enhancedPreview, setEnhancedPreview] = useState<string | null>(null);
  const [enhancedBase64, setEnhancedBase64] = useState<string | null>(null);
  const [enhancedSizeBytes, setEnhancedSizeBytes] = useState<number | null>(
    null
  );

  useEffect(() => {
    if (mode === "photo-confirm" && photoCandidate) {
      setQualityMode("standard");
      setCaption("");
      setEnhancing(false);
      setEnhancedPreview(null);
      setEnhancedBase64(null);
      setEnhancedSizeBytes(null);
    }
  }, [mode, photoCandidate]);

  useEffect(() => {
    if (mode === "closed") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, busy, onClose]);

  const handleSelectDocumentEnhance = async () => {
    if (!photoCandidate) return;
    setQualityMode("document");
    if (enhancedPreview && enhancedBase64) return;
    setEnhancing(true);
    try {
      const res = await enhanceDocumentPhotoDataUrl(
        photoCandidate.previewDataUrl
      );
      setEnhancedPreview(res.previewDataUrl);
      setEnhancedBase64(res.base64);
      setEnhancedSizeBytes(res.sizeBytes);
    } catch {
      setQualityMode("standard");
    } finally {
      setEnhancing(false);
    }
  };

  if (mode === "closed") return null;

  const animClass = isEink ? "" : "transition";

  return (
    <div
      className={`docrun-modal-backdrop fixed inset-0 z-50 flex ${
        isCompact
          ? "items-end justify-center"
          : "items-center justify-center p-4"
      }`}
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      {/* Mode 1: Unified Attachment Picker Sheet / Modal */}
      {mode === "picker" && (
        <div
          className={`docrun-popover w-full border border-slate-700/80 shadow-2xl ${
            isCompact
              ? "rounded-t-2xl px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3"
              : "max-w-sm rounded-2xl p-4"
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          {isCompact && (
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-slate-600/60" />
          )}
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Paperclip className="h-4 w-4 text-sky-400" />
              <span>插入图片或附件</span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className={`rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 ${animClass}`}
              title="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div
            className={`grid gap-2.5 ${
              canTakePhoto ? "grid-cols-3" : "grid-cols-2"
            }`}
          >
            {canTakePhoto && (
              <button
                type="button"
                disabled={busy}
                onClick={onChooseCamera}
                className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/60 px-3 py-4 text-slate-200 hover:border-sky-500/50 hover:bg-sky-500/10 active:scale-[0.98] disabled:opacity-50 ${animClass}`}
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-sky-500/15 text-sky-400">
                  <Camera className="h-5 w-5" />
                </span>
                <span className="text-xs font-medium">拍照插入</span>
                <span className="text-[10px] text-slate-500">支持文档增强</span>
              </button>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={onChooseGallery}
              className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/60 px-3 py-4 text-slate-200 hover:border-emerald-500/50 hover:bg-emerald-500/10 active:scale-[0.98] disabled:opacity-50 ${animClass}`}
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
                <ImageIcon className="h-5 w-5" />
              </span>
              <span className="text-xs font-medium">相册选图</span>
              <span className="text-[10px] text-slate-500">支持一次多选</span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={onChooseFiles}
              className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/60 px-3 py-4 text-slate-200 hover:border-amber-500/50 hover:bg-amber-500/10 active:scale-[0.98] disabled:opacity-50 ${animClass}`}
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-amber-500/15 text-amber-400">
                <FilePlus2 className="h-5 w-5" />
              </span>
              <span className="text-xs font-medium">添加文件</span>
              <span className="text-[10px] text-slate-500">PDF / 文档 / ZIP</span>
            </button>
          </div>

          <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
            图片自动存至 <code className="font-mono">assets/</code>{" "}
            并内联展示；其他文件以标准 Markdown 链接保存并同步至多端。
          </p>
        </div>
      )}

      {/* Mode 2: Photo Confirmation & Document Enhancement Sheet */}
      {mode === "photo-confirm" && photoCandidate && (
        <div
          className={`docrun-popover flex max-h-[90vh] w-full flex-col border border-slate-700/80 shadow-2xl ${
            isCompact
              ? "rounded-t-2xl px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3"
              : "max-w-lg rounded-2xl p-4"
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          {isCompact && (
            <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-slate-600/60" />
          )}
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Camera className="h-4 w-4 text-sky-400" />
              <span>确认插入照片</span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className={`rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 ${animClass}`}
              title="取消"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Preview area */}
          <div className="relative mb-3 flex max-h-[38vh] min-h-[160px] items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-slate-950/70">
            <img
              src={
                qualityMode === "document" && enhancedPreview
                  ? enhancedPreview
                  : photoCandidate.previewDataUrl
              }
              alt="拍摄预览"
              className="max-h-[38vh] w-auto max-w-full object-contain"
            />
            {enhancing && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-950/60 text-xs text-slate-100">
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                正在进行文档白底增强...
              </div>
            )}
          </div>

          {/* Quality / Enhancement selector */}
          <div className="mb-3 grid grid-cols-3 gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => setQualityMode("standard")}
              className={`flex flex-col items-start rounded-xl border px-2.5 py-2 text-left ${animClass} ${
                qualityMode === "standard"
                  ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                  : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"
              }`}
            >
              <span className="flex items-center gap-1 text-xs font-medium">
                标准压缩
                {qualityMode === "standard" && (
                  <Check className="h-3 w-3 text-sky-400" />
                )}
              </span>
              <span className="mt-0.5 text-[10px] text-slate-400">
                {formatAttachmentSize(photoCandidate.stdSizeBytes)}
                {photoCandidate.stdWidth
                  ? ` · ${photoCandidate.stdWidth}px`
                  : ""}
              </span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => setQualityMode("original")}
              className={`flex flex-col items-start rounded-xl border px-2.5 py-2 text-left ${animClass} ${
                qualityMode === "original"
                  ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                  : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"
              }`}
            >
              <span className="flex items-center gap-1 text-xs font-medium">
                保留原图
                {qualityMode === "original" && (
                  <Check className="h-3 w-3 text-sky-400" />
                )}
              </span>
              <span className="mt-0.5 text-[10px] text-slate-400">
                {formatAttachmentSize(photoCandidate.origSizeBytes)}
                {photoCandidate.origWidth
                  ? ` · ${photoCandidate.origWidth}px`
                  : ""}
              </span>
            </button>

            <button
              type="button"
              disabled={busy || enhancing}
              onClick={() => void handleSelectDocumentEnhance()}
              className={`flex flex-col items-start rounded-xl border px-2.5 py-2 text-left ${animClass} ${
                qualityMode === "document"
                  ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-200"
                  : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"
              }`}
            >
              <span className="flex items-center gap-1 text-xs font-medium">
                <Sparkles className="h-3 w-3 text-emerald-400" />
                文档增强
              </span>
              <span className="mt-0.5 text-[10px] text-slate-400">
                {enhancedSizeBytes != null
                  ? formatAttachmentSize(enhancedSizeBytes)
                  : "白底黑字提亮"}
              </span>
            </button>
          </div>

          {/* Optional alt / caption */}
          <div className="mb-3">
            <input
              type="text"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="图片说明（可选，如：会议白板 / 书页摘录）"
              className="w-full rounded-xl border border-slate-700/80 bg-slate-900/70 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500/60"
            />
          </div>

          {/* Footer buttons */}
          <div className="flex items-center gap-2">
            {photoCandidate.source === "camera" && (
              <button
                type="button"
                disabled={busy}
                onClick={onRetakePhoto}
                className={`inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50 ${animClass}`}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                重拍
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className={`ml-auto rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50 ${animClass}`}
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy || enhancing}
              onClick={() =>
                onConfirmPhoto({
                  mode: qualityMode,
                  caption: caption.trim(),
                  enhancedBase64:
                    qualityMode === "document"
                      ? enhancedBase64 ?? undefined
                      : undefined,
                })
              }
              className={`inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 ${animClass}`}
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              <span>插入笔记</span>
            </button>
          </div>
        </div>
      )}

      {/* Mode 3: Large Attachment (>20MB) Sync Warning */}
      {mode === "large-warning" && (
        <div
          className={`docrun-popover w-full border border-amber-500/40 shadow-2xl ${
            isCompact
              ? "rounded-t-2xl px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3"
              : "max-w-md rounded-2xl p-4"
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>附件体积较大（超过 20 MB）</span>
          </div>
          <p className="mb-3 text-xs leading-relaxed text-slate-300">
            以下文件将保存到知识库 <code className="font-mono">assets/</code>{" "}
            目录并随云同步 / Git 备份上传，较大文件可能会拖慢同步速度：
          </p>
          <div className="mb-4 max-h-36 space-y-1.5 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/60 p-2.5">
            {largeWarningItems.map((it, idx) => (
              <div
                key={`${it.fileName}-${idx}`}
                className="flex items-center justify-between gap-2 text-xs"
              >
                <span className="truncate text-slate-200">{it.fileName}</span>
                <span className="shrink-0 font-mono text-[11px] text-amber-300">
                  {formatAttachmentSize(it.sizeBytes)}
                </span>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className={`rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 ${animClass}`}
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onConfirmLargeFiles}
              className={`inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 ${animClass}`}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>仍然添加</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
