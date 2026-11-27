import { memo, useEffect, useMemo, useState } from "react";
import type {
  AgentEngineId,
  DiscoveredSession,
  DiscoveryScanProgress,
} from "@cyfsh/protocol";
import {
  ArrowsClockwise,
  CaretDown,
  CircleNotch,
  MagnifyingGlass,
  SidebarSimple,
  X,
} from "@phosphor-icons/react";
import { ALL_ENGINE_IDS, ENGINE_VISUAL_META, formatRelativeTime } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { CyfBrandMark } from "./BrandAndBadges";

const INITIAL_RENDER_LIMIT = 80;
const RENDER_PAGE_STEP = 120;

export interface SessionExplorerPaneProps {
  sessions: DiscoveredSession[];
  loading: boolean;
  rescanning?: boolean;
  scanProgress?: DiscoveryScanProgress | null;
  offlineFallback?: boolean;
  selectedSessionId: string | null;
  selectedEngine: AgentEngineId | "ALL";
  searchQuery: string;
  onSelectEngine: (engine: AgentEngineId | "ALL") => void;
  onSearchChange: (q: string) => void;
  onSelectSession: (sessionId: string) => void;
  onRescan: () => void;
  onCloseSidebar?: () => void;
}

export const SessionExplorerPane = memo(function SessionExplorerPane({
  sessions,
  loading,
  rescanning = false,
  scanProgress = null,
  offlineFallback = false,
  selectedSessionId,
  selectedEngine,
  searchQuery,
  onSelectEngine,
  onSearchChange,
  onSelectSession,
  onRescan,
  onCloseSidebar,
}: SessionExplorerPaneProps) {
  const { locale, m } = useI18n();
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_RENDER_LIMIT);

  useEffect(() => {
    setVisibleLimit(INITIAL_RENDER_LIMIT);
  }, [selectedEngine, searchQuery]);

  const filteredSessions = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    return sessions.filter((session) => {
      if (selectedEngine !== "ALL" && session.engine !== selectedEngine) {
        return false;
      }
      if (!normalizedQuery) return true;
      return (
        session.title.toLowerCase().includes(normalizedQuery) ||
        session.workspaceName.toLowerCase().includes(normalizedQuery) ||
        (session.gitBranch ?? "").toLowerCase().includes(normalizedQuery) ||
        session.sourcePath.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [sessions, selectedEngine, searchQuery]);

  const windowedSessions = useMemo(
    () => filteredSessions.slice(0, visibleLimit),
    [filteredSessions, visibleLimit],
  );
  const remainingCount = Math.max(0, filteredSessions.length - windowedSessions.length);

  const groupedByWorkspace = useMemo(() => {
    const groups = new Map<string, DiscoveredSession[]>();
    for (const session of windowedSessions) {
      const key = session.workspaceName || "Workspace";
      const list = groups.get(key);
      if (list) {
        list.push(session);
      } else {
        groups.set(key, [session]);
      }
    }
    return Array.from(groups.entries());
  }, [windowedSessions]);

  const isScanningActive = loading || rescanning || Boolean(scanProgress);
  const progressPercent = Math.max(
    4,
    Math.min(100, scanProgress?.percent ?? (loading || rescanning ? 12 : 100)),
  );
  const activeEngineLabel = scanProgress?.currentEngine
    ? ENGINE_VISUAL_META[scanProgress.currentEngine]?.shortName ?? scanProgress.currentEngine
    : null;

  return (
    <aside
      aria-label={m.explorer.ariaLabel}
      className="flex h-full flex-col border-r border-slate-200/75 bg-[#f7f8fa] select-none dark:border-zinc-800/80 dark:bg-zinc-900"
    >
      <div className="flex h-14 shrink-0 items-center justify-between px-3.5">
        <CyfBrandMark />
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onRescan}
            disabled={rescanning}
            title={m.topbar.rescan}
            aria-label={m.topbar.rescan}
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <ArrowsClockwise
              size={16}
              className={rescanning ? "animate-spin text-blue-600 dark:text-blue-400" : ""}
            />
          </button>
          {onCloseSidebar && (
            <button
              type="button"
              onClick={onCloseSidebar}
              aria-label={m.common.toggleSidebarAria}
              title={m.common.toggleSidebarAria}
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <SidebarSimple size={17} />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2.5 px-3 pb-2.5">
        <div className="relative">
          <MagnifyingGlass
            size={14}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400 dark:text-zinc-500"
          />
          <input
            id="cyf-session-search"
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={m.explorer.filterPlaceholder}
            aria-label={m.explorer.filterPlaceholder}
            className="h-9 w-full rounded-xl border border-slate-200/80 bg-white pr-7 pl-8.5 text-xs text-slate-900 placeholder:text-slate-400 shadow-2xs transition-colors focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label={m.explorer.clearSearchAria}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div
          role="tablist"
          aria-label={m.explorer.engineTablistAria}
          className="flex flex-wrap gap-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedEngine === "ALL"}
            onClick={() => onSelectEngine("ALL")}
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
              selectedEngine === "ALL"
                ? "bg-blue-600 text-white shadow-2xs"
                : "text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            }`}
          >
            {m.common.all}
          </button>
          {ALL_ENGINE_IDS.map((engineId) => {
            const active = selectedEngine === engineId;
            return (
              <button
                key={engineId}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectEngine(engineId)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? "bg-blue-600 text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                }`}
              >
                {ENGINE_VISUAL_META[engineId].shortName}
              </button>
            );
          })}
        </div>

        {isScanningActive && (
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent}
            aria-label={m.explorer.loadingAria}
            className="rounded-xl border border-slate-200/80 bg-white p-2.5 shadow-2xs dark:border-zinc-800 dark:bg-zinc-950"
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-slate-700 dark:text-zinc-200">
                <CircleNotch
                  size={12}
                  weight="bold"
                  className="shrink-0 animate-spin text-blue-600 dark:text-blue-400"
                />
                <span className="truncate">
                  {activeEngineLabel
                    ? m.explorer.scanningEngine(activeEngineLabel)
                    : m.explorer.scanningPreparing}
                </span>
              </span>
              <span className="shrink-0 font-mono text-[11px] font-medium text-blue-600 dark:text-blue-400">
                {progressPercent}%
              </span>
            </div>

            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
              <div
                className="h-full rounded-full bg-blue-600 transition-[width] duration-150 ease-out dark:bg-blue-500"
                style={{ width: `${progressPercent}%` }}
              />
            </div>

            {scanProgress && (
              <p className="mt-1 truncate text-[10px] text-slate-400 dark:text-zinc-500">
                {m.explorer.scanProgressStats(
                  scanProgress.scannedItems,
                  scanProgress.totalItems,
                  scanProgress.discoveredSessions,
                  scanProgress.elapsedMs,
                )}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 space-y-3.5 overflow-y-auto px-2.5 pb-4">
        {loading && sessions.length === 0 ? (
          <div className="space-y-1.5 px-1" aria-label={m.explorer.loadingAria}>
            {[0, 1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className="h-14 animate-pulse rounded-xl bg-slate-200/60 p-2.5 dark:bg-zinc-800/60"
              />
            ))}
          </div>
        ) : groupedByWorkspace.length === 0 ? (
          <div className="mx-1 rounded-2xl bg-white p-5 text-center ring-1 ring-slate-200/70 dark:bg-zinc-950/60 dark:ring-zinc-800">
            <p className="text-xs font-medium text-slate-700 dark:text-zinc-200">
              {m.explorer.emptyTitle}
            </p>
            <p className="mt-1 text-xs text-slate-400 dark:text-zinc-400">
              {m.explorer.emptyDesc}
            </p>
            {(selectedEngine !== "ALL" || searchQuery.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  onSelectEngine("ALL");
                  onSearchChange("");
                }}
                className="mt-3 inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              >
                {m.explorer.resetFilters}
              </button>
            )}
          </div>
        ) : (
          <>
            {groupedByWorkspace.map(([workspaceName, groupSessions]) => (
              <section key={workspaceName} className="space-y-0.5">
                <div className="flex items-center justify-between px-2.5 pt-1 pb-1">
                  <span className="truncate text-[11px] font-medium text-slate-400 dark:text-zinc-500">
                    {workspaceName}
                  </span>
                </div>

                <div className="space-y-0.5">
                  {groupSessions.map((session) => {
                    const isSelected = session.id === selectedSessionId;
                    const engineShort = ENGINE_VISUAL_META[session.engine].shortName;
                    return (
                      <button
                        key={session.id}
                        type="button"
                        onClick={() => onSelectSession(session.id)}
                        className={`group w-full rounded-xl px-2.5 py-2 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 ${
                          isSelected
                            ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/85 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-zinc-700/80"
                            : "text-slate-700 hover:bg-slate-200/60 dark:text-zinc-300 dark:hover:bg-zinc-800/60"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h3
                            className={`truncate text-[13px] leading-snug ${
                              isSelected ? "font-semibold" : "font-medium"
                            }`}
                          >
                            {session.title}
                          </h3>
                          {session.isSample && offlineFallback && (
                            <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                              {m.explorer.sampleBadge}
                            </span>
                          )}
                        </div>

                        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-400 dark:text-zinc-500">
                          <span className="truncate">
                            {engineShort} · {m.explorer.msgsCount(session.messageCount)}
                          </span>
                          <span className="shrink-0">
                            {formatRelativeTime(session.updatedAt, locale)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}

            {remainingCount > 0 && (
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + RENDER_PAGE_STEP)}
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-white py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <CaretDown size={13} weight="bold" className="text-blue-600 dark:text-blue-400" />
                <span>{m.explorer.loadMoreSessions(remainingCount)}</span>
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );
});
