import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type {
  AgentEngineId,
  ContextMode,
  CreateShareRequest,
  DiscoveredSession,
  DiscoveredSessionDetail,
  DiscoveryScanProgress,
  ShareAudience,
  ShareRecord,
  WatchtowerSnapshot,
} from "@cyfsh/protocol";
import {
  clearEndedOwnerShares,
  createOwnerShare,
  decidePendingApproval,
  deleteOwnerShare,
  fetchOwnerNetworkInfo,
  fetchOwnerShares,
  fetchSessionDetail,
  fetchWatchtowerSnapshot,
  postOwnerWhisper,
  revokeOwnerShare,
  streamDiscoveryOverview,
  startOwnerCloudflareTunnel,
  stopOwnerCloudflareTunnel,
  subscribeWatchtowerStream,
} from "../lib/api";
import {
  buildFullShareUrl,
  getOwnerShareSecret,
  isShareLive,
  loadSavedPublicOrigin,
} from "../lib/format";
import { useI18n } from "../lib/i18n";
import { GuestEphemeralPortal } from "./GuestEphemeralPortal";
import { LiveWatchtowerPanel } from "./LiveWatchtowerPanel";
import { MintCYFPanel } from "./MintCYFPanel";
import { OwnerTopbar } from "./OwnerTopbar";
import { SessionExplorerPane } from "./SessionExplorerPane";
import { SessionTranscriptPane } from "./SessionTranscriptPane";

