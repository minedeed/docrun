import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Loader2, RefreshCw, Search, X } from "lucide-react";
import { listSystemFonts, type SystemFontInfo } from "../../lib/ipc";
import {
  CODE_FONT_OPTIONS,
  UI_FONT_OPTIONS,
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  UI_ZOOM_PRESETS,
  resolveCodeFontStack,
  resolveUiFontStack,
  stepUiZoom,
  type CodeFontPreset,
  type ContentWidthMode,
  type ProseFontFamily,
  type UiFontPreset,
} from "../../lib/settings";
import { APP_THEMES } from "../../lib/themes";
import { useDocRunStore } from "../../store/docrunStore";
import { SettingRow } from "./SettingsPrimitives";

interface AppearanceTabProps {
  isEn: boolean;
  onShowToast: (msg: string) => void;
}

export default function AppearanceTab({
  isEn,
  onShowToast,
}: AppearanceTabProps) {
  const { settings, updateSettings, appTheme, setAppTheme } = useDocRunStore();

  const [systemFonts, setSystemFonts] = useState<SystemFontInfo[]>([]);
  const [fontsLoading, setFontsLoading] = useState(false);
  const [fontsError, setFontsError] = useState<string | null>(null);
  const [fontPickerTarget, setFontPickerTarget] = useState<"ui" | "code" | null>(
    null
  );
  const [fontQuery, setFontQuery] = useState("");
  const [fontFilter, setFontFilter] = useState<"all" | "cjk" | "mono">("all");

  const scanFonts = useCallback(
    async (forceToast = false) => {
      setFontsLoading(true);
      setFontsError(null);
      try {
        const list = await listSystemFonts();
        setSystemFonts(list);
        if (forceToast) {
          onShowToast(
            list.length > 0
              ? `已扫描到 ${list.length} 款本机已安装字体`
              : "未检测到可列出的本机字体"
          );
        }
      } catch (err) {
        setFontsError(String(err));
      } finally {
        setFontsLoading(false);
      }
    },
    [onShowToast]
  );

  useEffect(() => {
    if (systemFonts.length === 0 && !fontsLoading) {
      void scanFonts(false);
    }
  }, [systemFonts.length, fontsLoading, scanFonts]);

  const filteredSystemFonts = useMemo(() => {
    const q = fontQuery.trim().toLowerCase();
    return systemFonts.filter((f) => {
      if (fontFilter === "cjk" && !f.cjk) return false;
      if (fontFilter === "mono" && !f.monospace) return false;
      if (q && !f.family.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [systemFonts, fontQuery, fontFilter]);

  const uiSelectFonts = useMemo(() => {
    return [...systemFonts].sort((a, b) => {
      if (a.cjk !== b.cjk) return a.cjk ? -1 : 1;
      return a.family.localeCompare(b.family);
    });
  }, [systemFonts]);

  const codeSelectFonts = useMemo(() => {
    return [...systemFonts].sort((a, b) => {
      if (a.monospace !== b.monospace) return a.monospace ? -1 : 1;
      return a.family.localeCompare(b.family);
    });
  }, [systemFonts]);

  return (
              <div className="space-y-5">
                <div>
                  <div className="mb-2 text-xs font-semibold text-slate-200">
                    {isEn
                      ? `Color Theme (${APP_THEMES.length} Presets)`
                      : `全局配色主题（${APP_THEMES.length} 款预设）`}
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {APP_THEMES.map((t) => {
                      const active = appTheme === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setAppTheme(t.id)}
                          className={`flex items-center gap-2 rounded-xl border p-2 text-left transition ${
                            active
                              ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                              : "border-slate-800 bg-slate-900/50 text-slate-200 hover:border-slate-700"
                          }`}
                        >
                          <span
                            className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-500/60"
                            style={{ backgroundColor: t.swatchBg }}
                          >
                            <span
                              className="h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: t.swatchAccent }}
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between text-[11px] font-medium">
                              <span className="truncate">{t.name}</span>
                              {active && <Check className="h-3 w-3 text-sky-400" />}
                            </span>
                            <span className="block truncate text-[9px] text-slate-500">
                              {t.group === "light" ? "浅色" : "深色"}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <SettingRow
                  title={isEn ? "E-Ink Navigation Mode" : "水墨屏浏览方式"}
                  desc={
                    isEn
                      ? "Choose instant page-turning or minimal-motion scrolling when using the E-Ink theme."
                      : "在水墨纯黑皮肤或 DocRun Ink 中选择「翻页」（瞬时翻页 + 左右按钮）或「滑动」（普通上下滑动，仍保留无动画/无闪烁优化）。"
                  }
                >
                  <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        updateSettings({ einkNavMode: "paginated" })
                      }
                      className={`rounded-md px-3 py-1 font-medium ${
                        settings.einkNavMode === "paginated"
                          ? "bg-sky-500/20 text-sky-300"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {isEn ? "Page Turn" : "翻页（推荐）"}
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSettings({ einkNavMode: "scroll" })}
                      className={`rounded-md px-3 py-1 font-medium ${
                        settings.einkNavMode === "scroll"
                          ? "bg-sky-500/20 text-sky-300"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {isEn ? "Scroll (No Motion)" : "滑动（无动画）"}
                    </button>
                  </div>
                </SettingRow>

                <SettingRow
                  title={
                    isEn
                      ? `Interface Zoom (${settings.uiZoom}%)`
                      : `界面整体放大 / 缩放（${settings.uiZoom}%）`
                  }
                  desc={
                    isEn
                      ? "Scale the entire app UI (75% - 200%) for phones, tablets, and desktops. Also accessible from the top bar zoom button or Ctrl+= / Ctrl+- / Ctrl+0."
                      : "整体缩放应用界面与正文比例（75% - 200%），适配手机、平板触控与桌面端。也可随时点击顶部栏缩放按钮或按 Ctrl+= / Ctrl+- / Ctrl+0 调节。"
                  }
                >
                  <div className="flex flex-col items-end gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={settings.uiZoom <= UI_ZOOM_MIN}
                        onClick={() =>
                          updateSettings({
                            uiZoom: stepUiZoom(settings.uiZoom, -10),
                          })
                        }
                        className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-sky-500/40 hover:text-sky-200 disabled:opacity-40"
                        title={isEn ? "Zoom out (-10%)" : "缩小 10%"}
                      >
                        −
                      </button>
                      <input
                        type="range"
                        min={UI_ZOOM_MIN}
                        max={UI_ZOOM_MAX}
                        step={5}
                        value={settings.uiZoom}
                        onChange={(e) =>
                          updateSettings({ uiZoom: Number(e.target.value) })
                        }
                        className="w-32 accent-sky-500 sm:w-36"
                      />
                      <button
                        type="button"
                        disabled={settings.uiZoom >= UI_ZOOM_MAX}
                        onClick={() =>
                          updateSettings({
                            uiZoom: stepUiZoom(settings.uiZoom, 10),
                          })
                        }
                        className="rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                        title={isEn ? "Zoom in (+10%)" : "放大 10%"}
                      >
                        +
                      </button>
                      <span className="w-11 text-right font-mono text-xs text-sky-300">
                        {settings.uiZoom}%
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      {UI_ZOOM_PRESETS.map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => updateSettings({ uiZoom: pct })}
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition ${
                            settings.uiZoom === pct
                              ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                              : "border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                          }`}
                        >
                          {pct}%
                        </button>
                      ))}
                      {settings.uiZoom !== UI_ZOOM_DEFAULT && (
                        <button
                          type="button"
                          onClick={() =>
                            updateSettings({ uiZoom: UI_ZOOM_DEFAULT })
                          }
                          className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500/40 hover:text-sky-200"
                        >
                          {isEn ? "Reset" : "还原"}
                        </button>
                      )}
                    </div>
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Interface & Prose Font" : "界面与正文字体"}
                  desc={
                    isEn
                      ? "Choose a preset or pick directly from fonts scanned on your system."
                      : "可从推荐预设或自动扫描的本机系统字体中直接选择，实时生效。"
                  }
                >
                  <div className="flex w-full flex-col items-stretch gap-1.5 sm:w-auto sm:items-end">
                    <div className="flex w-full items-center gap-1.5 sm:w-auto">
                      <select
                        value={
                          settings.uiFontFamily === "custom" &&
                          settings.customUiFont &&
                          systemFonts.some((f) => f.family === settings.customUiFont)
                            ? `sys:${settings.customUiFont}`
                            : settings.uiFontFamily
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val.startsWith("sys:")) {
                            updateSettings({
                              uiFontFamily: "custom",
                              customUiFont: val.slice(4),
                            });
                          } else {
                            updateSettings({
                              uiFontFamily: val as UiFontPreset,
                            });
                          }
                        }}
                        className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-56 sm:flex-none"
                      >
                        <optgroup label={isEn ? "Presets" : "推荐预设"}>
                          {UI_FONT_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {isEn ? opt.labelEn : opt.labelZh}
                            </option>
                          ))}
                        </optgroup>
                        {uiSelectFonts.length > 0 && (
                          <optgroup
                            label={
                              isEn
                                ? `Installed System Fonts (${uiSelectFonts.length})`
                                : `本机已安装字体（已扫描 ${uiSelectFonts.length} 款）`
                            }
                          >
                            {uiSelectFonts.map((f) => (
                              <option key={f.family} value={`sys:${f.family}`}>
                                {f.family}
                                {f.cjk ? " [中文]" : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          if (fontPickerTarget === "ui") {
                            setFontPickerTarget(null);
                          } else {
                            setFontPickerTarget("ui");
                            setFontFilter("all");
                            setFontQuery("");
                            if (systemFonts.length === 0) void scanFonts(false);
                          }
                        }}
                        className={`rounded-md border px-2 py-1.5 text-[11px] transition ${
                          fontPickerTarget === "ui"
                            ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                            : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                        title="按名称搜索并可视化预览本机所有字体"
                      >
                        {isEn ? "Browse" : "浏览本机"}
                      </button>
                      <button
                        type="button"
                        disabled={fontsLoading}
                        onClick={() => void scanFonts(true)}
                        className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300 disabled:opacity-40"
                        title={
                          isEn
                            ? "Rescan installed system fonts"
                            : "重新扫描系统已安装字体"
                        }
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${fontsLoading ? "animate-spin" : ""}`}
                        />
                      </button>
                    </div>
                    {settings.uiFontFamily === "custom" && (
                      <input
                        value={settings.customUiFont}
                        onChange={(e) =>
                          updateSettings({ customUiFont: e.target.value })
                        }
                        placeholder={
                          isEn
                            ? "e.g. HarmonyOS Sans SC, MiSans"
                            : "输入或从上方选择本机字体名，如 MiSans"
                        }
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-56"
                      />
                    )}
                    <div
                      className="max-w-full truncate text-[11px] text-slate-400 sm:max-w-[290px]"
                      style={{ fontFamily: resolveUiFontStack(settings) }}
                    >
                      {isEn
                        ? "Preview: The quick brown fox 12345"
                        : "预览：工欲善其事，必先利其器 Abc 123"}
                    </div>
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Code & Source Font" : "代码与源码等宽字体"}
                  desc={
                    isEn
                      ? "Applied to source mode, runnable code blocks, and inline code."
                      : "作用于纯源码模式、可运行代码块、行内代码及文本工具区。"
                  }
                >
                  <div className="flex w-full flex-col items-stretch gap-1.5 sm:w-auto sm:items-end">
                    <div className="flex w-full items-center gap-1.5 sm:w-auto">
                      <select
                        value={
                          settings.codeFontFamily === "custom" &&
                          settings.customCodeFont &&
                          systemFonts.some((f) => f.family === settings.customCodeFont)
                            ? `sys:${settings.customCodeFont}`
                            : settings.codeFontFamily
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val.startsWith("sys:")) {
                            updateSettings({
                              codeFontFamily: "custom",
                              customCodeFont: val.slice(4),
                            });
                          } else {
                            updateSettings({
                              codeFontFamily: val as CodeFontPreset,
                            });
                          }
                        }}
                        className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-56 sm:flex-none"
                      >
                        <optgroup label={isEn ? "Presets" : "推荐等宽预设"}>
                          {CODE_FONT_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {isEn ? opt.labelEn : opt.labelZh}
                            </option>
                          ))}
                        </optgroup>
                        {codeSelectFonts.length > 0 && (
                          <optgroup
                            label={
                              isEn
                                ? `Installed System Fonts (${codeSelectFonts.length})`
                                : `本机已安装字体（等宽优先）`
                            }
                          >
                            {codeSelectFonts.map((f) => (
                              <option key={f.family} value={`sys:${f.family}`}>
                                {f.family}
                                {f.monospace ? " [等宽]" : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          if (fontPickerTarget === "code") {
                            setFontPickerTarget(null);
                          } else {
                            setFontPickerTarget("code");
                            setFontFilter("mono");
                            setFontQuery("");
                            if (systemFonts.length === 0) void scanFonts(false);
                          }
                        }}
                        className={`rounded-md border px-2 py-1.5 text-[11px] transition ${
                          fontPickerTarget === "code"
                            ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                            : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                        title="按名称搜索并可视化预览本机等宽字体"
                      >
                        {isEn ? "Browse" : "浏览本机"}
                      </button>
                    </div>
                    {settings.codeFontFamily === "custom" && (
                      <input
                        value={settings.customCodeFont}
                        onChange={(e) =>
                          updateSettings({ customCodeFont: e.target.value })
                        }
                        placeholder={
                          isEn
                            ? "e.g. Maple Mono, Iosevka"
                            : "输入或从上方选择等宽字体名，如 Ubuntu Sans Mono"
                        }
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-56"
                      />
                    )}
                    <div
                      className="max-w-full truncate text-[11px] text-sky-300/90 sm:max-w-[290px]"
                      style={{ fontFamily: resolveCodeFontStack(settings) }}
                    >
                      fn main() =&gt; 0x2A != 42
                    </div>
                  </div>
                </SettingRow>

                {/* Visual Searchable System Font Picker Panel */}
                {fontPickerTarget && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-200">
                          {fontPickerTarget === "ui"
                            ? isEn
                              ? "Pick System Font (Interface & Prose)"
                              : "选择本机字体（界面与正文）"
                            : isEn
                              ? "Pick System Font (Code & Monospace)"
                              : "选择本机字体（代码与源码）"}
                        </span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                          {filteredSystemFonts.length} / {systemFonts.length}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        {(
                          [
                            ["all", isEn ? "All" : "全部"],
                            ["cjk", isEn ? "CJK" : "支持中文"],
                            ["mono", isEn ? "Mono" : "等宽"],
                          ] as const
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => setFontFilter(mode)}
                            className={`rounded px-2 py-0.5 text-[11px] transition ${
                              fontFilter === mode
                                ? "bg-sky-500/20 text-sky-300"
                                : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setFontPickerTarget(null)}
                          className="ml-1 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                      <input
                        value={fontQuery}
                        onChange={(e) => setFontQuery(e.target.value)}
                        placeholder={
                          isEn
                            ? "Search installed fonts..."
                            : "搜索本机字体名，如 MiSans、Noto、Ubuntu、Mono、Kai..."
                        }
                        className="w-full rounded-lg border border-slate-800 bg-slate-900 py-1.5 pl-8 pr-3 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                    </div>

                    {fontsError && (
                      <div className="text-[11px] text-rose-400">{fontsError}</div>
                    )}

                    <div className="max-h-52 overflow-y-auto divide-y divide-slate-800/60 rounded-lg border border-slate-800 bg-slate-900/50">
                      {fontsLoading ? (
                        <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>正在扫描系统字体...</span>
                        </div>
                      ) : filteredSystemFonts.length === 0 ? (
                        <div className="py-6 text-center text-xs text-slate-500">
                          {systemFonts.length === 0
                            ? "未扫描到系统字体（请确认已重启桌面端 Tauri 后端）"
                            : "没有匹配的字体，试试切换「全部」或清空关键词"}
                        </div>
                      ) : (
                        filteredSystemFonts.slice(0, 150).map((f) => {
                          const isSelected =
                            fontPickerTarget === "ui"
                              ? settings.uiFontFamily === "custom" &&
                                settings.customUiFont === f.family
                              : settings.codeFontFamily === "custom" &&
                                settings.customCodeFont === f.family;
                          return (
                            <button
                              key={f.family}
                              type="button"
                              onClick={() => {
                                if (fontPickerTarget === "ui") {
                                  updateSettings({
                                    uiFontFamily: "custom",
                                    customUiFont: f.family,
                                  });
                                } else {
                                  updateSettings({
                                    codeFontFamily: "custom",
                                    customCodeFont: f.family,
                                  });
                                }
                              }}
                              className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition ${
                                isSelected
                                  ? "bg-sky-500/15 text-sky-200"
                                  : "text-slate-200 hover:bg-slate-800/70"
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 text-xs font-medium">
                                  <span className="truncate">{f.family}</span>
                                  {f.cjk && (
                                    <span className="rounded bg-emerald-500/15 px-1 py-0.2 text-[9px] text-emerald-300">
                                      中文
                                    </span>
                                  )}
                                  {f.monospace && (
                                    <span className="rounded bg-sky-500/15 px-1 py-0.2 text-[9px] text-sky-300">
                                      等宽
                                    </span>
                                  )}
                                </div>
                                <div
                                  className="mt-0.5 truncate text-[12px] text-slate-400"
                                  style={{ fontFamily: `"${f.family}", sans-serif` }}
                                >
                                  {fontPickerTarget === "code"
                                    ? "const sum = (a, b) => a + b; // 0123456789"
                                    : "工欲善其事，必先利其器 · DocRun 2026"}
                                </div>
                              </div>
                              {isSelected && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                <SettingRow
                  title={isEn ? `Font Size (${settings.fontSize}px)` : `正文字号（${settings.fontSize}px）`}
                  desc={isEn ? "Adjust body font size in the editor." : "实时调整编辑器正文字体大小（13px - 22px）。"}
                >
                  <input
                    type="range"
                    min={13}
                    max={22}
                    step={1}
                    value={settings.fontSize}
                    onChange={(e) =>
                      updateSettings({ fontSize: Number(e.target.value) })
                    }
                    className="w-36 accent-sky-500"
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? `Line Height (${settings.lineHeight})` : `正文行高（${settings.lineHeight}）`}
                  desc={isEn ? "Control vertical breathing room between lines." : "控制段落行间距，护眼阅读推荐 1.75 - 1.9。"}
                >
                  <input
                    type="range"
                    min={1.45}
                    max={2.1}
                    step={0.05}
                    value={settings.lineHeight}
                    onChange={(e) =>
                      updateSettings({
                        lineHeight: Number(Number(e.target.value).toFixed(2)),
                      })
                    }
                    className="w-36 accent-sky-500"
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "Editor Column Width" : "正文最大栏宽"}
                  desc={isEn ? "Keep lines comfortable to scan on wide monitors." : "在宽屏显示器上控制正文阅读宽度。"}
                >
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900/70 p-0.5">
                    {(
                      [
                        ["narrow", isEn ? "Narrow" : "窄栏"],
                        ["standard", isEn ? "Standard" : "标准"],
                        ["wide", isEn ? "Wide" : "宽幅"],
                        ["full", isEn ? "Full" : "铺满"],
                      ] as [ContentWidthMode, string][]
                    ).map(([w, label]) => (
                      <button
                        key={w}
                        type="button"
                        onClick={() => updateSettings({ contentWidth: w })}
                        className={`rounded-md px-2.5 py-1 text-xs transition ${
                          settings.contentWidth === w
                            ? "bg-sky-500/20 font-medium text-sky-300"
                            : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Prose Font Family" : "正文字体风格"}
                  desc={isEn ? "Switch between clean sans-serif, book serif, or monospace." : "切换现代无衬线、书籍衬线或等宽排版。"}
                >
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900/70 p-0.5">
                    {(
                      [
                        ["sans", isEn ? "Sans" : "无衬线"],
                        ["serif", isEn ? "Serif" : "衬线"],
                        ["mono", isEn ? "Mono" : "等宽"],
                      ] as [ProseFontFamily, string][]
                    ).map(([f, label]) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => updateSettings({ fontFamily: f })}
                        className={`rounded-md px-2.5 py-1 text-xs transition ${
                          settings.fontFamily === f
                            ? "bg-sky-500/20 font-medium text-sky-300"
                            : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </SettingRow>
              </div>
  );
}
