// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  applyTypographyToDocument,
  clampUiZoom,
  DEFAULT_APP_SETTINGS,
  DEFAULT_GITHUB_MIRROR_URL,
  loadInitialSettings,
  persistSettings,
  stepUiZoom,
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
} from "./settings";
import { translate } from "./i18n";

describe("Global UI Zoom & Mobile/Tablet CSS Scaling", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("style");
    document.documentElement.removeAttribute("data-css-zoom");
  });

  it("clamps and steps zoom within 75% - 200%", () => {
    expect(clampUiZoom(50)).toBe(UI_ZOOM_MIN);
    expect(clampUiZoom(125)).toBe(125);
    expect(clampUiZoom(250)).toBe(UI_ZOOM_MAX);
    expect(clampUiZoom(Number.NaN)).toBe(UI_ZOOM_DEFAULT);

    expect(stepUiZoom(100, 10)).toBe(110);
    expect(stepUiZoom(195, 10)).toBe(UI_ZOOM_MAX);
    expect(stepUiZoom(80, -10)).toBe(UI_ZOOM_MIN);
  });

  it("persists and loads zoomed settings up to 200%", () => {
    persistSettings({ ...DEFAULT_APP_SETTINGS, uiZoom: 180 });
    expect(loadInitialSettings().uiZoom).toBe(180);

    localStorage.setItem("docrun_app_settings_v1", JSON.stringify({ uiZoom: 300 }));
    expect(loadInitialSettings().uiZoom).toBe(200);
  });

  it("applies root rem zoom, data-css-zoom, and rem prose size for mobile/web environments", () => {
    applyTypographyToDocument({
      ...DEFAULT_APP_SETTINGS,
      uiZoom: 150,
      fontSize: 16,
    });
    const root = document.documentElement;
    expect(root.style.fontSize).toBe("24px");
    expect(root.getAttribute("data-css-zoom")).toBe("true");
    expect(root.style.getPropertyValue("--docrun-ui-zoom")).toBe("1.5");
    expect(root.style.getPropertyValue("--docrun-css-zoom")).toBe("1.5");
    expect(root.style.getPropertyValue("--docrun-font-size")).toBe("1rem");

    applyTypographyToDocument({
      ...DEFAULT_APP_SETTINGS,
      uiZoom: 100,
      fontSize: 15,
    });
    expect(root.style.fontSize).toBe("");
    expect(root.hasAttribute("data-css-zoom")).toBe(false);
    expect(root.style.getPropertyValue("--docrun-ui-zoom")).toBe("1");
    expect(root.style.getPropertyValue("--docrun-css-zoom")).toBe("1");
    expect(root.style.getPropertyValue("--docrun-font-size")).toBe("0.9375rem");
  });

  it("defaults RSS auto-refresh on open (true) and every 30 min, persists overrides, and translates i18n keys", () => {
    const defaults = loadInitialSettings();
    expect(defaults.rssAutoRefreshOnOpen).toBe(true);
    expect(defaults.rssAutoRefreshMins).toBe(30);
    expect(defaults.githubMirrorUrl).toBe(DEFAULT_GITHUB_MIRROR_URL);

    persistSettings({
      ...DEFAULT_APP_SETTINGS,
      rssAutoRefreshOnOpen: false,
      rssAutoRefreshMins: 60,
      githubMirrorUrl: "https://ghfast.top",
    });
    const loaded = loadInitialSettings();
    expect(loaded.rssAutoRefreshOnOpen).toBe(false);
    expect(loaded.rssAutoRefreshMins).toBe(60);
    expect(loaded.githubMirrorUrl).toBe("https://ghfast.top");

    persistSettings({ ...DEFAULT_APP_SETTINGS, githubMirrorUrl: "" });
    expect(loadInitialSettings().githubMirrorUrl).toBe("");

    expect(translate("zh-CN", "mobile.books")).toBe("书架");
    expect(translate("en", "mobile.books")).toBe("Books");
    expect(translate("en", "error.retry")).toBe("Try Recover");
    expect(translate("en", "update.verified")).toBe("SHA-256 Verified");
  });

  it("enforces single sync provider, defaults conflict strategy to newest_wins, and auto-migrates existing Baidu/WebDAV credentials", () => {
    expect(loadInitialSettings().syncProvider).toBe("none");
    expect(loadInitialSettings().syncConflictStrategy).toBe("newest_wins");

    localStorage.setItem(
      "docrun_baidu_pan_config_v1",
      JSON.stringify({ access_token: "tok-123" })
    );
    expect(loadInitialSettings().syncProvider).toBe("baidu");

    persistSettings({
      ...DEFAULT_APP_SETTINGS,
      syncProvider: "s3",
      syncConflictStrategy: "keep_conflict",
      s3SyncPrefix: "MyS3Vault",
      backupTargets: ["local", "baidu", "webdav", "s3", "git"],
      baiduBackupRoot: "/apps/docrun/MyBackups",
      webdavBackupRoot: "MyDavBackups",
      cloudBackupTimestamped: true,
    });
    const loaded = loadInitialSettings();
    expect(loaded.syncProvider).toBe("s3");
    expect(loaded.syncConflictStrategy).toBe("keep_conflict");
    expect(loaded.s3SyncPrefix).toBe("MyS3Vault");
    expect(loaded.backupTargets).toEqual(["local", "baidu", "webdav", "s3", "git"]);
    expect(loaded.baiduBackupRoot).toBe("/apps/docrun/MyBackups");
    expect(loaded.webdavBackupRoot).toBe("MyDavBackups");
    expect(loaded.cloudBackupTimestamped).toBe(true);
  });
});
