/**
 * App-local encrypted credential store bridge.
 * On Tauri desktop & Android, persists secrets in Rust `docrun_secrets.v1.enc`
 * (AES-256-GCM, 0600 permissions) and scrubs plaintext copies from `localStorage`.
 */

import {
  isTauriRuntime,
  secureStoreGetAll,
  secureStoreSet,
} from "./ipc";

export const SECRET_KEYS = {
  WEBDAV_PASSWORD: "webdav_password",
  S3_SECRET_KEY: "s3_secret_access_key",
  BAIDU_SECRET_KEY: "baidu_secret_key",
  BAIDU_ACCESS_TOKEN: "baidu_access_token",
  BAIDU_REFRESH_TOKEN: "baidu_refresh_token",
  SYNC_E2EE_PASSPHRASE: "sync_e2ee_passphrase",
  AI_API_KEY: "ai_api_key",
} as const;

let cachedSecrets: Record<string, string> = {};
let hydrated = false;

export async function hydrateAndMigrateSecrets(): Promise<Record<string, string>> {
  if (!isTauriRuntime()) {
    hydrated = true;
    return cachedSecrets;
  }
  try {
    const existing = await secureStoreGetAll();
    cachedSecrets = { ...existing };

    // One-time migration of legacy plaintext secrets out of localStorage
    if (typeof localStorage !== "undefined") {
      // 1. WebDAV
      const wRaw = localStorage.getItem("docrun_webdav_config_v1");
      if (wRaw) {
        try {
          const parsed = JSON.parse(wRaw) as Record<string, unknown>;
          if (typeof parsed.password === "string" && parsed.password.trim()) {
            if (!cachedSecrets[SECRET_KEYS.WEBDAV_PASSWORD]) {
              await secureStoreSet(SECRET_KEYS.WEBDAV_PASSWORD, parsed.password);
              cachedSecrets[SECRET_KEYS.WEBDAV_PASSWORD] = parsed.password;
            }
            parsed.password = "";
            localStorage.setItem("docrun_webdav_config_v1", JSON.stringify(parsed));
          }
        } catch {
          // ignore
        }
      }

      // 2. S3
      const sRaw = localStorage.getItem("docrun_s3_backup_config_v1");
      if (sRaw) {
        try {
          const parsed = JSON.parse(sRaw) as Record<string, unknown>;
          if (
            typeof parsed.secret_access_key === "string" &&
            parsed.secret_access_key.trim()
          ) {
            if (!cachedSecrets[SECRET_KEYS.S3_SECRET_KEY]) {
              await secureStoreSet(
                SECRET_KEYS.S3_SECRET_KEY,
                parsed.secret_access_key
              );
              cachedSecrets[SECRET_KEYS.S3_SECRET_KEY] =
                parsed.secret_access_key;
            }
            parsed.secret_access_key = "";
            localStorage.setItem("docrun_s3_backup_config_v1", JSON.stringify(parsed));
          }
        } catch {
          // ignore
        }
      }

      // 3. Baidu Pan
      const bRaw = localStorage.getItem("docrun_baidu_pan_config_v1");
      if (bRaw) {
        try {
          const parsed = JSON.parse(bRaw) as Record<string, unknown>;
          let dirty = false;
          for (const [field, skey] of [
            ["secret_key", SECRET_KEYS.BAIDU_SECRET_KEY],
            ["access_token", SECRET_KEYS.BAIDU_ACCESS_TOKEN],
            ["refresh_token", SECRET_KEYS.BAIDU_REFRESH_TOKEN],
          ] as const) {
            const val = parsed[field];
            if (typeof val === "string" && val.trim()) {
              if (!cachedSecrets[skey]) {
                await secureStoreSet(skey, val);
                cachedSecrets[skey] = val;
              }
              parsed[field] = "";
              dirty = true;
            }
          }
          if (dirty) {
            localStorage.setItem("docrun_baidu_pan_config_v1", JSON.stringify(parsed));
          }
        } catch {
          // ignore
        }
      }
    }
    hydrated = true;
  } catch {
    // Fallback gracefully
  }
  return cachedSecrets;
}

export function getCachedSecret(key: string): string {
  return cachedSecrets[key] ?? "";
}

export function isSecretsHydrated(): boolean {
  return hydrated;
}

export async function saveSecret(key: string, value: string): Promise<void> {
  const clean = value.trim();
  if (clean) {
    cachedSecrets[key] = clean;
  } else {
    delete cachedSecrets[key];
  }
  if (isTauriRuntime()) {
    await secureStoreSet(key, clean || null);
  }
}
