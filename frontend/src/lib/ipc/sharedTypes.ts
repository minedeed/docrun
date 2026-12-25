export interface SandboxCapability {
  platform: string;
  backend: string;
  available: boolean;
  fs_isolation: boolean;
  net_isolation: boolean;
  note?: string | null;
}

export interface AppStatus {
  app: string;
  version: string;
  homepage: string;
  sandbox: SandboxCapability;
}

export interface NoteEntry {
  rel_path: string;
  title: string;
  is_dir: boolean;
  children: NoteEntry[];
}

export interface VaultSnapshot {
  root: string;
  name: string;
  entries: NoteEntry[];
}

export interface WebviewFetchResult {
  status: "extracted" | "needs_verification";
  final_url: string;
  html: string;
  reason?: string | null;
}
