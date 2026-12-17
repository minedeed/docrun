import { create } from "zustand";
import type { AppStatus, RunnerInfo, VaultSnapshot } from "../lib/ipc";
import {
  applyTypographyToDocument,
  DEFAULT_APP_SETTINGS,
  DEFAULT_KEYBINDINGS,
  loadInitialSettings,
  persistSettings,
  type AppSettings,
} from "../lib/settings";
import { isAppTheme, isEinkEdition, type AppTheme } from "../lib/themes";

export type { AppTheme, AppSettings };

export interface CodeRunSnapshot {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  elapsedMs: number;
  language: string;
  updatedAt: number;
}

const THEME_STORAGE_KEY = "docrun_app_theme_v1";

function loadInitialTheme(): AppTheme {
  if (typeof localStorage === "undefined") {
    return isEinkEdition() ? "eink" : "dark";
  }
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  if (isAppTheme(saved)) {
    return saved;
  }
  return isEinkEdition() ? "eink" : "dark";
}

interface DocRunState {
  status: AppStatus | null;
  runners: RunnerInfo[];
  vault: VaultSnapshot | null;
  activeNotePath: string | null;
  /** Latest sandbox output keyed by `<language>::<trimmed code>` for export with output */
  codeOutputs: Record<string, CodeRunSnapshot>;
  /** Cross-block Notebook variable/table context sharing */
  notebookContextMode: boolean;
  /** Monotonic trigger to run all executable code blocks in the active note */
  runAllNonce: number;
  /** Global app UI theme */
  appTheme: AppTheme;
  /** Persistent user preferences (language, typography, editor, sync, backup, keymaps) */
  settings: AppSettings;
  setStatus: (status: AppStatus) => void;
  setRunners: (runners: RunnerInfo[]) => void;
  setVault: (vault: VaultSnapshot) => void;
  setActiveNotePath: (path: string | null) => void;
  setNotebookContextMode: (enabled: boolean) => void;
  triggerRunAll: () => void;
  setAppTheme: (theme: AppTheme) => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  resetSettings: () => void;
  recordCodeOutput: (
    language: string,
    code: string,
    snapshot: CodeRunSnapshot
  ) => void;
}

export function codeOutputKey(language: string, code: string): string {
  return `${language.trim().toLowerCase()}::${code.trim()}`;
}

const initialSettings = loadInitialSettings();
applyTypographyToDocument(initialSettings);

export const useDocRunStore = create<DocRunState>((set) => ({
  status: null,
  runners: [],
  vault: null,
  activeNotePath: null,
  codeOutputs: {},
  notebookContextMode: true,
  runAllNonce: 0,
  appTheme: loadInitialTheme(),
  settings: initialSettings,
  setStatus: (status) => set({ status }),
  setRunners: (runners) => set({ runners }),
  setVault: (vault) => set({ vault }),
  setActiveNotePath: (activeNotePath) => set({ activeNotePath }),
  setNotebookContextMode: (notebookContextMode) => set({ notebookContextMode }),
  triggerRunAll: () => set((s) => ({ runAllNonce: s.runAllNonce + 1 })),
  setAppTheme: (appTheme) => {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(THEME_STORAGE_KEY, appTheme);
    }
    set({ appTheme });
  },
  updateSettings: (patch) =>
    set((state) => {
      const next: AppSettings = {
        ...state.settings,
        ...patch,
        keybindings: patch.keybindings
          ? { ...state.settings.keybindings, ...patch.keybindings }
          : state.settings.keybindings,
      };
      persistSettings(next);
      applyTypographyToDocument(next);
      return { settings: next };
    }),
  resetSettings: () => {
    const next: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      keybindings: { ...DEFAULT_KEYBINDINGS },
    };
    persistSettings(next);
    applyTypographyToDocument(next);
    set({ settings: next });
  },
  recordCodeOutput: (language, code, snapshot) =>
    set((state) => ({
      codeOutputs: {
        ...state.codeOutputs,
        [codeOutputKey(language, code)]: snapshot,
      },
    })),
}));
