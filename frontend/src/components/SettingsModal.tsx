import { useEffect, useState } from "react";
import {
  Archive,
  Cloud,
  Code2,
  Globe,
  Keyboard,
  Palette,
  RotateCcw,
  Settings,
  Sliders,
  X,
} from "lucide-react";
import type { ShortcutActionId } from "../lib/settings";
import { useDocRunStore } from "../store/docrunStore";
import AppearanceTab from "./settings/AppearanceTab";
import BackupTab from "./settings/BackupTab";
import EditorTab from "./settings/EditorTab";
import GeneralTab from "./settings/GeneralTab";
import KeymapsTab from "./settings/KeymapsTab";
import SandboxTab from "./settings/SandboxTab";
import type { SettingsTab } from "./settings/SettingsPrimitives";
import SyncTab from "./settings/SyncTab";
import { useSyncBackupState } from "./settings/useSyncBackupState";

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  autoScanOrphansNonce?: number;
  onClose: () => void;
  onBeforeSync?: () => Promise<void>;
  onTriggerCloudSync?: () => Promise<void>;
  onVaultRestored: () => Promise<void>;
  onOpenCompanion: () => void;
  onInspectToolchain?: (langId: string) => void;
  onShowToast: (msg: string) => void;
}

export default function SettingsModal({
  open,
  initialTab = "general",
  autoScanOrphansNonce = 0,
  onClose,
  onBeforeSync,
  onTriggerCloudSync,
  onVaultRestored,
  onOpenCompanion,
  onInspectToolchain,
  onShowToast,
}: SettingsModalProps) {
  const { settings, resetSettings } = useDocRunStore();

  const isEn = settings.language === "en";
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [recordingAction, setRecordingAction] =
    useState<ShortcutActionId | null>(null);

  const syncState = useSyncBackupState({
    open,
    tab,
    autoScanOrphansNonce,
    onBeforeSync,
    onTriggerCloudSync,
    onVaultRestored,
    onShowToast,
  });

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setRecordingAction(null);
    }
  }, [open, initialTab]);

  // Escape to close modal when not recording
  useEffect(() => {
    if (!open || recordingAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, recordingAction, onClose]);

  if (!open) return null;

  const navItems: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    {
      id: "general",
      label: isEn ? "General & Language" : "通用与语言",
      icon: <Globe className="h-3.5 w-3.5" />,
    },
    {
      id: "appearance",
      label: isEn ? "Appearance & Type" : "外观与排版",
      icon: <Palette className="h-3.5 w-3.5" />,
    },
    {
      id: "editor",
      label: isEn ? "Editor & Writing" : "编辑器与写作",
      icon: <Sliders className="h-3.5 w-3.5" />,
    },
    {
      id: "sync",
      label: isEn ? "Cloud Sync" : "云同步",
      icon: <Cloud className="h-3.5 w-3.5" />,
    },
    {
      id: "backup",
      label: isEn ? "Multi-Backup" : "多端备份",
      icon: <Archive className="h-3.5 w-3.5" />,
    },
    {
      id: "keymaps",
      label: isEn ? "Keybindings" : "快捷键自定义",
      icon: <Keyboard className="h-3.5 w-3.5" />,
    },
    {
      id: "sandbox",
      label: isEn ? "Sandbox & Reader" : "沙箱与阅读器",
      icon: <Code2 className="h-3.5 w-3.5" />,
    },
  ];

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 sm:h-[82vh] sm:max-h-[680px] sm:max-w-4xl sm:rounded-2xl sm:border sm:border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              {isEn ? "DocRun Settings" : "DocRun 偏好设置"}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                resetSettings();
                onShowToast(
                  isEn ? "Settings reset to defaults" : "已恢复全部默认设置"
                );
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 px-2 py-1 text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{isEn ? "Reset Defaults" : "恢复默认"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Nav (Desktop) / Horizontal Tabs (Mobile) + Right Content */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-800 bg-slate-900/50 p-2 sm:w-48 sm:flex-col sm:space-y-1 sm:overflow-x-visible sm:border-b-0 sm:border-r sm:p-2.5">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-left text-xs transition sm:w-full sm:gap-2 ${
                  tab === item.id
                    ? "bg-sky-500/20 font-medium text-sky-300"
                    : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
                }`}
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="min-w-0 flex-1 overflow-y-auto p-3.5 text-xs sm:p-5">
            {tab === "general" && (
              <GeneralTab
                isEn={isEn}
                onShowToast={onShowToast}
                onClose={onClose}
                onOpenCompanion={onOpenCompanion}
              />
            )}
            {tab === "appearance" && (
              <AppearanceTab isEn={isEn} onShowToast={onShowToast} />
            )}
            {tab === "editor" && <EditorTab isEn={isEn} />}
            {tab === "sync" && (
              <SyncTab
                isEn={isEn}
                syncState={syncState}
                setTab={setTab}
                onTriggerCloudSync={onTriggerCloudSync}
              />
            )}
            {tab === "backup" && (
              <BackupTab
                isEn={isEn}
                syncState={syncState}
                setTab={setTab}
                onClose={onClose}
                onOpenCompanion={onOpenCompanion}
              />
            )}
            {tab === "keymaps" && (
              <KeymapsTab
                open={open}
                isEn={isEn}
                recordingAction={recordingAction}
                setRecordingAction={setRecordingAction}
                onShowToast={onShowToast}
              />
            )}
            {tab === "sandbox" && (
              <SandboxTab
                isEn={isEn}
                onInspectToolchain={onInspectToolchain}
                onShowToast={onShowToast}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