export function OwnerStudioView() {
  const { m } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const reduceMotion = Boolean(prefersReducedMotion);

  const [sessions, setSessions] = useState<DiscoveredSession[]>([]);
  const [discoveryLoading, setDiscoveryLoading] = useState(true);
  const [rescanning, setRescanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<DiscoveryScanProgress | null>(null);
  const [offlineFallback, setOfflineFallback] = useState(false);
  const [remoteRestricted, setRemoteRestricted] = useState(false);
  const [remoteJumpUrl, setRemoteJumpUrl] = useState("");

  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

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
      modeParam === "MODE_C_FULL_FORK"
    ) {
      return modeParam;
    }
    return "MODE_A_BLIND_CAPSULE";
  });
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
  const [approvedCapsule, setApprovedCapsule] = useState("");

  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareModalAudience, setShareModalAudience] = useState<ShareAudience>("TEAMMATE");
  const [pickingMode, setPickingMode] = useState<boolean>(
    () => initialParams.get("mode") === "MODE_B_CHERRY_PICK",
  );
  const [watchtowerOpen, setWatchtowerOpen] = useState<boolean>(
    () => initialParams.get("tab") === "watchtower",
  );

  const [shares, setShares] = useState<ShareRecord[]>([]);
  const [activeShareId, setActiveShareId] = useState<string | null>(null);
  const [watchtowerSnapshot, setWatchtowerSnapshot] = useState<WatchtowerSnapshot | null>(null);
  const [watchtowerLoading, setWatchtowerLoading] = useState(false);
  const [latestMintedUrl, setLatestMintedUrl] = useState<string | null>(null);
  const [preferredShareOrigin, setPreferredShareOrigin] = useState<string>(() =>
    loadSavedPublicOrigin(),
  );
  const [cloudflaredAvailable, setCloudflaredAvailable] = useState(false);
  const [minting, setMinting] = useState(false);
  const [cloudflareTunnelUrl, setCloudflareTunnelUrl] = useState<string | null>(null);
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
      let lastProgTs = 0;
      const [overview, ownerShares] = await Promise.all([
        streamDiscoveryOverview(rescan, (prog) => {
          const now = performance.now();
          if (prog.phase === "completed" || now - lastProgTs >= 80) {
            lastProgTs = now;
            setScanProgress(prog);
          }
        }),
        fetchOwnerShares(),
      ]);
      setSessions(overview.sessions);
      setOfflineFallback(overview.offlineFallback);
      setRemoteRestricted(Boolean(overview.remoteRestricted));
      setShares(ownerShares);

      const resolvedInitialSessionId = overview.sessions[0]?.id ?? null;

      setSelectedSessionId((prev) => {
        if (prev && overview.sessions.some((s) => s.id === prev)) {
          return prev;
        }
        return resolvedInitialSessionId;
      });

      setActiveShareId((prev) => {
        if (prev && ownerShares.some((s) => s.shareId === prev)) {
          return prev;
        }
        const sessionLive = resolvedInitialSessionId
          ? ownerShares.find(
              (s) =>
                s.discoveredSessionId === resolvedInitialSessionId &&
                (s.status === "ACTIVE" || s.status === "AWAITING_APPROVAL" || s.status === "PAUSED"),
            )
          : undefined;
        const firstLive =
          sessionLive ??
          ownerShares.find(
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
    void fetchOwnerNetworkInfo().then((info) => {
      setCloudflaredAvailable(info.cloudflaredAvailable === true);
      const saved = loadSavedPublicOrigin();
      const autoOrigin = saved || info.publicBaseUrl || info.preferredOrigin || "";
      if (autoOrigin) {
        setPreferredShareOrigin(autoOrigin);
      }
    });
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
    () => shares.filter((s) => isShareLive(s)).length,
    [shares],
  );

  const pendingApprovalCount = useMemo(() => {
    if (!watchtowerSnapshot || !isShareLive(watchtowerSnapshot.share)) {
      return 0;
    }
    return watchtowerSnapshot.pendingApprovals.filter((p) => p.status === "PENDING").length;
  }, [watchtowerSnapshot]);

  const currentSessionShare = useMemo(() => {
    if (!selectedSessionId) return null;
    const matching = shares.filter((s) => s.discoveredSessionId === selectedSessionId);
    if (matching.length === 0) return null;
    if (activeShareId) {
      const explicitMatch = matching.find((s) => s.shareId === activeShareId);
      if (explicitMatch && isShareLive(explicitMatch)) return explicitMatch;
    }
    return matching.find((s) => isShareLive(s)) ?? matching[0] ?? null;
  }, [shares, selectedSessionId, activeShareId]);

  const currentSessionLiveShare =
    currentSessionShare && isShareLive(currentSessionShare) ? currentSessionShare : null;
  const currentSessionShareId = currentSessionLiveShare?.shareId ?? null;
  const currentSessionGuestSecret = currentSessionShareId
    ? getOwnerShareSecret(currentSessionShareId)
    : "";
  const currentSessionGuestUrl = useMemo(() => {
    if (!currentSessionShareId) return null;
    if (latestMintedUrl && latestMintedUrl.includes(currentSessionShareId)) {
      return latestMintedUrl;
    }
    return buildFullShareUrl(
      currentSessionShareId,
      `/s/${currentSessionShareId}`,
      currentSessionGuestSecret,
      preferredShareOrigin,
    );
  }, [currentSessionShareId, currentSessionGuestSecret, latestMintedUrl, preferredShareOrigin]);

  const syncShareSelectionForSession = useCallback(
    (nextSessionId: string | null) => {
      if (!nextSessionId) return;
      const matching = shares.filter((s) => s.discoveredSessionId === nextSessionId);
      const preferred =
        matching.find(
          (s) => s.status === "ACTIVE" || s.status === "AWAITING_APPROVAL" || s.status === "PAUSED",
        ) ?? matching[0];
      if (preferred) {
        setActiveShareId(preferred.shareId);
      } else {
        setSplitPreviewOpen(false);
      }
    },
    [shares],
  );

  const handleSelectEngine = useCallback(
    (nextEngine: AgentEngineId | "ALL") => {
      setSelectedEngine(nextEngine);
      if (nextEngine !== "ALL") {
        setSelectedSessionId((prevId) => {
          const current = sessions.find((s) => s.id === prevId);
          if (current && current.engine === nextEngine) {
            return prevId;
          }
          const nextId = sessions.find((s) => s.engine === nextEngine)?.id ?? prevId;
          syncShareSelectionForSession(nextId);
          return nextId;
        });
      }
    },
    [sessions, syncShareSelectionForSession],
  );
  const handleToggleSidebar = useCallback(() => {
    if (window.innerWidth < 1024) {
      setMobileSidebarOpen((prev) => !prev);
    } else {
      setDesktopSidebarOpen((prev) => !prev);
    }
  }, []);

  const handleToggleMessage = useCallback((msgId: string) => {
    setSelectedMessageIds((prev) =>
      prev.includes(msgId) ? prev.filter((id) => id !== msgId) : [...prev, msgId],
    );
  }, []);

  const handleSelectAllMessages = useCallback(() => {
    if (!sessionDetail) return;
    setSelectedMessageIds(
      sessionDetail.messages
        .filter((msg) => msg.role === "user" || msg.role === "assistant")
        .map((msg) => msg.id),
    );
  }, [sessionDetail]);

  const handleClearSelectedMessages = useCallback(() => {
    setSelectedMessageIds([]);
  }, []);

  const handleFinishPicking = useCallback(() => {
    setPickingMode(false);
    setShareModalOpen(true);
  }, []);

  const handleCancelPicking = useCallback(() => {
    setPickingMode(false);
  }, []);

  const handleSelectSessionDesktop = useCallback(
    (id: string) => {
      setSelectedSessionId(id);
      setPickingMode(false);
      syncShareSelectionForSession(id);
    },
    [syncShareSelectionForSession],
  );

  const handleSelectSessionMobile = useCallback(
    (id: string) => {
      setSelectedSessionId(id);
      setPickingMode(false);
      setMobileSidebarOpen(false);
      syncShareSelectionForSession(id);
    },
    [syncShareSelectionForSession],
  );

  const handleSelectShareFromWatchtower = useCallback(
    (targetShareId: string) => {
      setActiveShareId(targetShareId);
      const matchedShare = shares.find((s) => s.shareId === targetShareId);
      if (
        matchedShare &&
        sessions.some((sess) => sess.id === matchedShare.discoveredSessionId)
      ) {
        setSelectedSessionId(matchedShare.discoveredSessionId);
      }
    },
    [shares, sessions],
  );

  const handleToggleSplitFromWatchtower = useCallback(() => {
    setSplitPreviewOpen((prev) => {
      const nextOpen = !prev;
      if (nextOpen && activeShareId) {
        const matchedShare = shares.find((s) => s.shareId === activeShareId);
        if (
          matchedShare &&
          sessions.some((sess) => sess.id === matchedShare.discoveredSessionId)
        ) {
          setSelectedSessionId(matchedShare.discoveredSessionId);
        }
      }
      return nextOpen;
    });
  }, [activeShareId, shares, sessions]);

  const handleRescan = useCallback(() => {
    void loadDiscoveryAndShares(true);
  }, [loadDiscoveryAndShares]);

  const handleCloseDesktopSidebar = useCallback(() => {
    setDesktopSidebarOpen(false);
  }, []);

  const handleCloseMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(false);
  }, []);

  const handleMintShare = async (req: CreateShareRequest): Promise<boolean> => {
    setMintError(null);
    setMinting(true);
    try {
      const created = await createOwnerShare(req);
      const fullUrl = buildFullShareUrl(
        created.share.shareId,
        created.shareUrlPath,
        created.ephemeralSecret,
        preferredShareOrigin,
      );
      setLatestMintedUrl(fullUrl);
      setShares((prev) => [
        created.share,
        ...prev.filter((s) => s.shareId !== created.share.shareId),
      ]);
      setActiveShareId(created.share.shareId);
      if (req.startCloudflareTunnel) {
        try {
          const tunnel = await startOwnerCloudflareTunnel(created.share.shareId);
          setCloudflareTunnelUrl(tunnel.url);
          if (tunnel.url) {
            const origin = new URL(tunnel.url).origin;
            setPreferredShareOrigin(origin);
            setLatestMintedUrl(buildFullShareUrl(created.share.shareId, created.shareUrlPath, created.ephemeralSecret, origin));
          }
        } catch (err) {
          setMintError(err instanceof Error ? err.message : "Cloudflare Tunnel failed");
        }
      }
      setPickingMode(false);
      const snap = await fetchWatchtowerSnapshot(created.share.shareId);
      setWatchtowerSnapshot(snap);
      return true;
    } catch (err) {
      setMintError(err instanceof Error ? err.message : m.studio.mintFailedFallback);
      return false;
    } finally {
      setMinting(false);
    }
  };

  const handleRevoke = async () => {
    if (!activeShareId) return;
    const snap = await revokeOwnerShare(activeShareId);
    await stopOwnerCloudflareTunnel(activeShareId).catch(() => undefined);
    setCloudflareTunnelUrl(null);
    setWatchtowerSnapshot(snap);
    setShares((prev) => prev.map((s) => (s.shareId === snap.share.shareId ? snap.share : s)));
    if (currentSessionShareId === activeShareId) {
      setSplitPreviewOpen(false);
    }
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

  const applyRemainingShares = (remaining: ShareRecord[], deletedIds: Set<string>) => {
    setShares(remaining);
    if (latestMintedUrl) {
      for (const id of deletedIds) {
        if (latestMintedUrl.includes(id)) {
          setLatestMintedUrl(null);
          break;
        }
      }
    }
    if (remaining.length === 0) {
      setActiveShareId(null);
      setWatchtowerSnapshot(null);
      setSplitPreviewOpen(false);
      return;
    }
    if (!activeShareId || deletedIds.has(activeShareId)) {
      const nextPreferred =
        remaining.find((s) => isShareLive(s)) ?? remaining[0] ?? null;
      setActiveShareId(nextPreferred?.shareId ?? null);
      if (!nextPreferred) {
        setWatchtowerSnapshot(null);
      }
    }
  };

  const handleDeleteShare = async (targetShareId: string) => {
    const remaining = await deleteOwnerShare(targetShareId);
    applyRemainingShares(remaining, new Set([targetShareId]));
  };

  const handleClearEndedShares = async () => {
    const endedIds = new Set(
      shares.filter((s) => !isShareLive(s)).map((s) => s.shareId),
    );
    const remaining = await clearEndedOwnerShares();
    applyRemainingShares(remaining, endedIds);
  };

  if (remoteRestricted) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#f7f8fa] p-4 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100">
        <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-7 shadow-sm ring-1 ring-slate-200/80 dark:bg-zinc-900 dark:ring-zinc-800">
          <h1 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
            {m.studio.remoteGuardTitle}
          </h1>
          <p className="text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
            {m.studio.remoteGuardDesc}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const raw = remoteJumpUrl.trim();
              if (!raw) return;
              try {
                const parsed = new URL(raw, window.location.origin);
                window.location.href = `${parsed.pathname}${parsed.search}${parsed.hash}`;
              } catch {
                window.location.href = raw.startsWith("/") ? raw : `/s/${raw}`;
              }
            }}
            className="space-y-3"
          >
            <input
              type="text"
              required
              value={remoteJumpUrl}
              onChange={(e) => setRemoteJumpUrl(e.target.value)}
              placeholder={m.studio.remoteLinkPlaceholder}
              className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
            <button
              type="submit"
              className="flex h-10 w-full items-center justify-center rounded-xl bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700"
            >
              {m.studio.remoteOpenBtn}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-white text-slate-900 dark:bg-zinc-950 dark:text-zinc-100">
      {desktopSidebarOpen && (
        <div className="relative z-20 hidden h-full w-[276px] shrink-0 lg:block">
          <SessionExplorerPane
            sessions={sessions}
            loading={discoveryLoading}
            rescanning={rescanning}
            scanProgress={scanProgress}
            offlineFallback={offlineFallback}
            selectedSessionId={selectedSessionId}
            selectedEngine={selectedEngine}
            searchQuery={searchQuery}
            onSelectEngine={handleSelectEngine}
            onSearchChange={setSearchQuery}
            onSelectSession={handleSelectSessionDesktop}
            onRescan={handleRescan}
            onCloseSidebar={handleCloseDesktopSidebar}
          />
        </div>
      )}

      <AnimatePresence>
        {mobileSidebarOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <motion.div
              initial={reduceMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={reduceMotion ? undefined : { opacity: 0 }}
              onClick={handleCloseMobileSidebar}
              className="fixed inset-0 bg-slate-900/30 backdrop-blur-[1px] dark:bg-black/60"
            />
            <motion.div
              initial={reduceMotion ? false : { x: "-100%" }}
              animate={{ x: 0 }}
              exit={reduceMotion ? undefined : { x: "-100%" }}
              transition={{ type: "spring", stiffness: 380, damping: 34 }}
              className="relative z-10 h-full w-[288px] max-w-[85vw]"
            >
              <SessionExplorerPane
                sessions={sessions}
                loading={discoveryLoading}
                rescanning={rescanning}
                scanProgress={scanProgress}
                offlineFallback={offlineFallback}
                selectedSessionId={selectedSessionId}
                selectedEngine={selectedEngine}
                searchQuery={searchQuery}
                onSelectEngine={handleSelectEngine}
                onSearchChange={setSearchQuery}
                onSelectSession={handleSelectSessionMobile}
                onRescan={handleRescan}
                onCloseSidebar={handleCloseMobileSidebar}
              />
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <div className="flex min-w-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <OwnerTopbar
            session={sessionDetail}
            sidebarOpen={desktopSidebarOpen}
            onToggleSidebar={handleToggleSidebar}
            activeShareCount={activeShareCount}
            totalShareCount={shares.length}
            pendingApprovalCount={pendingApprovalCount}
            offlineFallback={offlineFallback}
            activeGuestUrl={currentSessionGuestUrl}
            splitPreviewOpen={splitPreviewOpen && Boolean(currentSessionShareId)}
            onToggleSplitPreview={() => setSplitPreviewOpen((prev) => !prev)}
            onOpenShareModal={() => {
              setShareModalAudience("TEAMMATE");
              setShareModalOpen(true);
            }}
            onOpenSelfRemoteModal={() => {
              setShareModalAudience("SELF_REMOTE");
              setShareModalOpen(true);
            }}
            onOpenWatchtower={() => setWatchtowerOpen(true)}
            cloudflareTunnelUrl={cloudflareTunnelUrl}
            cloudflaredAvailable={cloudflaredAvailable}
            onToggleCloudflareTunnel={() => {
              if (!activeShareId) return;
              if (cloudflareTunnelUrl) {
                void stopOwnerCloudflareTunnel(activeShareId).then(() => setCloudflareTunnelUrl(null));
              } else {
                void startOwnerCloudflareTunnel(activeShareId).then((tunnel) => {
                  setCloudflareTunnelUrl(tunnel.url);
                  if (tunnel.url) setPreferredShareOrigin(new URL(tunnel.url).origin);
                }).catch((err) => setMintError(err instanceof Error ? err.message : "Cloudflare Tunnel failed"));
              }
            }}
          />

          <SessionTranscriptPane
            session={sessionDetail}
            loading={detailLoading}
            pickingMode={pickingMode}
            selectedMessageIds={selectedMessageIds}
            onToggleMessage={handleToggleMessage}
            onSelectAllMessages={handleSelectAllMessages}
            onClearSelectedMessages={handleClearSelectedMessages}
            onFinishPicking={handleFinishPicking}
            onCancelPicking={handleCancelPicking}
          />
        </div>

        {splitPreviewOpen && currentSessionShareId && (
          <div className="h-[52dvh] shrink-0 border-t border-slate-200 lg:h-full lg:w-[440px] lg:border-t-0 lg:border-l xl:w-[500px] 2xl:w-[580px] dark:border-zinc-800">
            <GuestEphemeralPortal
              shareId={currentSessionShareId}
              initialSecret={
                currentSessionGuestUrl?.split("#")[1] ??
                getOwnerShareSecret(currentSessionShareId)
              }
              embedded
              onCloseEmbedded={() => setSplitPreviewOpen(false)}
            />
          </div>
        )}
      </div>

      <MintCYFPanel
        open={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        initialAudience={shareModalAudience}
        defaultShareOrigin={preferredShareOrigin}
        cloudflaredAvailable={cloudflaredAvailable}
        onShareOriginChange={setPreferredShareOrigin}
        session={sessionDetail}
        contextMode={contextMode}
        onContextModeChange={setContextMode}
        selectedMessageIds={selectedMessageIds}
        onStartPickingMessages={() => {
          setContextMode("MODE_B_CHERRY_PICK");
          setShareModalOpen(false);
          setPickingMode(true);
        }}
        approvedCapsule={approvedCapsule}
        onApprovedCapsuleChange={setApprovedCapsule}
        onResetCapsule={() => setApprovedCapsule(sessionDetail?.suggestedCapsule ?? "")}
        minting={minting}
        mintError={mintError}
        mintedUrl={
          latestMintedUrl && currentSessionShareId && latestMintedUrl.includes(currentSessionShareId)
            ? latestMintedUrl
            : null
        }
        onMintShare={handleMintShare}
        onOpenAuditDrawer={() => setWatchtowerOpen(true)}
        onOpenSplitPreview={() => setSplitPreviewOpen(true)}
      />

      <LiveWatchtowerPanel
        open={watchtowerOpen}
        onClose={() => setWatchtowerOpen(false)}
        shares={shares}
        activeShareId={activeShareId}
        onSelectShareId={handleSelectShareFromWatchtower}
        snapshot={watchtowerSnapshot}
        loading={watchtowerLoading}
        latestSecretUrl={latestMintedUrl}
        preferredOrigin={preferredShareOrigin}
        splitPreviewOpen={splitPreviewOpen && activeShareId === currentSessionShareId}
        onToggleSplitPreview={handleToggleSplitFromWatchtower}
        onRevoke={handleRevoke}
        onDecision={handleDecision}
        onWhisper={handleWhisper}
        onDeleteShare={handleDeleteShare}
        onClearEndedShares={handleClearEndedShares}
      />
    </div>
  );
}
