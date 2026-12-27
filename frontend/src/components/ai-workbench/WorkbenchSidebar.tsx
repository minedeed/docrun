import { memo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Folder,
  FolderGit2,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Loader2,
  MessageSquarePlus,
  Pencil,
  PictureInPicture2,
  Pin,
  Plus,
  Columns2,
  Server,
  Settings2,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import ContextMenu, {
  type ContextMenuItem,
  type ContextMenuState,
} from "../ContextMenu";
import type {
  AgentProviderInfo,
  AgentProviderKind,
  CliQuotaSnapshot,
  WorkbenchThreadStatus,
} from "../../lib/ipc";
import {
  SidebarCliQuotaCard,
  SidebarCliQuotaMinimizedPill,
} from "./CliQuotaBadge";
import CreateFolderModal from "./CreateFolderModal";
import { DefaultOutputDirSettingRow } from "./CreateProjectModal";
import {
  countProjectsInFolderSubtree,
  formatProjectLocation,
  formatRemoteSshLabel,
  isDescendantFolder,
  type AiFolder,
  type AiProject,
  type AiThread,
} from "../../lib/aiWorkbenchHelpers";

interface WorkbenchSidebarProps {
  folders: AiFolder[];
  projects: AiProject[];
  threads: AiThread[];
  activeProjectId: string | null;
  activeThreadId: string | null;
  providers: AgentProviderInfo[];
  defaultProvider: AgentProviderKind;
  customAcpBinary: string;
  defaultProjectOutputDir: string;
  cliQuota?: CliQuotaSnapshot | null;
  cliQuotaLoading?: boolean;
  activeModelName?: string | null;
  onRefreshCliQuota?: () => void;
  threadRuntime: Record<
    string,
    {
      status?: WorkbenchThreadStatus;
      streaming?: boolean;
      pendingPermCount?: number;
      unread?: boolean;
    }
  >;
  onCreateProject: (folderId?: string | null) => void;
  onAddProject: (folderId?: string | null) => void;
  onAddRemoteProject: (folderId?: string | null) => void;
  onEditRemoteProject?: (project: AiProject) => void;
  onCreateFolder: (parentId: string | null, name: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onToggleFolderCollapsed: (folderId: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onMoveFolder: (folderId: string, targetParentId: string | null) => void;
  onMoveProject: (projectId: string, targetFolderId: string | null) => void;
  onSetAllCollapsed?: (collapsed: boolean) => void;
  onToggleProjectCollapsed: (projectId: string) => void;
  onRemoveProject: (projectId: string) => void;
  onCreateThread: (projectId: string, useWorktree: boolean) => void;
  onSelectThread: (projectId: string, threadId: string) => void;
  onOpenThreadInSplitRight?: (projectId: string, threadId: string) => void;
  onOpenThreadFloating?: (projectId: string, threadId: string) => void;
  onRenameThread: (threadId: string, newTitle: string) => void;
  onTogglePinThread: (threadId: string) => void;
  onDeleteThread: (threadId: string) => void;
  onChangeDefaultProvider: (provider: AgentProviderKind) => void;
  onChangeCustomAcpBinary: (binary: string) => void;
  onChangeDefaultProjectOutputDir: (dir: string) => void;
  onPickDefaultProjectOutputDir?: () => void;
}

type DragPayload =
  | { kind: "project"; id: string }
  | { kind: "folder"; id: string };

function WorkbenchSidebarImpl({
  folders,
  projects,
  threads,
  activeProjectId,
  activeThreadId,
  providers,
  defaultProvider,
  customAcpBinary,
  defaultProjectOutputDir,
  cliQuota,
  cliQuotaLoading,
  activeModelName,
  onRefreshCliQuota,
  threadRuntime,
  onCreateProject,
  onAddProject,
  onAddRemoteProject,
  onEditRemoteProject,
  onCreateFolder,
  onRenameFolder,
  onToggleFolderCollapsed,
  onDeleteFolder,
  onMoveFolder,
  onMoveProject,
  onSetAllCollapsed,
  onToggleProjectCollapsed,
  onRemoveProject,
  onCreateThread,
  onSelectThread,
  onOpenThreadInSplitRight,
  onOpenThreadFloating,
  onRenameThread,
  onTogglePinThread,
  onDeleteThread,
  onChangeDefaultProvider,
  onChangeCustomAcpBinary,
  onChangeDefaultProjectOutputDir,
  onPickDefaultProjectOutputDir,
}: WorkbenchSidebarProps) {
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState("");
  const [createFolderModal, setCreateFolderModal] = useState<{
    open: boolean;
    parentId: string | null;
  }>({ open: false, parentId: null });
  const [dragPayload, setDragPayload] = useState<DragPayload | null>(null);
  const [dropTarget, setDropTarget] = useState<string | "root" | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [showProviderConfig, setShowProviderConfig] = useState(false);
  const [showQuotaDetails, setShowQuotaDetails] = useState(false);
  const [quotaMinimized, setQuotaMinimized] = useState<boolean>(() => {
    try {
      return (
        window.localStorage.getItem("docrun.aiWorkbench.cliQuotaMinimized.v1") ===
        "1"
      );
    } catch {
      return false;
    }
  });
  const setQuotaMinimizedPersisted = (minimized: boolean) => {
    setQuotaMinimized(minimized);
    if (minimized) setShowQuotaDetails(false);
    try {
      window.localStorage.setItem(
        "docrun.aiWorkbench.cliQuotaMinimized.v1",
        minimized ? "1" : "0"
      );
    } catch {
      // ignore storage errors
    }
  };
  const [collapsedBranchThreadIds, setCollapsedBranchThreadIds] = useState<
    Record<string, boolean>
  >({});

  const openCreateFolderModal = (parentId: string | null) => {
    setCreateFolderModal({ open: true, parentId });
  };

  const openRootContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const items: ContextMenuItem[] = [
      {
        id: "create-root-project",
        label: "新建本地项目…",
        icon: <Plus className="h-3.5 w-3.5 text-sky-400" />,
        onClick: () => onCreateProject(null),
      },
      {
        id: "add-root-project",
        label: "打开已有本地项目…",
        icon: <FolderOpen className="h-3.5 w-3.5 text-sky-300" />,
        onClick: () => onAddProject(null),
      },
      {
        id: "add-root-remote-project",
        label: "连接 SSH 远程项目…",
        icon: <Server className="h-3.5 w-3.5 text-emerald-400" />,
        onClick: () => onAddRemoteProject(null),
      },
      {
        id: "new-root-folder",
        label: "新建分组目录…",
        icon: <FolderPlus className="h-3.5 w-3.5 text-amber-400" />,
        dividerAfter: Boolean(onSetAllCollapsed && (folders.length > 0 || projects.length > 0)),
        onClick: () => openCreateFolderModal(null),
      },
    ];
    if (onSetAllCollapsed && (folders.length > 0 || projects.length > 0)) {
      items.push(
        {
          id: "expand-all",
          label: "全部展开",
          icon: <ChevronDown className="h-3.5 w-3.5" />,
          onClick: () => onSetAllCollapsed(false),
        },
        {
          id: "collapse-all",
          label: "全部折叠",
          icon: <ChevronRight className="h-3.5 w-3.5" />,
          onClick: () => onSetAllCollapsed(true),
        }
      );
    }
    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const openFolderContextMenu = (e: React.MouseEvent, folder: AiFolder) => {
    e.preventDefault();
    e.stopPropagation();
    const validTargets = folders.filter(
      (f) => f.id !== folder.id && !isDescendantFolder(folders, f.id, folder.id)
    );
    const moveChildren: ContextMenuItem[] = [
      {
        id: "move-folder-root",
        label: "根目录",
        disabled: !folder.parentId,
        icon: <FolderOpen className="h-3.5 w-3.5" />,
        onClick: () => onMoveFolder(folder.id, null),
      },
      ...validTargets.map((target) => ({
        id: `move-folder-${target.id}`,
        label: target.name,
        disabled: folder.parentId === target.id,
        icon: <Folder className="h-3.5 w-3.5 text-amber-400" />,
        onClick: () => onMoveFolder(folder.id, target.id),
      })),
    ];

    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          id: "create-project-in-folder",
          label: "在此分组下新建项目…",
          icon: <Plus className="h-3.5 w-3.5 text-sky-400" />,
          onClick: () => {
            if (folder.collapsed) onToggleFolderCollapsed(folder.id);
            onCreateProject(folder.id);
          },
        },
        {
          id: "add-project-in-folder",
          label: "打开已有项目到此目录…",
          icon: <FolderOpen className="h-3.5 w-3.5 text-sky-300" />,
          onClick: () => {
            if (folder.collapsed) onToggleFolderCollapsed(folder.id);
            onAddProject(folder.id);
          },
        },
        {
          id: "new-subfolder",
          label: "新建子目录…",
          icon: <FolderPlus className="h-3.5 w-3.5 text-amber-400" />,
          onClick: () => openCreateFolderModal(folder.id),
        },
        {
          id: "add-remote-project-in-folder",
          label: "连接 SSH 远程项目到此目录…",
          icon: <Server className="h-3.5 w-3.5 text-emerald-400" />,
          dividerAfter: true,
          onClick: () => {
            if (folder.collapsed) onToggleFolderCollapsed(folder.id);
            onAddRemoteProject(folder.id);
          },
        },
        {
          id: "rename-folder",
          label: "重命名目录",
          icon: <Pencil className="h-3.5 w-3.5" />,
          onClick: () => {
            setEditingFolderId(folder.id);
            setEditingFolderName(folder.name);
          },
        },
        {
          id: "move-folder",
          label: "移动到目录",
          icon: <FolderInput className="h-3.5 w-3.5" />,
          children: moveChildren,
          dividerAfter: true,
        },
        {
          id: "delete-folder",
          label: "删除目录（保留子项）",
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          onClick: () => onDeleteFolder(folder.id),
        },
      ],
    });
  };

  const openProjectContextMenu = (e: React.MouseEvent, project: AiProject) => {
    e.preventDefault();
    e.stopPropagation();
    const moveChildren: ContextMenuItem[] = [
      {
        id: "move-proj-root",
        label: "根目录",
        disabled: !project.folderId,
        icon: <FolderOpen className="h-3.5 w-3.5" />,
        onClick: () => onMoveProject(project.id, null),
      },
      ...folders.map((target) => ({
        id: `move-proj-${target.id}`,
        label: target.name,
        disabled: project.folderId === target.id,
        icon: <Folder className="h-3.5 w-3.5 text-amber-400" />,
        onClick: () => onMoveProject(project.id, target.id),
      })),
    ];

    const items: ContextMenuItem[] = [
      {
        id: "new-thread",
        label: "新建对话线程",
        icon: <MessageSquarePlus className="h-3.5 w-3.5 text-sky-400" />,
        onClick: () => onCreateThread(project.id, false),
      },
    ];
    if (project.isGitRepo) {
      items.push({
        id: "new-worktree-thread",
        label: "新建 Git Worktree 隔离线程",
        icon: <GitBranch className="h-3.5 w-3.5 text-emerald-400" />,
        dividerAfter: true,
        onClick: () => onCreateThread(project.id, true),
      });
    } else {
      items[0].dividerAfter = true;
    }

    if (project.remote && onEditRemoteProject) {
      items.push({
        id: "edit-remote-ssh",
        label: "编辑 SSH 连接设置…",
        icon: <Server className="h-3.5 w-3.5 text-emerald-400" />,
        onClick: () => onEditRemoteProject(project),
      });
    }

    items.push(
      {
        id: "move-project",
        label: "移动到目录",
        icon: <FolderInput className="h-3.5 w-3.5" />,
        children: moveChildren,
      },
      {
        id: "copy-project-path",
        label: project.remote ? "复制远程项目路径" : "复制项目路径",
        icon: <Copy className="h-3.5 w-3.5" />,
        dividerAfter: true,
        onClick: () => {
          void navigator.clipboard
            .writeText(formatProjectLocation(project))
            .catch(() => {});
        },
      },
      {
        id: "remove-project",
        label: "从工作台移除项目",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        onClick: () => onRemoveProject(project.id),
      }
    );

    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const openThreadContextMenu = (
    e: React.MouseEvent,
    project: AiProject,
    thread: AiThread
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const items: ContextMenuItem[] = [
      {
        id: "new-sibling-thread",
        label: "新建对话线程",
        icon: <MessageSquarePlus className="h-3.5 w-3.5 text-sky-400" />,
        onClick: () => onCreateThread(project.id, false),
      },
    ];
    if (project.isGitRepo) {
      items.push({
        id: "new-sibling-wt",
        label: "新建 Worktree 隔离线程",
        icon: <GitBranch className="h-3.5 w-3.5 text-emerald-400" />,
        dividerAfter: true,
        onClick: () => onCreateThread(project.id, true),
      });
    } else {
      items[0].dividerAfter = true;
    }
    items.push(
      ...(onOpenThreadInSplitRight
        ? [
            {
              id: "open-thread-split-right",
              label: "在右侧分屏打开",
              icon: <Columns2 className="h-3.5 w-3.5 text-sky-400" />,
              onClick: () => onOpenThreadInSplitRight(project.id, thread.id),
            },
          ]
        : []),
      ...(onOpenThreadFloating
        ? [
            {
              id: "open-thread-floating",
              label: "弹出为悬浮聊天窗",
              icon: <PictureInPicture2 className="h-3.5 w-3.5 text-sky-400" />,
              dividerAfter: true,
              onClick: () => onOpenThreadFloating(project.id, thread.id),
            },
          ]
        : []),
      {
        id: "toggle-pin-thread",
        label: thread.pinned ? "取消置顶" : "置顶线程",
        icon: <Pin className="h-3.5 w-3.5 text-amber-400" />,
        onClick: () => onTogglePinThread(thread.id),
      },
      {
        id: "rename-thread",
        label: "重命名线程",
        icon: <Pencil className="h-3.5 w-3.5" />,
        dividerAfter: true,
        onClick: () => {
          setEditingThreadId(thread.id);
          setEditingTitle(thread.title);
        },
      },
      {
        id: "delete-thread",
        label: "删除线程",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        onClick: () => onDeleteThread(thread.id),
      }
    );
    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const currentProviderInfo = providers.find((p) => p.id === defaultProvider);

  const commitThreadRename = () => {
    if (editingThreadId && editingTitle.trim()) {
      onRenameThread(editingThreadId, editingTitle.trim());
    }
    setEditingThreadId(null);
    setEditingTitle("");
  };

  const commitFolderRename = () => {
    if (editingFolderId && editingFolderName.trim()) {
      onRenameFolder(editingFolderId, editingFolderName.trim());
    }
    setEditingFolderId(null);
    setEditingFolderName("");
  };

  const handleDropOnTarget = (targetFolderId: string | null) => {
    if (!dragPayload) return;
    if (dragPayload.kind === "project") {
      onMoveProject(dragPayload.id, targetFolderId);
    } else if (dragPayload.kind === "folder") {
      onMoveFolder(dragPayload.id, targetFolderId);
    }
    setDragPayload(null);
    setDropTarget(null);
  };

  const renderProjectNode = (project: AiProject) => {
    const projectThreads = threads
      .filter((t) => t.projectId === project.id)
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) {
          return a.pinned ? -1 : 1;
        }
        return b.updatedAt - a.updatedAt;
      });
    const isSelectedProject = activeProjectId === project.id;

    return (
      <div key={project.id} className="space-y-0.5">
        {/* Project Header Row (draggable into any folder, right-click for actions) */}
        <div
          draggable
          onContextMenu={(e) => openProjectContextMenu(e, project)}
          onDragStart={(e) => {
            e.stopPropagation();
            setDragPayload({ kind: "project", id: project.id });
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => {
            setDragPayload(null);
            setDropTarget(null);
          }}
          className={`group flex items-center gap-1 rounded-lg px-1.5 py-1 transition ${
            isSelectedProject
              ? "bg-slate-800/75 text-slate-100"
              : "text-slate-300 hover:bg-slate-800/45"
          }`}
        >
          <button
            type="button"
            onClick={() => onToggleProjectCollapsed(project.id)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            title={`${formatProjectLocation(project)}（可拖动归类到任意目录）`}
          >
            {project.collapsed ? (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            )}
            {project.remote ? (
              <Server className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : project.isGitRepo ? (
              <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            ) : (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            )}
            <span className="truncate text-xs font-semibold">
              {project.name}
            </span>
            {project.remote && (
              <span
                className="shrink-0 rounded bg-emerald-500/15 px-1 py-0.5 font-mono text-[9px] leading-none text-emerald-300"
                title={`SSH 主机：${formatRemoteSshLabel(project.remote)}`}
              >
                SSH
              </span>
            )}
            {project.branch && (
              <span className="hidden shrink-0 items-center gap-0.5 rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-[9.5px] text-slate-400 xl:inline-flex">
                <GitBranch className="h-2.5 w-2.5" />
                <span className="max-w-[58px] truncate">{project.branch}</span>
              </span>
            )}
          </button>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => onCreateThread(project.id, false)}
              className="rounded p-1 text-slate-400 transition hover:bg-slate-700/80 hover:text-sky-300"
              title={
                project.remote
                  ? "在该 SSH 远程目录新建线程"
                  : "在该项目本地目录新建线程"
              }
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
            </button>
            {project.isGitRepo && (
              <button
                type="button"
                onClick={() => onCreateThread(project.id, true)}
                className="rounded p-1 text-slate-400 transition hover:bg-slate-700/80 hover:text-emerald-300"
                title="创建 Git Worktree 隔离线程（独立分支并行修改，不污染主工作区）"
              >
                <GitBranch className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => onRemoveProject(project.id)}
              className="rounded p-1 text-slate-500 opacity-0 transition hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100"
              title="从工作台列表移除此项目（不会删除本地磁盘文件）"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Threads under project (recursive split-branch directory tree) */}
        {!project.collapsed && (() => {
          const idSet = new Set(projectThreads.map((t) => t.id));
          const childrenByParent = new Map<string, AiThread[]>();
          const rootThreads: AiThread[] = [];
          for (const t of projectThreads) {
            const pid =
              t.forkedFromThreadId &&
              t.forkedFromThreadId !== t.id &&
              idSet.has(t.forkedFromThreadId)
                ? t.forkedFromThreadId
                : null;
            if (pid) {
              const list = childrenByParent.get(pid) ?? [];
              list.push(t);
              childrenByParent.set(pid, list);
            } else {
              rootThreads.push(t);
            }
          }

          const MAX_BRANCH_INDENT_DEPTH = 3;

          const renderThreadTreeNode = (
            thread: AiThread,
            branchDepth: number,
            visited: Set<string>
          ): React.ReactNode => {
            if (visited.has(thread.id)) return null;
            const nextVisited = new Set(visited);
            nextVisited.add(thread.id);

            const rt = threadRuntime[thread.id];
            const isActive = activeThreadId === thread.id;
            const isStreaming = Boolean(rt?.streaming);
            const isConnected = Boolean(rt?.status?.connected);
            const pendingPerms = rt?.pendingPermCount ?? 0;
            const isUnread = Boolean(rt?.unread) && !isActive;

            const childBranches = childrenByParent.get(thread.id) ?? [];
            const hasBranches = childBranches.length > 0;
            const isExpanded = !collapsedBranchThreadIds[thread.id];

            return (
              <div key={thread.id} className="space-y-0.5">
                <div
                  onClick={() => onSelectThread(project.id, thread.id)}
                  onContextMenu={(e) =>
                    openThreadContextMenu(e, project, thread)
                  }
                  className={`group relative flex cursor-pointer items-start gap-1.5 rounded-lg border px-1.5 py-1.5 transition ${
                    isActive
                      ? "border-sky-500/45 bg-sky-500/15 text-slate-100"
                      : "border-transparent text-slate-300 hover:border-slate-800 hover:bg-slate-800/50"
                  }`}
                >
                  {/* Expand/Collapse Chevron for Forked Split Branches */}
                  {hasBranches ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCollapsedBranchThreadIds((prev) => ({
                          ...prev,
                          [thread.id]: !prev[thread.id],
                        }));
                      }}
                      className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-slate-500 transition hover:bg-slate-700/70 hover:text-slate-200"
                      title={
                        isExpanded
                          ? "收起子分支目录"
                          : `展开 ${childBranches.length} 个拆分分支`
                      }
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-3 w-3" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                    </button>
                  ) : null}

                  {/* Status Indicator */}
                  <div className="mt-1 flex h-2.5 w-2.5 shrink-0 items-center justify-center">
                    {pendingPerms > 0 ? (
                      <ShieldAlert
                        className="h-3 w-3 animate-pulse text-amber-400"
                        aria-label="等待审批"
                      />
                    ) : isStreaming ? (
                      <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
                    ) : isUnread ? (
                      <span className="h-2 w-2 rounded-full bg-emerald-400" />
                    ) : isConnected ? (
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-emerald-400/75"
                        title="CLI 会话已就绪"
                      />
                    ) : (
                      <span className="h-1.5 w-1.5 rounded-full bg-slate-600" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    {editingThreadId === thread.id ? (
                      <input
                        type="text"
                        autoFocus
                        value={editingTitle}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onBlur={commitThreadRename}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === "Enter") commitThreadRename();
                          if (e.key === "Escape") {
                            setEditingThreadId(null);
                            setEditingTitle("");
                          }
                        }}
                        className="w-full rounded border border-sky-500/60 bg-slate-950 px-1.5 py-0.5 text-xs text-slate-100 focus:outline-none"
                      />
                    ) : (
                      <div className="flex min-w-0 items-center gap-1">
                        {thread.pinned && (
                          <Pin className="h-2.5 w-2.5 shrink-0 text-amber-400" />
                        )}
                        {thread.forkedFromThreadId && (
                          <GitBranch
                            className="h-2.5 w-2.5 shrink-0 text-sky-400"
                            aria-label="窗口拆分分支"
                          />
                        )}
                        {branchDepth > MAX_BRANCH_INDENT_DEPTH && (
                          <span
                            className="shrink-0 whitespace-nowrap rounded bg-sky-500/12 px-1 font-mono text-[9px] leading-tight text-sky-400"
                            title={`第 ${branchDepth} 级拆分分支`}
                          >
                            L{branchDepth}
                          </span>
                        )}
                        <span
                          className="min-w-0 truncate text-xs font-medium"
                          title={thread.title}
                        >
                          {thread.title}
                        </span>
                      </div>
                    )}

                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10px] leading-tight text-slate-500">
                      {thread.worktree ? (
                        <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                          <span
                            className="inline-flex min-w-0 max-w-[112px] items-center gap-0.5 truncate rounded bg-emerald-500/15 px-1 font-mono text-[9.5px] text-emerald-300"
                            title={`Worktree 分支：${thread.worktree.branch}`}
                          >
                            <GitBranch className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">
                              {thread.worktree.branch.replace(/^docrun\//, "")}
                            </span>
                          </span>
                          <span className="shrink-0 whitespace-nowrap">
                            · {thread.turns.length} 条
                          </span>
                        </span>
                      ) : (
                        <span className="shrink-0 whitespace-nowrap">
                          {project.remote ? "SSH" : "本地"} · {thread.turns.length} 条
                        </span>
                      )}
                      {hasBranches && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCollapsedBranchThreadIds((prev) => ({
                              ...prev,
                              [thread.id]: !prev[thread.id],
                            }));
                          }}
                          className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded bg-sky-500/12 px-1 py-0.5 text-[9.5px] leading-none font-medium text-sky-300 transition hover:bg-sky-500/20"
                          title="点击展开/收起拆分出的分支窗口"
                        >
                          <GitBranch className="h-2.5 w-2.5 shrink-0" />
                          <span>{childBranches.length} 分支</span>
                        </button>
                      )}
                      {pendingPerms > 0 && (
                        <span className="shrink-0 whitespace-nowrap rounded bg-amber-500/20 px-1 py-0.5 text-[9.5px] leading-none font-medium text-amber-300">
                          待审批 {pendingPerms}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Hover Actions (floating overlay so hidden controls never steal row width) */}
                  {editingThreadId !== thread.id && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="pointer-events-none absolute top-1 right-1 z-10 flex items-center gap-0.5 rounded-md border border-slate-700/70 bg-slate-900/95 p-0.5 opacity-0 shadow-sm backdrop-blur-xs transition group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
                    >
                      <button
                        type="button"
                        onClick={() => onTogglePinThread(thread.id)}
                        className={`rounded p-1 hover:bg-slate-700/80 ${
                          thread.pinned
                            ? "text-amber-400"
                            : "text-slate-400 hover:text-slate-100"
                        }`}
                        title={thread.pinned ? "取消置顶" : "置顶线程"}
                      >
                        <Pin className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingThreadId(thread.id);
                          setEditingTitle(thread.title);
                        }}
                        className="rounded p-1 text-slate-400 hover:bg-slate-700/80 hover:text-slate-100"
                        title="重命名"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteThread(thread.id)}
                        className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                        title="删除线程"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Recursively Nested Child Split Branches (capped visual indentation) */}
                {hasBranches && isExpanded && (
                  <div
                    className={
                      branchDepth < MAX_BRANCH_INDENT_DEPTH
                        ? "docrun-ai-expand ml-1.5 space-y-0.5 border-l border-slate-800/75 pl-1.5 pt-0.5"
                        : "docrun-ai-expand space-y-0.5 pt-0.5"
                    }
                  >
                    {childBranches.map((child) =>
                      renderThreadTreeNode(child, branchDepth + 1, nextVisited)
                    )}
                  </div>
                )}
              </div>
            );
          };

          return (
            <div className="ml-1.5 space-y-0.5 border-l border-slate-800/70 pl-1.5">
              {projectThreads.length === 0 ? (
                <button
                  type="button"
                  onClick={() => onCreateThread(project.id, false)}
                  className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11px] text-slate-500 transition hover:bg-slate-800/40 hover:text-slate-300"
                >
                  <MessageSquarePlus className="h-3 w-3" />
                  <span>新建第一条对话线程…</span>
                </button>
              ) : (
                rootThreads.map((t) => renderThreadTreeNode(t, 0, new Set()))
              )}
            </div>
          );
        })()}
      </div>
    );
  };

  const renderFolderNode = (folder: AiFolder, depth: number) => {
    const childFolders = folders
      .filter((f) => f.parentId === folder.id)
      .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
    const childProjects = projects.filter((p) => p.folderId === folder.id);
    const totalProjects = countProjectsInFolderSubtree(
      folders,
      projects,
      folder.id
    );
    const isDropHere = dropTarget === folder.id;

    return (
      <div key={folder.id} className="space-y-1">
        <div
          draggable
          onContextMenu={(e) => openFolderContextMenu(e, folder)}
          onDragStart={(e) => {
            e.stopPropagation();
            setDragPayload({ kind: "folder", id: folder.id });
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => {
            setDragPayload(null);
            setDropTarget(null);
          }}
          onDragOver={(e) => {
            if (!dragPayload) return;
            e.preventDefault();
            e.stopPropagation();
            if (dropTarget !== folder.id) setDropTarget(folder.id);
          }}
          onDragLeave={(e) => {
            e.stopPropagation();
            if (dropTarget === folder.id) setDropTarget(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            handleDropOnTarget(folder.id);
          }}
          className={`group relative flex items-center gap-1 rounded-lg px-1.5 py-1 transition ${
            isDropHere
              ? "bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/70"
              : "text-slate-300 hover:bg-slate-800/50"
          }`}
        >
          <button
            type="button"
            onClick={() => onToggleFolderCollapsed(folder.id)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            title="点击展开/折叠，支持拖入项目或子目录"
          >
            {folder.collapsed ? (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            )}
            <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/90" />
            {editingFolderId === folder.id ? (
              <input
                type="text"
                autoFocus
                value={editingFolderName}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setEditingFolderName(e.target.value)}
                onBlur={commitFolderRename}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") commitFolderRename();
                  if (e.key === "Escape") {
                    setEditingFolderId(null);
                    setEditingFolderName("");
                  }
                }}
                className="w-full rounded border border-sky-500/60 bg-slate-950 px-1.5 py-0.5 text-xs text-slate-100 focus:outline-none"
              />
            ) : (
              <>
                <span className="truncate text-xs font-medium text-slate-200">
                  {folder.name}
                </span>
                {totalProjects > 0 && (
                  <span className="shrink-0 rounded bg-slate-900 px-1 font-mono text-[9.5px] text-slate-500">
                    {totalProjects}
                  </span>
                )}
              </>
            )}
          </button>

          {editingFolderId !== folder.id && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="pointer-events-none absolute top-1/2 right-1 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-md border border-slate-700/70 bg-slate-900/95 p-0.5 opacity-0 shadow-sm backdrop-blur-xs transition group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
            >
              <button
                type="button"
                onClick={() => openCreateFolderModal(folder.id)}
                className="rounded p-1 text-slate-400 hover:bg-slate-700/80 hover:text-amber-300"
                title="在此目录下新建子目录（支持无限嵌套）"
              >
                <FolderPlus className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (folder.collapsed) onToggleFolderCollapsed(folder.id);
                  onCreateProject(folder.id);
                }}
                className="rounded p-1 text-slate-400 hover:bg-slate-700/80 hover:text-sky-300"
                title="在此分组下新建本地项目"
              >
                <Plus className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (folder.collapsed) onToggleFolderCollapsed(folder.id);
                  onAddProject(folder.id);
                }}
                className="rounded p-1 text-slate-400 hover:bg-slate-700/80 hover:text-sky-300"
                title="打开已有本地项目到此目录"
              >
                <FolderOpen className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingFolderId(folder.id);
                  setEditingFolderName(folder.name);
                }}
                className="rounded p-1 text-slate-400 hover:bg-slate-700/80 hover:text-slate-100"
                title="重命名目录"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => onDeleteFolder(folder.id)}
                className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                title="删除此目录（子目录与项目将自动上移保留）"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        {/* Children (nested folders + projects, capped visual indentation) */}
        {!folder.collapsed && (
          <div
            className={
              depth < 3
                ? "ml-1.5 space-y-1 border-l border-slate-800/70 pl-1.5"
                : "space-y-1"
            }
          >
            {childFolders.map((cf) => renderFolderNode(cf, depth + 1))}
            {childProjects.map((cp) => renderProjectNode(cp))}
            {childFolders.length === 0 && childProjects.length === 0 && (
              <div className="px-2 py-1 text-[10.5px] text-slate-600">
                空目录（可新建子目录或拖入项目）
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const rootFolders = folders
    .filter((f) => !f.parentId)
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
  const rootProjects = projects.filter((p) => !p.folderId);

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-900/75 text-slate-200 select-none">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-slate-800/80 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/35">
            <Cpu className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-slate-100">
              工作区与线程
            </div>
            <div className="truncate text-[10px] text-slate-500">
              {projects.length} 项目 · {threads.length} 线程
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => openCreateFolderModal(null)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-700/80 bg-slate-800/70 text-slate-300 transition hover:border-amber-400/50 hover:bg-amber-500/15 hover:text-amber-200"
            title="新建根目录分组（支持无限嵌套子目录）"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onAddRemoteProject(null)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-700/80 bg-slate-800/70 text-slate-300 transition hover:border-emerald-400/50 hover:bg-emerald-500/15 hover:text-emerald-200"
            title="连接另一台 Linux 机器上的 SSH 远程项目"
          >
            <Server className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onAddProject(null)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-700/80 bg-slate-800/70 text-slate-300 transition hover:border-sky-400/50 hover:bg-sky-500/15 hover:text-sky-200"
            title="打开已有本地项目目录"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onCreateProject(null)}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-sky-500/45 bg-sky-500/15 px-2 text-[11px] font-medium text-sky-200 transition hover:border-sky-400/70 hover:bg-sky-500/25 hover:text-sky-100"
            title="在输出目录下新建本地项目"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建</span>
          </button>
        </div>
      </div>

      {/* Unlimited Nested Folder & Project Tree (right-click blank area to create) */}
      <div
        onContextMenu={openRootContextMenu}
        onDragOver={(e) => {
          if (!dragPayload) return;
          e.preventDefault();
          if (dropTarget !== "root") setDropTarget("root");
        }}
        onDragLeave={() => {
          if (dropTarget === "root") setDropTarget(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          handleDropOnTarget(null);
        }}
        className={`min-h-0 flex-1 overflow-y-auto px-2 py-2 transition ${
          dropTarget === "root" ? "bg-sky-500/5 ring-1 ring-inset ring-sky-500/35" : ""
        }`}
      >
        {rootFolders.length === 0 && rootProjects.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-950/35 px-4 py-8 text-center">
            <FolderGit2 className="mb-2 h-8 w-8 text-slate-600" />
            <div className="text-xs font-medium text-slate-300">
              尚未添加项目工作区
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              支持用多级子目录归类管理项目，为每个本地仓库开启多条并行 AI 线程。
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => onCreateProject(null)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-200 ring-1 ring-sky-500/40 transition hover:bg-sky-500/30"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建项目</span>
              </button>
              <button
                type="button"
                onClick={() => onAddProject(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-sky-400/50 hover:text-sky-200"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>打开已有项目</span>
              </button>
              <button
                type="button"
                onClick={() => onAddRemoteProject(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/12 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/20"
              >
                <Server className="h-3.5 w-3.5" />
                <span>SSH 远程项目</span>
              </button>
              <button
                type="button"
                onClick={() => openCreateFolderModal(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-amber-400/50 hover:text-amber-200"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                <span>新建分组目录</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            {rootFolders.map((folder) => renderFolderNode(folder, 0))}
            {rootProjects.map((project) => renderProjectNode(project))}
          </div>
        )}
      </div>

      {/* Footer: CLI Quota Usage + Provider Engine Selector */}
      <div className="shrink-0 border-t border-slate-800/80 bg-slate-950/55 px-3 py-2">
        {!quotaMinimized &&
          (cliQuota || cliQuotaLoading || onRefreshCliQuota) && (
            <SidebarCliQuotaCard
              quota={cliQuota ?? null}
              loading={cliQuotaLoading}
              activeModelName={activeModelName}
              expanded={showQuotaDetails}
              onToggleExpanded={() => setShowQuotaDetails((v) => !v)}
              onMinimize={() => setQuotaMinimizedPersisted(true)}
              onRefresh={onRefreshCliQuota}
            />
          )}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowProviderConfig((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1 text-left transition hover:bg-slate-800/60"
            title="展开或收起 CLI 引擎设置"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                currentProviderInfo?.available
                  ? "bg-emerald-400"
                  : "bg-amber-400"
              }`}
            />
            <span className="truncate text-[11px] font-medium text-slate-200">
              {currentProviderInfo?.name ?? "Antigravity CLI"}
            </span>
          </button>
          {quotaMinimized &&
            (cliQuota || cliQuotaLoading || onRefreshCliQuota) && (
              <SidebarCliQuotaMinimizedPill
                quota={cliQuota ?? null}
                loading={cliQuotaLoading}
                activeModelName={activeModelName}
                onRestore={() => setQuotaMinimizedPersisted(false)}
              />
            )}
          <button
            type="button"
            onClick={() => setShowProviderConfig((v) => !v)}
            className="shrink-0 rounded-md p-1 text-slate-400 transition hover:bg-slate-800/60 hover:text-slate-200"
            title="CLI 引擎设置"
            aria-label="CLI 引擎设置"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {showProviderConfig && (
          <div className="mt-2 space-y-2 rounded-lg border border-slate-800 bg-slate-900/90 p-2 text-[11px]">
            <div className="font-medium text-slate-400">CLI 引擎提供商</div>
            <div className="space-y-1">
              {providers.map((prov) => {
                const selected = prov.id === defaultProvider;
                return (
                  <button
                    key={prov.id}
                    type="button"
                    disabled={!prov.supported_now}
                    onClick={() => onChangeDefaultProvider(prov.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left transition ${
                      selected
                        ? "border-sky-500/50 bg-sky-500/15 text-sky-100"
                        : prov.supported_now
                          ? "border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-700"
                          : "cursor-not-allowed border-slate-800/60 bg-slate-950/30 text-slate-500 opacity-70"
                    }`}
                    title={prov.description}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{prov.name}</div>
                      <div className="truncate text-[10px] text-slate-500">
                        {prov.protocol}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] ${
                        !prov.supported_now
                          ? "bg-slate-800 text-slate-400"
                          : prov.available
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-amber-500/15 text-amber-300"
                      }`}
                    >
                      {!prov.supported_now
                        ? "预留"
                        : prov.available
                          ? "已就绪"
                          : "未检测"}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-1 pt-1">
              <label className="block text-[10px] text-slate-400">
                自定义 CLI 路径（可选，覆盖 `agy` 或自定义 ACP）
              </label>
              <input
                type="text"
                value={customAcpBinary}
                onChange={(e) => onChangeCustomAcpBinary(e.target.value)}
                placeholder="留空自动探测 PATH 中的 agy"
                className="w-full rounded border border-slate-700/80 bg-slate-950 px-2 py-1 font-mono text-[10.5px] text-slate-200 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
              />
            </div>

            <DefaultOutputDirSettingRow
              value={defaultProjectOutputDir}
              canBrowse={Boolean(onPickDefaultProjectOutputDir)}
              onChange={onChangeDefaultProjectOutputDir}
              onBrowse={onPickDefaultProjectOutputDir}
            />
          </div>
        )}
      </div>
      <ContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
      <CreateFolderModal
        open={createFolderModal.open}
        initialParentId={createFolderModal.parentId}
        folders={folders}
        onClose={() => setCreateFolderModal((prev) => ({ ...prev, open: false }))}
        onConfirm={(parentId, name) => onCreateFolder(parentId, name)}
      />
    </div>
  );
}

function areSidebarThreadsVisuallyEqual(
  prev: AiThread[],
  next: AiThread[]
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (a === b) continue;
    if (
      a.id !== b.id ||
      a.projectId !== b.projectId ||
      a.title !== b.title ||
      Boolean(a.pinned) !== Boolean(b.pinned) ||
      a.forkedFromThreadId !== b.forkedFromThreadId ||
      a.worktree?.branch !== b.worktree?.branch ||
      a.turns.length !== b.turns.length ||
      (a.queuedTasks?.length ?? 0) !== (b.queuedTasks?.length ?? 0) ||
      a.updatedAt !== b.updatedAt
    ) {
      return false;
    }
  }
  return true;
}

const WorkbenchSidebar = memo(WorkbenchSidebarImpl, (prev, next) => {
  return (
    prev.folders === next.folders &&
    prev.projects === next.projects &&
    prev.activeProjectId === next.activeProjectId &&
    prev.activeThreadId === next.activeThreadId &&
    prev.providers === next.providers &&
    prev.defaultProvider === next.defaultProvider &&
    prev.customAcpBinary === next.customAcpBinary &&
    prev.defaultProjectOutputDir === next.defaultProjectOutputDir &&
    prev.cliQuota === next.cliQuota &&
    prev.cliQuotaLoading === next.cliQuotaLoading &&
    prev.activeModelName === next.activeModelName &&
    prev.threadRuntime === next.threadRuntime &&
    areSidebarThreadsVisuallyEqual(prev.threads, next.threads)
  );
});

export default WorkbenchSidebar;
