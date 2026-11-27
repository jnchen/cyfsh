import { useEffect, useMemo, useState } from "react";
import type {
  AgentEngineId,
  DiscoveredSession,
  DiscoveryScanProgress,
} from "@cyfsh/protocol";
import {
  CaretDown,
  ChatCenteredText,
  CircleNotch,
  FolderSimple,
  GitBranch,
  Lightning,
  MagnifyingGlass,
  X,
} from "@phosphor-icons/react";
import { ALL_ENGINE_IDS, ENGINE_VISUAL_META, formatRelativeTime } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { EngineBadge } from "./BrandAndBadges";

const INITIAL_RENDER_LIMIT = 80;
const RENDER_PAGE_STEP = 120;

export interface SessionExplorerPaneProps {
  sessions: DiscoveredSession[];
  loading: boolean;
  rescanning?: boolean;
  scanProgress?: DiscoveryScanProgress | null;
  lastScanMeta?: { elapsedMs: number; fromCache: boolean } | null;
  selectedSessionId: string | null;
  selectedEngine: AgentEngineId | "ALL";
  searchQuery: string;
  onSelectEngine: (engine: AgentEngineId | "ALL") => void;
  onSearchChange: (q: string) => void;
  onSelectSession: (sessionId: string) => void;
}

export function SessionExplorerPane({
  sessions,
  loading,
  rescanning = false,
  scanProgress = null,
  lastScanMeta = null,
  selectedSessionId,
  selectedEngine,
  searchQuery,
  onSelectEngine,
  onSearchChange,
  onSelectSession,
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
      const key = session.workspaceName || "default-workspace";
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
      className="flex h-full flex-col border-b border-zinc-800/80 bg-zinc-900/45 lg:border-r lg:border-b-0"
    >
      <div className="space-y-3 border-b border-zinc-800/80 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold tracking-tight text-zinc-100">
            {m.explorer.heading}
          </h2>
          <div className="flex items-center gap-1.5">
            {!isScanningActive && lastScanMeta && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-950/40 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                <Lightning size={10} weight="fill" className="text-emerald-400" />
                <span>
                  {m.explorer.scanCompletedBadge(
                    lastScanMeta.elapsedMs,
                    lastScanMeta.fromCache,
                  )}
                </span>
              </span>
            )}
            <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-300">
              {filteredSessions.length} / {sessions.length}
            </span>
          </div>
        </div>

        {isScanningActive && (
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent}
            aria-label={m.explorer.loadingAria}
            className="rounded-xl border border-emerald-500/35 bg-zinc-950/90 p-2.5 shadow-[inset_0_1px_0_rgba(16,185,129,0.12)]"
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-emerald-200">
                <CircleNotch size={12} weight="bold" className="shrink-0 animate-spin text-emerald-400" />
                <span className="truncate">
                  {activeEngineLabel
                    ? m.explorer.scanningEngine(activeEngineLabel)
                    : m.explorer.scanningPreparing}
                </span>
              </span>
              <span className="shrink-0 font-mono text-[11px] font-semibold text-emerald-300">
                {progressPercent}%
              </span>
            </div>

            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800/90">
              <div
                className="h-full rounded-full bg-emerald-400 transition-[width] duration-150 ease-out"
                style={{ width: `${progressPercent}%` }}
              />
            </div>

            {scanProgress && (
              <p className="mt-1.5 truncate font-mono text-[10px] text-zinc-400">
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

        <div className="flex flex-col gap-1.5">
          <label htmlFor="cyf-session-search" className="text-[11px] font-medium text-zinc-300">
            {m.explorer.filterLabel}
          </label>
          <div className="relative">
            <MagnifyingGlass
              size={14}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-zinc-400"
            />
            <input
              id="cyf-session-search"
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={m.explorer.filterPlaceholder}
              className="h-8 w-full rounded-lg border border-zinc-800 bg-zinc-950 pr-7 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
            />
            {searchQuery.length > 0 && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label={m.explorer.clearSearchAria}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-200"
              >
                <X size={12} />
              </button>
            )}
          </div>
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
            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
              selectedEngine === "ALL"
                ? "border-emerald-500/50 bg-emerald-500 text-zinc-950 font-semibold"
                : "border-zinc-800 bg-zinc-950/80 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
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
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? "border-emerald-500/50 bg-emerald-500 text-zinc-950 font-semibold"
                    : "border-zinc-800 bg-zinc-950/80 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                }`}
              >
                {ENGINE_VISUAL_META[engineId].shortName}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        {loading && sessions.length === 0 ? (
          <div className="space-y-2.5" aria-label={m.explorer.loadingAria}>
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-24 animate-pulse rounded-xl border border-zinc-800/70 bg-zinc-900/60 p-3"
              >
                <div className="h-3.5 w-3/4 rounded bg-zinc-800" />
                <div className="mt-3 h-3 w-1/2 rounded bg-zinc-800/80" />
                <div className="mt-3 flex gap-2">
                  <div className="h-4 w-16 rounded-full bg-zinc-800" />
                  <div className="h-4 w-20 rounded-full bg-zinc-800" />
                </div>
              </div>
            ))}
          </div>
        ) : groupedByWorkspace.length === 0 ? (
          <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-5 text-center">
            <p className="text-xs font-medium text-zinc-200">{m.explorer.emptyTitle}</p>
            <p className="mt-1 text-xs text-zinc-400">{m.explorer.emptyDesc}</p>
            {(selectedEngine !== "ALL" || searchQuery.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  onSelectEngine("ALL");
                  onSearchChange("");
                }}
                className="mt-3 inline-flex items-center rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap"
              >
                {m.explorer.resetFilters}
              </button>
            )}
          </div>
        ) : (
          <>
            {groupedByWorkspace.map(([workspaceName, groupSessions]) => (
              <section key={workspaceName} className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <div className="flex min-w-0 items-center gap-1.5 text-zinc-300">
                    <FolderSimple size={13} weight="duotone" className="shrink-0 text-emerald-400" />
                    <span className="truncate font-mono text-[11px] font-semibold">
                      {workspaceName}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-zinc-400">{groupSessions.length}</span>
                </div>

                <div className="space-y-2">
                  {groupSessions.map((session) => {
                    const isSelected = session.id === selectedSessionId;
                    return (
                      <button
                        key={session.id}
                        type="button"
                        onClick={() => onSelectSession(session.id)}
                        className={`group w-full rounded-xl border p-3 text-left transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                          isSelected
                            ? "border-emerald-500/55 bg-zinc-900 shadow-[inset_0_1px_0_rgba(16,185,129,0.16)]"
                            : "border-zinc-800/80 bg-zinc-950/75 hover:border-zinc-700 hover:bg-zinc-900/75"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="line-clamp-2 text-xs font-semibold leading-snug text-zinc-100">
                            {session.title}
                          </h3>
                          <span
                            className={`shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-semibold whitespace-nowrap ${
                              session.isSample
                                ? "border-amber-500/35 bg-amber-950/50 text-amber-300"
                                : "border-emerald-500/35 bg-emerald-950/50 text-emerald-300"
                            }`}
                          >
                            {session.isSample ? m.explorer.sampleBadge : m.explorer.localDiskBadge}
                          </span>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                          <EngineBadge engine={session.engine} />
                          {session.gitBranch && (
                            <span className="inline-flex max-w-[140px] items-center gap-1 rounded-full border border-zinc-800 bg-zinc-900/90 px-2 py-0.5 font-mono text-[10px] text-zinc-300">
                              <GitBranch size={11} className="shrink-0 text-zinc-400" />
                              <span className="truncate">{session.gitBranch}</span>
                            </span>
                          )}
                        </div>

                        <div className="mt-2.5 flex items-center justify-between text-[11px] text-zinc-400">
                          <span className="inline-flex items-center gap-1 font-mono">
                            <ChatCenteredText size={12} />
                            <span>{m.explorer.msgsCount(session.messageCount)}</span>
                          </span>
                          <span>{formatRelativeTime(session.updatedAt, locale)}</span>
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
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950/80 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-emerald-500/50 hover:bg-zinc-900 hover:text-emerald-200"
              >
                <CaretDown size={13} weight="bold" className="text-emerald-400" />
                <span>{m.explorer.loadMoreSessions(remainingCount)}</span>
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
