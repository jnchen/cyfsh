import type { DiscoveredSessionDetail } from "@cyfsh/protocol";
import {
  Broadcast,
  ClockCounterClockwise,
  Columns,
  DeviceMobile,
  ShareNetwork,
  SidebarSimple,
} from "@phosphor-icons/react";
import { useI18n } from "../lib/i18n";
import {
  CyfBrandMark,
  EngineBadge,
  LanguageSwitchButton,
  ThemeSwitchButton,
} from "./BrandAndBadges";

export interface OwnerTopbarProps {
  session: DiscoveredSessionDetail | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  activeShareCount: number;
  totalShareCount: number;
  pendingApprovalCount: number;
  offlineFallback: boolean;
  activeGuestUrl: string | null;
  splitPreviewOpen: boolean;
  onToggleSplitPreview: () => void;
  onOpenShareModal: () => void;
  onOpenSelfRemoteModal: () => void;
  onOpenWatchtower: () => void;
  cloudflareTunnelUrl: string | null;
  cloudflaredAvailable: boolean;
  onToggleCloudflareTunnel: () => void;
}

export function OwnerTopbar({
  session,
  sidebarOpen,
  onToggleSidebar,
  activeShareCount,
  totalShareCount,
  pendingApprovalCount,
  offlineFallback,
  activeGuestUrl,
  splitPreviewOpen,
  onToggleSplitPreview,
  onOpenShareModal,
  onOpenSelfRemoteModal,
  onOpenWatchtower,
  cloudflareTunnelUrl,
  cloudflaredAvailable,
  onToggleCloudflareTunnel,
}: OwnerTopbarProps) {
  const { locale, m } = useI18n();

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200/70 bg-white/90 px-3.5 backdrop-blur-md sm:px-5 dark:border-zinc-800/80 dark:bg-zinc-950/90">
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={m.common.toggleSidebarAria}
          title={m.common.toggleSidebarAria}
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 active:scale-[0.97] dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 ${
            sidebarOpen ? "lg:hidden" : ""
          }`}
        >
          <SidebarSimple size={18} />
        </button>

        {!sidebarOpen && (
          <div className="hidden lg:block">
            <CyfBrandMark compact />
          </div>
        )}

        {session ? (
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-sm font-semibold tracking-tight text-slate-900 sm:text-[15px] dark:text-zinc-100">
              {session.title}
            </h1>
            <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
              <EngineBadge engine={session.engine} />
              {session.workspaceName && !splitPreviewOpen && (
                <span className="max-w-[140px] truncate text-xs text-slate-400 dark:text-zinc-500">
                  {session.workspaceName}
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="lg:hidden">
            <CyfBrandMark compact />
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {offlineFallback && (
          <span
            title={m.topbar.localSandboxTitle}
            className="hidden items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 md:inline-flex dark:border-amber-500/35 dark:bg-amber-950/50 dark:text-amber-300"
          >
            {m.topbar.localSandbox}
          </span>
        )}

        {totalShareCount > 0 && (
          <button
            id="topbar-watchtower-btn"
            type="button"
            onClick={onOpenWatchtower}
            className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors whitespace-nowrap active:scale-[0.98] ${
              pendingApprovalCount > 0
                ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-500/50 dark:bg-amber-950/60 dark:text-amber-200"
                : activeShareCount > 0
                  ? "border-blue-200 bg-blue-50/80 text-blue-700 hover:bg-blue-100/70 dark:border-blue-500/40 dark:bg-blue-950/50 dark:text-blue-300"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
            }`}
          >
            {activeShareCount > 0 ? (
              <Broadcast
                size={14}
                weight="fill"
                className={
                  pendingApprovalCount > 0
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-blue-600 dark:text-blue-400"
                }
              />
            ) : (
              <ClockCounterClockwise size={14} className="text-slate-400 dark:text-zinc-400" />
            )}
            <span>
              {activeShareCount > 0
                ? m.topbar.activeSharesBtn(activeShareCount)
                : m.topbar.shareHistoryBtn(totalShareCount)}
            </span>
            {pendingApprovalCount > 0 && activeShareCount > 0 && (
              <span className="rounded-full bg-amber-500 px-1.5 py-0.2 text-[10px] font-semibold text-white">
                {pendingApprovalCount}
              </span>
            )}
          </button>
        )}

        {cloudflaredAvailable && activeShareCount > 0 && (
          <button type="button" onClick={onToggleCloudflareTunnel} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-orange-200 bg-orange-50 px-2.5 text-xs font-medium text-orange-700 hover:bg-orange-100 dark:border-orange-500/40 dark:bg-orange-950/40 dark:text-orange-300">
            <span>{cloudflareTunnelUrl ? (locale === "zh-CN" ? "CF 隧道已开" : "CF Tunnel on") : (locale === "zh-CN" ? "启动 CF 隧道" : "Start CF tunnel")}</span>
          </button>
        )}

        {activeGuestUrl && (
          <button
            type="button"
            onClick={onToggleSplitPreview}
            className={`hidden h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors whitespace-nowrap active:scale-[0.98] md:inline-flex ${
              splitPreviewOpen
                ? "border-slate-900 bg-slate-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            }`}
          >
            <Columns size={14} />
            <span>
              {splitPreviewOpen ? m.topbar.closeSplitPortal : m.topbar.splitGuestPortal}
            </span>
          </button>
        )}

        <button
          type="button"
          disabled={!session}
          onClick={onOpenSelfRemoteModal}
          className="inline-flex h-8.5 items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50/70 px-3 text-xs font-medium text-blue-700 transition-all hover:bg-blue-100/80 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap active:scale-[0.98] sm:px-3.5 dark:border-blue-500/40 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-900/50"
        >
          <DeviceMobile size={15} weight="bold" />
          <span>{m.topbar.remoteSelfBtn}</span>
        </button>

        <button
          type="button"
          disabled={!session}
          onClick={onOpenShareModal}
          className="inline-flex h-8.5 items-center gap-1.5 rounded-full bg-blue-600 px-3.5 text-xs font-medium text-white shadow-xs transition-all hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap active:scale-[0.98] sm:px-4 sm:text-[13px]"
        >
          <ShareNetwork size={15} weight="bold" />
          <span>{m.topbar.shareBtn}</span>
        </button>

        <div className="ml-0.5 flex items-center gap-0.5">
          <ThemeSwitchButton />
          <LanguageSwitchButton />
        </div>
      </div>
    </header>
  );
}
