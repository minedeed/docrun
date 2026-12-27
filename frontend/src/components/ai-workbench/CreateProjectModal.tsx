import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  Check,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import {
  aiWbCreateProjectWorkspace,
  aiWbDefaultProjectsDir,
  type WorkspaceInfo,
} from "../../lib/ipc";
import {
  buildFolderTreeOptions,
  joinProjectOutputPath,
  validateNewProjectName,
  type AiFolder,
} from "../../lib/aiWorkbenchHelpers";

export interface CreateProjectConfirmPayload {
  info: WorkspaceInfo;
  outputDir: string;
  saveAsDefaultOutputDir: boolean;
  folderId: string | null;
}

interface CreateProjectModalProps {
  open: boolean;
  initialFolderId: string | null;
  folders: AiFolder[];
  defaultOutputDir: string;
  /** Desktop Tauri runtime allows picking the output directory via native OS dialog. */
  canBrowseDirectory: boolean;
  /** Optional subtitle hint (e.g. remote desktop host name on mobile). */
  hostHint?: string | null;
  onClose: () => void;
  onConfirm: (payload: CreateProjectConfirmPayload) => void;
}

export default function CreateProjectModal({
  open,
  initialFolderId,
  folders,
  defaultOutputDir,
  canBrowseDirectory,
  hostHint,
  onClose,
  onConfirm,
}: CreateProjectModalProps) {
  const [projectName, setProjectName] = useState("");
  const [outputDir, setOutputDir] = useState(defaultOutputDir);
  const [saveAsDefault, setSaveAsDefault] = useState(true);
  const [folderId, setFolderId] = useState<string | null>(initialFolderId);
  const [initGit, setInitGit] = useState(true);
  const [loadingDefaultDir, setLoadingDefaultDir] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const nameInputRef = useRef<HTMLInputElement>(null);
  const foldersRef = useRef(folders);
  foldersRef.current = folders;

  const folderOptions = useMemo(
    () => buildFolderTreeOptions(folders),
    [folders]
  );

  useEffect(() => {
    if (!open) return;
    setProjectName("");
    setErrorMsg(null);
    setSubmitting(false);
    setInitGit(true);
    setSaveAsDefault(true);

    const validInitialFolder =
      initialFolderId &&
      foldersRef.current.some((f) => f.id === initialFolderId)
        ? initialFolderId
        : null;
    setFolderId(validInitialFolder);

    const trimmedSaved = defaultOutputDir.trim();
    if (trimmedSaved) {
      setOutputDir(trimmedSaved);
      setLoadingDefaultDir(false);
    } else {
      setOutputDir("");
      setLoadingDefaultDir(true);
      let cancelled = false;
      void aiWbDefaultProjectsDir()
        .then((suggested) => {
          if (!cancelled && suggested.trim()) {
            setOutputDir((cur) => (cur.trim() ? cur : suggested.trim()));
          }
        })
        .catch(() => {
          // Ignore fallback errors; user can still pick or type directory manually
        })
        .finally(() => {
          if (!cancelled) setLoadingDefaultDir(false);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [open, initialFolderId, defaultOutputDir]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      nameInputRef.current?.focus();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, submitting, onClose]);

  const nameValidationError = useMemo(() => {
    if (!projectName.trim()) return null;
    return validateNewProjectName(projectName);
  }, [projectName]);

  const fullPathPreview = useMemo(
    () => joinProjectOutputPath(outputDir, projectName),
    [outputDir, projectName]
  );

  const canSubmit =
    !submitting &&
    Boolean(projectName.trim()) &&
    !validateNewProjectName(projectName) &&
    Boolean(outputDir.trim());

  const handleBrowseOutputDir = async () => {
    if (!canBrowseDirectory || submitting) return;
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        defaultPath: outputDir.trim() || undefined,
        title: "选择新项目输出目录",
      });
      if (typeof picked === "string" && picked.trim()) {
        setOutputDir(picked.trim());
        setErrorMsg(null);
      }
    } catch (err) {
      setErrorMsg(`打开目录选择器失败：${String(err)}`);
    }
  };

  const handleSubmit = async () => {
    const nameErr = validateNewProjectName(projectName);
    if (nameErr) {
      setErrorMsg(nameErr);
      return;
    }
    const cleanOutputDir = outputDir.trim();
    if (!cleanOutputDir) {
      setErrorMsg("请先设置或选择项目输出目录");
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const info = await aiWbCreateProjectWorkspace({
        parentDir: cleanOutputDir,
        projectName: projectName.trim(),
        initGit,
      });
      onConfirm({
        info,
        outputDir: cleanOutputDir,
        saveAsDefaultOutputDir: saveAsDefault,
        folderId,
      });
      onClose();
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const modal = (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-project-modal-title"
        className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900 text-slate-100 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/35">
              <FolderPlus className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="create-project-modal-title"
                className="truncate text-sm font-semibold text-slate-100"
              >
                新建项目
              </h2>
              <p className="truncate text-[11px] text-slate-400">
                {hostHint
                  ? `在电脑端（${hostHint}）输出目录下创建新项目文件夹`
                  : "在指定输出目录下创建新项目文件夹并立即开启 AI 线程"}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-4 overflow-y-auto px-4 py-4">
          {/* Project Name */}
          <div className="space-y-1.5">
            <label
              htmlFor="new-project-name-input"
              className="block text-xs font-medium text-slate-200"
            >
              项目名称
            </label>
            <input
              id="new-project-name-input"
              ref={nameInputRef}
              type="text"
              value={projectName}
              onChange={(e) => {
                setProjectName(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter" && canSubmit) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder="例如：my-webapp、rust-tool"
              className={`w-full rounded-xl border bg-slate-950/85 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none ${
                nameValidationError
                  ? "border-rose-500/70 focus:border-rose-400"
                  : "border-slate-700/80 focus:border-sky-500/70"
              }`}
            />
            {nameValidationError && (
              <div className="flex items-center gap-1.5 text-[11px] text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{nameValidationError}</span>
              </div>
            )}
          </div>

          {/* Output Directory */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="new-project-output-dir-input"
                className="text-xs font-medium text-slate-200"
              >
                输出目录（父目录）
              </label>
              {loadingDefaultDir && (
                <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-400">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  探测默认目录…
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                id="new-project-output-dir-input"
                type="text"
                value={outputDir}
                onChange={(e) => {
                  setOutputDir(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter" && canSubmit) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder="例如：~/projects 或 /home/user/projects"
                className="min-w-0 flex-1 rounded-xl border border-slate-700/80 bg-slate-950/85 px-3 py-2 font-mono text-[11.5px] text-slate-100 placeholder:text-slate-600 focus:border-sky-500/70 focus:outline-none"
              />
              {canBrowseDirectory && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleBrowseOutputDir()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-sky-500/50 hover:bg-sky-500/15 hover:text-sky-200 disabled:opacity-50"
                  title="选择输出目录"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                  <span>选择</span>
                </button>
              )}
            </div>

            <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px] text-slate-400 select-none">
              <input
                type="checkbox"
                checked={saveAsDefault}
                onChange={(e) => setSaveAsDefault(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-sky-500 focus:ring-sky-500/40"
              />
              <span>记住为默认输出目录（下次新建项目自动使用）</span>
            </label>
          </div>

          {/* Full Output Path Preview */}
          <div className="rounded-xl border border-slate-800/90 bg-slate-950/65 px-3 py-2">
            <div className="text-[10.5px] text-slate-500">将创建项目路径</div>
            <div className="mt-0.5 break-all font-mono text-[11.5px] text-sky-300">
              {fullPathPreview || "请填写项目名称和输出目录"}
            </div>
          </div>

          {/* Optional Folder Group */}
          {folderOptions.length > 0 && (
            <div className="space-y-1.5">
              <label
                htmlFor="new-project-folder-select"
                className="flex items-center gap-1.5 text-xs font-medium text-slate-200"
              >
                <Folder className="h-3.5 w-3.5 text-amber-400" />
                <span>归属侧边栏分组（可选）</span>
              </label>
              <select
                id="new-project-folder-select"
                value={folderId ?? ""}
                onChange={(e) => setFolderId(e.target.value || null)}
                className="w-full rounded-xl border border-slate-700/80 bg-slate-950/85 px-3 py-2 text-xs text-slate-200 focus:border-sky-500/70 focus:outline-none"
              >
                <option value="">根目录（不归属分组）</option>
                {folderOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.pathLabel}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Git init toggle */}
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-800/80 bg-slate-950/45 px-3 py-2.5 select-none">
            <input
              type="checkbox"
              checked={initGit}
              onChange={(e) => setInitGit(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-sky-500 focus:ring-sky-500/40"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                <GitBranch className="h-3.5 w-3.5 text-emerald-400" />
                <span>自动初始化 Git 仓库（git init）</span>
              </div>
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-slate-400">
                初始化后可直接在工作台查看变更 Diff、一键回滚与开启 Worktree 并行分支。
              </p>
            </div>
          </label>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span className="break-all leading-relaxed">{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-950/40 px-4 py-3">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-xl border border-slate-700/80 bg-slate-800/70 px-3.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>创建中…</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                <span>创建并打开</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(modal, document.body)
    : modal;
}

export function DefaultOutputDirSettingRow({
  value,
  canBrowse,
  onChange,
  onBrowse,
}: {
  value: string;
  canBrowse: boolean;
  onChange: (next: string) => void;
  onBrowse?: () => void;
}) {
  return (
    <div className="space-y-1 pt-1">
      <div className="flex items-center justify-between gap-1">
        <label className="block text-[10px] text-slate-400">
          新建项目默认输出目录
        </label>
        {value.trim() && (
          <span className="inline-flex items-center gap-0.5 text-[9.5px] text-emerald-400">
            <Check className="h-2.5 w-2.5" />
            已配置
          </span>
        )}
      </div>
      <div className="flex items-center gap-1">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="留空自动使用 ~/projects"
          className="min-w-0 flex-1 rounded border border-slate-700/80 bg-slate-950 px-2 py-1 font-mono text-[10.5px] text-slate-200 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
        />
        {canBrowse && onBrowse && (
          <button
            type="button"
            onClick={onBrowse}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700/80 bg-slate-800/80 px-2 py-1 text-[10.5px] text-slate-200 transition hover:border-sky-500/50 hover:text-sky-200"
            title="选择默认项目输出目录"
          >
            <FolderOpen className="h-3 w-3 text-sky-400" />
            <span>浏览</span>
          </button>
        )}
      </div>
    </div>
  );
}
