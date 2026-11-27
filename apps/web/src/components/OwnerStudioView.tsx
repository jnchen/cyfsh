import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type {
  AgentEngineId,
  ContextMode,
  CreateShareRequest,
  DiscoveredSession,
  DiscoveredSessionDetail,
  DiscoveryScanProgress,
  EngineHealthStatus,
  MergeResolution,
  ShareRecord,
  WatchtowerSnapshot,
} from "@cyfsh/protocol";
import { Broadcast, PlusCircle } from "@phosphor-icons/react";
import {
  createOwnerShare,
  decidePendingApproval,
  fetchOwnerShares,
  fetchSessionDetail,
  fetchWatchtowerSnapshot,
  mergeOwnerShare,
  postOwnerWhisper,
  revokeOwnerShare,
  streamDiscoveryOverview,
  subscribeWatchtowerStream,
} from "../lib/api";
import { buildFullShareUrl, getOwnerShareSecret } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { GuestEphemeralPortal } from "./GuestEphemeralPortal";
import { LiveWatchtowerPanel } from "./LiveWatchtowerPanel";
import { MintCYFPanel } from "./MintCYFPanel";
import { OwnerTopbar } from "./OwnerTopbar";
import { SessionExplorerPane } from "./SessionExplorerPane";
import { SessionTranscriptPane } from "./SessionTranscriptPane";

type RightDrawerTab = "MINT" | "WATCHTOWER";
type MobileSectionTab = "EXPLORER" | "TRANSCRIPT" | "CONTROL";

