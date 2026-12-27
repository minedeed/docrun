import { useEffect, useRef } from "react";
import { ChevronDown, Gauge, Loader2, Minus, RefreshCw } from "lucide-react";
import type { CliQuotaBucket, CliQuotaSnapshot } from "../../lib/ipc";
import {
  formatQuotaResetCountdown,
  selectPrimaryCliQuota,
} from "../../lib/aiWorkbenchHelpers";

function getUsedTone(usedPercent: number): {
  text: string;
  bar: string;
  badge: string;
} {
  if (usedPercent >= 85) {
    return {
      text: "text-rose-300",
      bar: "bg-rose-400",
      badge: "border-rose-500/40 bg-rose-500/12 text-rose-200 hover:border-rose-400/70",
    };
  }
  if (usedPercent >= 60) {
    return {
      text: "text-amber-300",
      bar: "bg-amber-400",
      badge: "border-amber-500/40 bg-amber-500/12 text-amber-200 hover:border-amber-400/70",
    };
  }
  return {
    text: "text-emerald-300",
    bar: "bg-emerald-400",
    badge: "border-slate-800 bg-slate-950/75 text-slate-300 hover:border-slate-700 hover:text-slate-100",
  };
}

function formatWindowShortLabel(bucket: CliQuotaBucket): string {
  if (bucket.window === "5h" || /five\s*hour|5h/i.test(`${bucket.id} ${bucket.name}`)) {
    return "5 小时限额";
  }
  if (bucket.window === "weekly" || /week/i.test(`${bucket.id} ${bucket.name}`)) {
    return "每周限额";
  }
  return bucket.name;
}

