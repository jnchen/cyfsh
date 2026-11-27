import type { AgentEngineId, EngineHealthStatus } from "@cyfsh/protocol";
import {
  ArrowSquareOut,
  ArrowsClockwise,
  Broadcast,
  Columns,
} from "@phosphor-icons/react";
import { useI18n } from "../lib/i18n";
import { CyfBrandMark, EngineHealthCapsule, LanguageSwitchButton } from "./BrandAndBadges";

export interface OwnerTopbarProps {
  engines: EngineHealthStatus[];
  selectedEngine: AgentEngineId | "ALL";
  onToggleEngine: (engine: AgentEngineId) => void;
  activeShareCount: number;
  rescanning: boolean;
  offlineFallback: boolean;
  activeGuestUrl: string | null;
  splitPreviewOpen: boolean;
  onToggleSplitPreview: () => void;
  onOpenWatchtowerTab: () => void;
  onRescan: () => void;
}

export function OwnerTopbar({
  engines,
  selectedEngine,
  onToggleEngine,
  activeShareCount,
  rescanning,
  offlineFallback,
  activeGuestUrl,
  splitPreviewOpen,
  onToggleSplitPreview,
  onOpenWatchtowerTab,
  onRescan,
}: OwnerTopbarProps) {
  const { m } = useI18n();

  return (
    <header className="flex h-[60px] shrink-0 items-center justify-between gap-4 border-b border-zinc-800/80 bg-zinc-950/95 px-4">
      <div className="flex min-w-0 items-center gap-3 overflow-x-auto py-1">
        <CyfBrandMark />
        <div className="h-4 w-px shrink-0 bg-zinc-800" aria-hidden="true" />
        <nav
          aria-label={m.topbar.engineHealthAria}
          className="flex items-center gap-1.5 whitespace-nowrap"
        >
          {engines.map((eng) => (
            <EngineHealthCapsule
              key={eng.engine}
              status={eng}
              activeFilter={selectedEngine === eng.engine}
              onSelectEngine={onToggleEngine}
            />
          ))}
        </nav>
      </div>

      <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
        {offlineFallback && (
          <span
            title={m.topbar.localSandboxTitle}
            className="hidden items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-950/60 px-2.5 py-1 font-mono text-[11px] font-medium text-amber-300 md:inline-flex"
          >
            {m.topbar.localSandbox}
          </span>
        )}

        <button
          type="button"
          onClick={onOpenWatchtowerTab}
          className={`inline-flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-medium transition-colors whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
            activeShareCount > 0
              ? "border-emerald-500/45 bg-emerald-950/60 text-emerald-200 hover:border-emerald-400"
              : "border-zinc-800 bg-zinc-900/90 text-zinc-300 hover:border-zinc-700"
          }`}
        >
          <Broadcast
            size={14}
            weight={activeShareCount > 0 ? "fill" : "regular"}
            className={activeShareCount > 0 ? "text-emerald-400" : "text-zinc-400"}
          />
          <span>{m.topbar.activeLinks}</span>
          <span
            className={`rounded-full px-1.5 py-0.2 font-mono text-[11px] ${
              activeShareCount > 0
                ? "bg-emerald-500 text-zinc-950 font-semibold"
                : "bg-zinc-800 text-zinc-300"
            }`}
          >
            {activeShareCount}
          </span>
        </button>

        {activeGuestUrl && (
          <>
            <button
              type="button"
              onClick={onToggleSplitPreview}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                splitPreviewOpen
                  ? "border-emerald-500/60 bg-emerald-500 text-zinc-950 font-semibold"
                  : "border-zinc-700/90 bg-zinc-900 text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800"
              }`}
            >
              <Columns size={14} weight="bold" />
              <span>
                {splitPreviewOpen ? m.topbar.closeSplitPortal : m.topbar.splitGuestPortal}
              </span>
            </button>

            <a
              href={activeGuestUrl}
              target="_blank"
              rel="noreferrer"
              className="hidden h-8 items-center gap-1.5 rounded-lg border border-zinc-700/90 bg-zinc-900 px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:bg-zinc-800 whitespace-nowrap sm:inline-flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
            >
              <ArrowSquareOut size={14} />
              <span>{m.topbar.guestTab}</span>
            </a>
          </>
        )}

        <button
          type="button"
          onClick={onRescan}
          disabled={rescanning}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-700/90 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:bg-zinc-800 disabled:opacity-60 whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
        >
          <ArrowsClockwise size={14} className={rescanning ? "animate-spin text-emerald-400" : ""} />
          <span>{m.topbar.rescan}</span>
        </button>

        <LanguageSwitchButton />
      </div>
    </header>
  );
}