export function OwnerStudioView() {
  const { m } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const reduceMotion = Boolean(prefersReducedMotion);

  const [engines, setEngines] = useState<EngineHealthStatus[]>([]);
  const [sessions, setSessions] = useState<DiscoveredSession[]>([]);
  const [discoveryLoading, setDiscoveryLoading] = useState(true);
  const [rescanning, setRescanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<DiscoveryScanProgress | null>(null);
  const [lastScanMeta, setLastScanMeta] = useState<{
    elapsedMs: number;
    fromCache: boolean;
  } | null>(null);
  const [offlineFallback, setOfflineFallback] = useState(false);

  const [selectedEngine, setSelectedEngine] = useState<AgentEngineId | "ALL">("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionDetail, setSessionDetail] = useState<DiscoveredSessionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const initialParams = useMemo(
    () => new URLSearchParams(window.location.search),
    [],
  );

  const [contextMode, setContextMode] = useState<ContextMode>(() => {
    const modeParam = initialParams.get("mode");
    if (
      modeParam === "MODE_A_BLIND_CAPSULE" ||
      modeParam === "MODE_B_CHERRY_PICK" ||
      modeParam === "MODE_C_FULL_FORK" ||
      modeParam === "MODE_D_CLEAN_INTERVIEW"
    ) {
      return modeParam;
    }
    return "MODE_A_BLIND_CAPSULE";
  });
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
  const [approvedCapsule, setApprovedCapsule] = useState("");

  const [rightTab, setRightTab] = useState<RightDrawerTab>(() =>
    initialParams.get("tab") === "watchtower" ? "WATCHTOWER" : "MINT",
  );
  const [mobileSection, setMobileSection] = useState<MobileSectionTab>("EXPLORER");

  const [shares, setShares] = useState<ShareRecord[]>([]);
  const [activeShareId, setActiveShareId] = useState<string | null>(null);
  const [watchtowerSnapshot, setWatchtowerSnapshot] = useState<WatchtowerSnapshot | null>(null);
  const [watchtowerLoading, setWatchtowerLoading] = useState(false);
  const [latestMintedUrl, setLatestMintedUrl] = useState<string | null>(null);
  const [minting, setMinting] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);

  const [splitPreviewOpen, setSplitPreviewOpen] = useState<boolean>(
    () => initialParams.get("split") === "1",
  );

  const loadDiscoveryAndShares = useCallback(async (rescan = false) => {
    if (rescan) {
      setRescanning(true);
    } else {
      setDiscoveryLoading(true);
    }
    setScanProgress({
      phase: "discovering_files",
      scannedItems: 0,
      totalItems: 0,
      discoveredSessions: 0,
      percent: 4,
      elapsedMs: 0,
    });
    try {
      const [overview, ownerShares] = await Promise.all([
        streamDiscoveryOverview(rescan, (prog) => {
          setScanProgress(prog);
        }),
        fetchOwnerShares(),
      ]);
      setEngines(overview.engines);
      setSessions(overview.sessions);
      setOfflineFallback(overview.offlineFallback);
      if (overview.elapsedMs !== undefined) {
        setLastScanMeta({
          elapsedMs: overview.elapsedMs,
          fromCache: Boolean(overview.fromCache),
        });
      }
      setShares(ownerShares);

      setSelectedSessionId((prev) => {
        if (prev && overview.sessions.some((s) => s.id === prev)) {
          return prev;
        }
        return overview.sessions[0]?.id ?? null;
      });

      setActiveShareId((prev) => {
        if (prev && ownerShares.some((s) => s.shareId === prev)) {
          return prev;
        }
        const firstLive = ownerShares.find(
          (s) => s.status === "ACTIVE" || s.status === "AWAITING_APPROVAL" || s.status === "PAUSED",
        );
        return firstLive?.shareId ?? ownerShares[0]?.shareId ?? null;
      });
    } finally {
      setDiscoveryLoading(false);
      setRescanning(false);
      setScanProgress(null);
    }
  }, []);

  useEffect(() => {
    void loadDiscoveryAndShares(false);
  }, [loadDiscoveryAndShares]);

  useEffect(() => {
    if (!selectedSessionId) {
      setSessionDetail(null);
      return;
    }
    let active = true;
    setDetailLoading(true);
    void fetchSessionDetail(selectedSessionId)
      .then((detail) => {
        if (!active) return;
        setSessionDetail(detail);
        setApprovedCapsule(detail.suggestedCapsule ?? "");
        const defaultPick = detail.messages
          .filter((msg) => msg.role === "user" || msg.role === "assistant")
          .slice(-2)
          .map((msg) => msg.id);
        setSelectedMessageIds(defaultPick);
      })
      .catch(() => {
        if (active) setSessionDetail(null);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedSessionId]);

  const refreshWatchtower = useCallback(async (targetShareId: string) => {
    try {
      const snap = await fetchWatchtowerSnapshot(targetShareId);
      setWatchtowerSnapshot(snap);
      setShares((prev) => {
        const exists = prev.some((s) => s.shareId === snap.share.shareId);
        if (!exists) return [snap.share, ...prev];
        return prev.map((s) => (s.shareId === snap.share.shareId ? snap.share : s));
      });
    } catch {
      // Keep last valid snapshot if transient network hiccup occurs
    }
  }, []);

  useEffect(() => {
    if (!activeShareId) {
      setWatchtowerSnapshot(null);
      return;
    }
    let cancelled = false;
    setWatchtowerLoading(true);
    void fetchWatchtowerSnapshot(activeShareId)
      .then((snap) => {
        if (!cancelled) setWatchtowerSnapshot(snap);
      })
      .catch(() => {
        if (!cancelled) setWatchtowerSnapshot(null);
      })
      .finally(() => {
        if (!cancelled) setWatchtowerLoading(false);
      });

    const unsubscribe = subscribeWatchtowerStream(
      activeShareId,
      (liveSnap) => {
        if (cancelled) return;
        setWatchtowerSnapshot(liveSnap);
        setShares((prev) => {
          const exists = prev.some((s) => s.shareId === liveSnap.share.shareId);
          if (!exists) return [liveSnap.share, ...prev];
          return prev.map((s) => (s.shareId === liveSnap.share.shareId ? liveSnap.share : s));
        });
      },
      () => {
        if (!cancelled) {
          void refreshWatchtower(activeShareId);
        }
      },
    );

    const pollTimer = window.setInterval(() => {
      if (!cancelled) {
        void refreshWatchtower(activeShareId);
      }
    }, 2500);

    return () => {
      cancelled = true;
      unsubscribe();
      window.clearInterval(pollTimer);
    };
  }, [activeShareId, refreshWatchtower]);

  const activeShareCount = useMemo(
    () =>
      shares.filter(
        (s) => s.status === "ACTIVE" || s.status === "AWAITING_APPROVAL" || s.status === "PAUSED",
      ).length,
    [shares],
  );

  const pendingApprovalCount = useMemo(
    () =>
      watchtowerSnapshot?.pendingApprovals.filter((p) => p.status === "PENDING").length ?? 0,
    [watchtowerSnapshot],
  );

  const activeGuestSecret = activeShareId ? getOwnerShareSecret(activeShareId) : "";
  const activeGuestUrl = useMemo(() => {
    if (!activeShareId) return null;
    if (latestMintedUrl && latestMintedUrl.includes(activeShareId)) {
      return latestMintedUrl;
    }
    return buildFullShareUrl(activeShareId, `/s/${activeShareId}`, activeGuestSecret);
  }, [activeShareId, activeGuestSecret, latestMintedUrl]);

  const handleToggleEngineFromTopbar = (engine: AgentEngineId) => {
    setSelectedEngine((prev) => (prev === engine ? "ALL" : engine));
  };

  const handleToggleMessage = (msgId: string) => {
    setSelectedMessageIds((prev) =>
      prev.includes(msgId) ? prev.filter((id) => id !== msgId) : [...prev, msgId],
    );
  };

  const handleSelectAllMessages = () => {
    if (!sessionDetail) return;
    setSelectedMessageIds(
      sessionDetail.messages
        .filter((msg) => msg.role === "user" || msg.role === "assistant")
        .map((msg) => msg.id),
    );
  };

  const handleMintShare = async (req: CreateShareRequest) => {
    setMintError(null);
    setMinting(true);
    try {
      const created = await createOwnerShare(req);
      const fullUrl = buildFullShareUrl(
        created.share.shareId,
        created.shareUrlPath,
        created.ephemeralSecret,
      );
      setLatestMintedUrl(fullUrl);
      setShares((prev) => [
        created.share,
        ...prev.filter((s) => s.shareId !== created.share.shareId),
      ]);
      setActiveShareId(created.share.shareId);
      setRightTab("WATCHTOWER");
      setMobileSection("CONTROL");
      const snap = await fetchWatchtowerSnapshot(created.share.shareId);
      setWatchtowerSnapshot(snap);
    } catch (err) {
      setMintError(err instanceof Error ? err.message : m.studio.mintFailedFallback);
    } finally {
      setMinting(false);
    }
  };

  const handleRevoke = async () => {
    if (!activeShareId) return;
    const snap = await revokeOwnerShare(activeShareId);
    setWatchtowerSnapshot(snap);
    setShares((prev) => prev.map((s) => (s.shareId === snap.share.shareId ? snap.share : s)));
  };

  const handleDecision = async (
    requestId: string,
    decision: "ALLOW_ONCE" | "REJECT",
    note?: string,
  ) => {
    if (!activeShareId) return;
    const snap = await decidePendingApproval(activeShareId, requestId, { decision, note });
    setWatchtowerSnapshot(snap);
    setShares((prev) => prev.map((s) => (s.shareId === snap.share.shareId ? snap.share : s)));
  };

  const handleWhisper = async (message: string) => {
    if (!activeShareId) return;
    const snap = await postOwnerWhisper(activeShareId, { message });
    setWatchtowerSnapshot(snap);
  };

  const handleMerge = async (resolution: MergeResolution) => {
    if (!activeShareId) return;
    const snap = await mergeOwnerShare(activeShareId, { resolution });
    setWatchtowerSnapshot(snap);
    setShares((prev) => prev.map((s) => (s.shareId === snap.share.shareId ? snap.share : s)));
  };

  return (
    <div className="flex min-h-[100dvh] flex-col bg-zinc-950 text-zinc-100 lg:h-[100dvh] lg:overflow-hidden">
      <OwnerTopbar
        engines={engines}
        selectedEngine={selectedEngine}
        onToggleEngine={handleToggleEngineFromTopbar}
        activeShareCount={activeShareCount}
        rescanning={rescanning}
        offlineFallback={offlineFallback}
        activeGuestUrl={activeGuestUrl}
        splitPreviewOpen={splitPreviewOpen}
        onToggleSplitPreview={() => setSplitPreviewOpen((prev) => !prev)}
        onOpenWatchtowerTab={() => {
          setRightTab("WATCHTOWER");
          setMobileSection("CONTROL");
        }}
        onRescan={() => void loadDiscoveryAndShares(true)}
      />

      <div className="flex border-b border-zinc-800/80 bg-zinc-900/70 p-1.5 lg:hidden">
        {(
          [
            ["EXPLORER", m.studio.mobileSessions],
            ["TRANSCRIPT", m.studio.mobileTranscript],
            ["CONTROL", rightTab === "WATCHTOWER" ? m.studio.mobileWatchtower : m.studio.mobileMint],
          ] as const
        ).map(([tabKey, label]) => (
          <button
            key={tabKey}
            type="button"
            onClick={() => setMobileSection(tabKey)}
            className={`flex-1 rounded-lg py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              mobileSection === tabKey
                ? "bg-emerald-500 text-zinc-950"
                : "text-zinc-300 hover:text-zinc-100"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div
          className={`min-h-0 flex-1 grid-cols-1 lg:grid ${
            splitPreviewOpen
              ? "lg:grid-cols-[270px_minmax(0,1fr)_410px]"
              : "lg:grid-cols-[310px_minmax(0,1fr)_440px]"
          }`}
        >
          <div
            className={`min-h-0 ${
              mobileSection === "EXPLORER" ? "block h-[calc(100dvh-110px)]" : "hidden"
            } lg:block lg:h-full`}
          >
            <SessionExplorerPane
              sessions={sessions}
              loading={discoveryLoading}
              rescanning={rescanning}
              scanProgress={scanProgress}
              lastScanMeta={lastScanMeta}
              selectedSessionId={selectedSessionId}
              selectedEngine={selectedEngine}
              searchQuery={searchQuery}
              onSelectEngine={setSelectedEngine}
              onSearchChange={setSearchQuery}
              onSelectSession={(id) => {
                setSelectedSessionId(id);
                setMobileSection("TRANSCRIPT");
              }}
            />
          </div>

          <div
            className={`min-h-0 ${
              mobileSection === "TRANSCRIPT" ? "block h-[calc(100dvh-110px)]" : "hidden"
            } lg:block lg:h-full`}
          >
            <SessionTranscriptPane
              session={sessionDetail}
              loading={detailLoading}
              contextMode={rightTab === "MINT" ? contextMode : "MODE_A_BLIND_CAPSULE"}
              selectedMessageIds={selectedMessageIds}
              onToggleMessage={handleToggleMessage}
              onSelectAllMessages={handleSelectAllMessages}
              onClearSelectedMessages={() => setSelectedMessageIds([])}
            />
          </div>

          <aside
            aria-label={m.studio.drawerAria}
            className={`flex min-h-0 flex-col bg-zinc-900/45 ${
              mobileSection === "CONTROL" ? "h-[calc(100dvh-110px)]" : "hidden"
            } lg:flex lg:h-full`}
          >
            <div
              role="tablist"
              aria-label={m.studio.tablistAria}
              className="grid shrink-0 grid-cols-2 gap-1.5 border-b border-zinc-800/80 bg-zinc-950/75 p-2"
            >
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "MINT"}
                onClick={() => setRightTab("MINT")}
                className={`relative flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  rightTab === "MINT"
                    ? "bg-emerald-500 text-zinc-950"
                    : "border border-zinc-800/80 bg-zinc-900/70 text-zinc-300 hover:text-zinc-100"
                }`}
              >
                <PlusCircle size={15} weight="bold" />
                <span>{m.studio.mintTab}</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "WATCHTOWER"}
                onClick={() => setRightTab("WATCHTOWER")}
                className={`relative flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  rightTab === "WATCHTOWER"
                    ? "bg-emerald-500 text-zinc-950"
                    : "border border-zinc-800/80 bg-zinc-900/70 text-zinc-300 hover:text-zinc-100"
                }`}
              >
                <Broadcast size={15} weight="bold" />
                <span>{m.studio.watchtowerTab}</span>
                {pendingApprovalCount > 0 ? (
                  <span className="rounded-full bg-amber-400 px-1.5 py-0.2 font-mono text-[10px] font-bold text-zinc-950">
                    {pendingApprovalCount}
                  </span>
                ) : activeShareCount > 0 ? (
                  <span
                    className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                      rightTab === "WATCHTOWER"
                        ? "bg-zinc-950/20 text-zinc-950 font-bold"
                        : "bg-emerald-500/20 text-emerald-300"
                    }`}
                  >
                    {activeShareCount}
                  </span>
                ) : null}
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              <AnimatePresence mode="wait" initial={false}>
                {rightTab === "MINT" ? (
                  <motion.div
                    key="mint-tab"
                    initial={reduceMotion ? false : { opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={reduceMotion ? undefined : { opacity: 0, x: -8 }}
                    transition={{ type: "spring", stiffness: 380, damping: 32 }}
                  >
                    <MintCYFPanel
                      session={sessionDetail}
                      contextMode={contextMode}
                      onContextModeChange={setContextMode}
                      selectedMessageIds={selectedMessageIds}
                      approvedCapsule={approvedCapsule}
                      onApprovedCapsuleChange={setApprovedCapsule}
                      onResetCapsule={() => setApprovedCapsule(sessionDetail?.suggestedCapsule ?? "")}
                      minting={minting}
                      mintError={mintError}
                      onMintShare={handleMintShare}
                    />
                  </motion.div>
                ) : (
                  <motion.div
                    key="watchtower-tab"
                    initial={reduceMotion ? false : { opacity: 0, x: 8 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={reduceMotion ? undefined : { opacity: 0, x: 8 }}
                    transition={{ type: "spring", stiffness: 380, damping: 32 }}
                    className="h-full"
                  >
                    <LiveWatchtowerPanel
                      shares={shares}
                      activeShareId={activeShareId}
                      onSelectShareId={setActiveShareId}
                      snapshot={watchtowerSnapshot}
                      loading={watchtowerLoading}
                      latestSecretUrl={latestMintedUrl}
                      splitPreviewOpen={splitPreviewOpen}
                      onToggleSplitPreview={() => setSplitPreviewOpen((prev) => !prev)}
                      onRevoke={handleRevoke}
                      onDecision={handleDecision}
                      onWhisper={handleWhisper}
                      onMerge={handleMerge}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </aside>
        </div>

        {splitPreviewOpen && activeShareId && (
          <div className="h-[520px] shrink-0 border-t border-emerald-500/40 lg:h-full lg:w-[440px] lg:border-t-0 lg:border-l xl:w-[480px]">
            <GuestEphemeralPortal
              shareId={activeShareId}
              initialSecret={
                activeGuestUrl?.split("#")[1] ?? getOwnerShareSecret(activeShareId)
              }
              embedded
              onCloseEmbedded={() => setSplitPreviewOpen(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