function QuotaBreakdownList({
  quota,
  loading,
  onRefresh,
}: {
  quota: CliQuotaSnapshot | null;
  loading: boolean;
  onRefresh?: () => void;
}) {
  return (
    <div className="space-y-2.5 text-[11px]">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-1.5">
        <div className="min-w-0">
          <div className="truncate font-semibold text-slate-100">
            CLI 配额使用率
          </div>
          {quota?.sourceLabel && (
            <div className="truncate font-mono text-[10px] text-slate-500">
              {quota.sourceLabel}
            </div>
          )}
        </div>
        {onRefresh && (
          <button
            type="button"
            disabled={loading}
            onClick={(e) => {
              e.stopPropagation();
              onRefresh();
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900 px-2 text-[10.5px] text-slate-300 transition hover:border-sky-500/50 hover:text-sky-200 disabled:opacity-50"
            title="立即刷新 CLI 配额使用百分比"
          >
            {loading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RefreshCw className="h-3 w-3" />
            )}
            <span>刷新</span>
          </button>
        )}
      </div>

      {!quota ? (
        <div className="flex items-center gap-2 py-2 text-slate-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
          <span>正在获取 CLI 配额使用情况…</span>
        </div>
      ) : !quota.available || quota.groups.length === 0 ? (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[10.5px] leading-relaxed text-amber-200">
          {quota.error || "暂未获取到 CLI 配额信息（请确认已完成 `agy login`）"}
        </div>
      ) : (
        <div className="space-y-2.5">
          {quota.groups.map((group) => (
            <div
              key={group.name}
              className="space-y-1.5 rounded-lg border border-slate-800/80 bg-slate-950/55 p-2"
            >
              <div
                className="truncate text-[10.5px] font-medium text-slate-200"
                title={group.description ?? group.name}
              >
                {group.name}
              </div>
              <div className="space-y-1.5">
                {group.buckets.map((bucket) => {
                  const tone = getUsedTone(bucket.usedPercent);
                  const countdown = formatQuotaResetCountdown(bucket.resetTime);
                  return (
                    <div key={bucket.id} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="text-slate-400">
                          {formatWindowShortLabel(bucket)}
                        </span>
                        <span className="font-mono tabular-nums">
                          <span className={`font-semibold ${tone.text}`}>
                            已用 {bucket.usedPercent}%
                          </span>
                          <span className="text-slate-500">
                            {" "}
                            · 剩 {bucket.remainingPercent}%
                          </span>
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
                        <div
                          className={`h-full rounded-full transition-all ${tone.bar}`}
                          style={{
                            width: `${Math.max(0, Math.min(100, bucket.usedPercent))}%`,
                          }}
                        />
                      </div>
                      {countdown && (
                        <div className="text-right text-[9.5px] text-slate-500">
                          {countdown}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Compact upward-opening CLI quota pill for the composer toolbar (main & floating windows). */
export function ComposerCliQuotaPill({
  quota,
  loading,
  activeModelName,
  isOpen,
  onToggle,
  onClose,
  onRefresh,
}: {
  quota: CliQuotaSnapshot | null;
  loading?: boolean;
  activeModelName?: string | null;
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
  onRefresh?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen, onClose]);

  const primary = selectPrimaryCliQuota(quota, activeModelName);
  if (!primary && !loading) return null;

  const peak = primary?.peakUsedPercent ?? 0;
  const tone = getUsedTone(peak);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={onToggle}
        className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 font-mono text-[10.5px] tabular-nums transition ${tone.badge}`}
        title={
          primary
            ? `CLI 配额已用（${primary.group.name}）：${primary.compactLabel} · 点击查看详情与重置时间`
            : "正在获取 CLI 配额使用率…"
        }
      >
        {loading && !primary ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
        ) : (
          <Gauge className={`h-3 w-3 shrink-0 ${tone.text}`} />
        )}
        {primary ? (
          <>
            <span className="whitespace-nowrap @[620px]:hidden">
              {peak}%
            </span>
            <span className="hidden whitespace-nowrap @[620px]:inline">
              {primary.compactLabel}
            </span>
          </>
        ) : (
          <span className="whitespace-nowrap text-[10px] text-slate-400">
            配额…
          </span>
        )}
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label="CLI 配额使用详情"
          className="docrun-popover absolute bottom-full right-0 z-40 mb-1.5 w-[min(264px,calc(100vw-1.5rem))] rounded-xl border border-slate-700/90 bg-slate-900/95 p-3 shadow-2xl backdrop-blur"
        >
          <QuotaBreakdownList
            quota={quota}
            loading={Boolean(loading)}
            onRefresh={onRefresh}
          />
        </div>
      )}
    </div>
  );
}

/** Compact pill shown inside the sidebar footer bar when the CLI quota card is minimized. */
export function SidebarCliQuotaMinimizedPill({
  quota,
  loading,
  activeModelName,
  onRestore,
}: {
  quota: CliQuotaSnapshot | null;
  loading?: boolean;
  activeModelName?: string | null;
  onRestore: () => void;
}) {
  const primary = selectPrimaryCliQuota(quota, activeModelName);
  const peak = primary?.peakUsedPercent ?? 0;
  const tone = getUsedTone(peak);

  return (
    <button
      type="button"
      onClick={onRestore}
      className={`inline-flex h-5.5 shrink-0 items-center gap-1 rounded-md border px-1.5 font-mono text-[10px] font-medium tabular-nums transition ${
        primary
          ? tone.badge
          : "border-slate-800 bg-slate-900/75 text-slate-400 hover:border-slate-700 hover:text-slate-200"
      }`}
      title={
        primary
          ? `恢复 CLI 配额卡片（${primary.group.name}：${primary.compactLabel}）`
          : "恢复 CLI 配额卡片"
      }
      aria-label="恢复 CLI 配额卡片"
    >
      {loading && !primary ? (
        <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin text-sky-400" />
      ) : (
        <Gauge
          className={`h-2.5 w-2.5 shrink-0 ${primary ? tone.text : "text-slate-500"}`}
        />
      )}
      <span>{primary ? `${peak}%` : "配额"}</span>
    </button>
  );
}

/** Compact CLI usage meter for the left sidebar footer (expandable & minimizable). */
export function SidebarCliQuotaCard({
  quota,
  loading,
  activeModelName,
  expanded,
  onToggleExpanded,
  onMinimize,
  onRefresh,
}: {
  quota: CliQuotaSnapshot | null;
  loading?: boolean;
  activeModelName?: string | null;
  expanded: boolean;
  onToggleExpanded: () => void;
  onMinimize?: () => void;
  onRefresh?: () => void;
}) {
  const primary = selectPrimaryCliQuota(quota, activeModelName);
  const peak = primary?.peakUsedPercent ?? 0;
  const tone = getUsedTone(peak);

  return (
    <div className="mb-1.5 rounded-lg border border-slate-800/80 bg-slate-900/65 px-2 py-1.5">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onToggleExpanded}
          className="flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded px-0.5 py-0.5 text-left transition hover:bg-slate-800/45"
          title={
            expanded
              ? "点击收起配额详情"
              : "点击展开查看所有模型分组的 CLI 配额使用百分比与重置时间"
          }
        >
          <span className="inline-flex min-w-0 items-center gap-1 text-[10.5px] font-medium text-slate-300">
            <Gauge
              className={`h-3 w-3 shrink-0 ${primary ? tone.text : "text-slate-500"}`}
            />
            <span className="truncate">CLI 已用</span>
          </span>
          {primary ? (
            <span
              className={`shrink-0 font-mono text-[10px] font-medium tabular-nums ${tone.text}`}
            >
              {primary.compactLabel}
            </span>
          ) : loading ? (
            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
          ) : (
            <span className="shrink-0 text-[10px] text-slate-500">
              {quota?.error ? "不可用" : "点击刷新"}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-0.5 pl-0.5">
          {expanded ? (
            <button
              type="button"
              onClick={onToggleExpanded}
              className="rounded p-1 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
              title="收起配额详情"
              aria-label="收起配额详情"
            >
              <ChevronDown className="h-3 w-3" />
            </button>
          ) : (
            onRefresh && (
              <button
                type="button"
                disabled={loading}
                onClick={onRefresh}
                className="rounded p-1 text-slate-500 transition hover:bg-slate-800 hover:text-sky-300 disabled:opacity-40"
                title="刷新 CLI 配额使用率"
                aria-label="刷新 CLI 配额使用率"
              >
                <RefreshCw
                  className={`h-2.5 w-2.5 ${loading ? "animate-spin" : ""}`}
                />
              </button>
            )
          )}
          {onMinimize && (
            <button
              type="button"
              onClick={onMinimize}
              className="rounded p-1 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
              title="最小化 CLI 配额卡片"
              aria-label="最小化 CLI 配额卡片"
            >
              <Minus className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {primary && (
        <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-slate-800/90">
          <div
            className={`h-full rounded-full transition-all ${tone.bar}`}
            style={{ width: `${Math.max(2, Math.min(100, peak))}%` }}
          />
        </div>
      )}

      {expanded && (
        <div className="mt-2 border-t border-slate-800/80 pt-2">
          <QuotaBreakdownList
            quota={quota}
            loading={Boolean(loading)}
            onRefresh={onRefresh}
          />
        </div>
      )}
    </div>
  );
}
