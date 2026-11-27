import { useCallback, useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import type { GuestBootstrapView, GuestTurnMessage } from "@cyfsh/protocol";
import {
  ArrowUp,
  CaretDown,
  CaretRight,
  ChatCircleDots,
  CheckCircle,
  ClockCountdown,
  LockKey,
  ShieldWarning,
  Sparkle,
  X,
} from "@phosphor-icons/react";
import {
  ApiHttpError,
  authenticateGuestShare,
  fetchGuestBootstrapState,
  fetchGuestPublicMeta,
  sendGuestTurnMessage,
  type GuestSharePublicMeta,
} from "../lib/api";
import {
  clearGuestSessionAuth,
  formatClockTime,
  formatCountdown,
  loadGuestSessionAuth,
  resolveAndCacheGuestSecret,
  saveGuestSessionAuth,
} from "../lib/format";
import { useI18n } from "../lib/i18n";
import {
  CyfBrandMark,
  LanguageSwitchButton,
  ThemeSwitchButton,
} from "./BrandAndBadges";
import { MarkdownRenderer } from "./MarkdownRenderer";

export interface GuestEphemeralPortalProps {
  shareId: string;
  initialSecret: string;
  embedded?: boolean;
  onCloseEmbedded?: () => void;
}

export function GuestEphemeralPortal({
  shareId,
  initialSecret,
  embedded = false,
  onCloseEmbedded,
}: GuestEphemeralPortalProps) {
  const { locale, m } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const reduceMotion = Boolean(prefersReducedMotion);

  const [secret, setSecret] = useState(() =>
    resolveAndCacheGuestSecret(shareId, initialSecret),
  );
  const [publicMeta, setPublicMeta] = useState<GuestSharePublicMeta | null>(null);
  const [guestToken, setGuestToken] = useState(() => loadGuestSessionAuth(shareId).token);
  const [guestName, setGuestName] = useState(() => {
    const saved = loadGuestSessionAuth(shareId).guestName;
    if (saved) return saved;
    const paramGuest = new URLSearchParams(window.location.search).get("guest");
    return paramGuest ? paramGuest.trim() : "";
  });
  const [passcode, setPasscode] = useState("");
  const [forceShowPasscode, setForceShowPasscode] = useState(false);
  const [bootstrap, setBootstrap] = useState<GuestBootstrapView | null>(null);
  const [joining, setJoining] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionRevoked, setSessionRevoked] = useState(false);
  const [seedExpanded, setSeedExpanded] = useState(false);

  const [draftPrompt, setDraftPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [sendStartedAtMs, setSendStartedAtMs] = useState<number | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const resolved = resolveAndCacheGuestSecret(shareId, initialSecret);
    setSecret(resolved);
    const saved = loadGuestSessionAuth(shareId);
    setGuestToken(saved.token);
    if (saved.guestName) setGuestName(saved.guestName);
    setBootstrap(null);
    setSessionRevoked(false);
    setAuthError(null);
  }, [shareId, initialSecret]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    void fetchGuestPublicMeta(shareId).then((meta) => {
      if (!active || !meta) return;
      setPublicMeta(meta);
      if (meta.status === "REVOKED" || meta.status === "MERGED" || meta.status === "ARCHIVED") {
        setSessionRevoked(true);
      }
    });
    return () => {
      active = false;
    };
  }, [shareId]);

  const refreshBootstrap = useCallback(async () => {
    if (!guestToken) return;
    try {
      const state = await fetchGuestBootstrapState(shareId, guestToken);
      if (state) {
        setBootstrap((prev) => {
          if (!prev) return state;
          const serverIds = new Set(state.guestMessages.map((mItem) => mItem.id));
          const pendingOptimistic = prev.guestMessages.filter(
            (mItem) => mItem.id.startsWith("opt_") && state.usedTurns <= prev.usedTurns && !serverIds.has(mItem.id),
          );
          return {
            ...state,
            guestMessages: [...state.guestMessages, ...pendingOptimistic],
          };
        });
        if (
          state.status === "REVOKED" ||
          state.status === "MERGED" ||
          state.status === "ARCHIVED"
        ) {
          setSessionRevoked(true);
        }
      }
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 403) {
        setSessionRevoked(true);
      } else if (err instanceof ApiHttpError && err.status === 401) {
        clearGuestSessionAuth(shareId);
        setGuestToken("");
      }
    }
  }, [shareId, guestToken]);

  useEffect(() => {
    if (!guestToken) return;
    void refreshBootstrap();
    const interval = window.setInterval(
      () => {
        void refreshBootstrap();
      },
      sending ? 850 : 2800,
    );
    return () => window.clearInterval(interval);
  }, [guestToken, refreshBootstrap, sending]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });
  }, [bootstrap?.guestMessages.length, sending, reduceMotion]);

  const isSelfRemote =
    publicMeta?.audience === "SELF_REMOTE" ||
    publicMeta?.permissionTier === "TIER_3_SELF_OWNER" ||
    bootstrap?.audience === "SELF_REMOTE" ||
    bootstrap?.permissionTier === "TIER_3_SELF_OWNER";

  useEffect(() => {
    if (
      bootstrap?.audience === "SELF_REMOTE" ||
      bootstrap?.permissionTier === "TIER_3_SELF_OWNER"
    ) {
      setSeedExpanded(true);
    }
  }, [bootstrap?.audience, bootstrap?.permissionTier]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    const cleanName = isSelfRemote
      ? (guestName.trim() || publicMeta?.hostDisplayName || "Owner")
      : guestName.trim();
    const cleanSecret = secret.trim();

    if (!cleanName) {
      setAuthError(m.guest.errEnterName);
      return;
    }
    if (cleanSecret.length < 8) {
      setAuthError(m.guest.errMissingSecret);
      return;
    }

    setJoining(true);
    try {
      const resp = await authenticateGuestShare(shareId, {
        secret: cleanSecret,
        guestName: cleanName,
        passcode: passcode.trim() || undefined,
      });
      saveGuestSessionAuth(shareId, resp.guestToken, cleanName);
      setGuestToken(resp.guestToken);
      setBootstrap(resp.bootstrap);
      if (
        resp.bootstrap.status === "REVOKED" ||
        resp.bootstrap.status === "MERGED" ||
        resp.bootstrap.status === "ARCHIVED"
      ) {
        setSessionRevoked(true);
      }
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 403) {
        setSessionRevoked(true);
      } else {
        const msg = err instanceof Error ? err.message : m.guest.errJoinFallback;
        if (msg.toLowerCase().includes("passcode")) {
          setForceShowPasscode(true);
        }
        setAuthError(msg);
      }
    } finally {
      setJoining(false);
    }
  };

  const autoJoinAttemptedRef = useRef(false);

  useEffect(() => {
    if (autoJoinAttemptedRef.current || guestToken || sessionRevoked) return;
    const params = new URLSearchParams(window.location.search);
    const explicitAutoJoin = params.get("join") === "1";
    const selfPasswordlessAutoJoin =
      Boolean(publicMeta) &&
      (publicMeta?.audience === "SELF_REMOTE" ||
        publicMeta?.permissionTier === "TIER_3_SELF_OWNER") &&
      !publicMeta?.requirePasscode;

    if (!explicitAutoJoin && !selfPasswordlessAutoJoin) return;

    const cleanName = selfPasswordlessAutoJoin
      ? (guestName.trim() || publicMeta?.hostDisplayName || "Owner")
      : guestName.trim();
    const cleanSecret = secret.trim();
    if (!cleanName || cleanSecret.length < 8) return;

    autoJoinAttemptedRef.current = true;
    setJoining(true);
    void authenticateGuestShare(shareId, {
      secret: cleanSecret,
      guestName: cleanName,
    })
      .then((resp) => {
        saveGuestSessionAuth(shareId, resp.guestToken, cleanName);
        setGuestToken(resp.guestToken);
        setBootstrap(resp.bootstrap);
      })
      .catch(() => {
        // Leave manual Join card visible if auto-join fails
      })
      .finally(() => {
        setJoining(false);
      });
  }, [guestName, guestToken, publicMeta, secret, sessionRevoked, shareId]);

  const submitMessage = async (contentText: string) => {
    const clean = contentText.trim();
    if (!clean || !guestToken || sending) return;
    setSendError(null);
    setSending(true);
    setSendStartedAtMs(Date.now());
    setDraftPrompt("");

    const optimisticUser: GuestTurnMessage = {
      id: `opt_${Date.now()}`,
      role: "guest",
      guestName: guestName || m.guest.colleagueFallback,
      content: clean,
      createdAt: new Date().toISOString(),
    };

    setBootstrap((prev) =>
      prev
        ? {
            ...prev,
            guestMessages: [...prev.guestMessages, optimisticUser],
          }
        : prev,
    );

    try {
      const res = await sendGuestTurnMessage(shareId, guestToken, { content: clean });
      setBootstrap((prev) => {
        if (!prev) return prev;
        const incomingIds = new Set([
          optimisticUser.id,
          res.guestTurn.id,
          res.reply.id,
        ]);
        const withoutDuplicates = prev.guestMessages.filter(
          (msg) => !incomingIds.has(msg.id),
        );
        return {
          ...prev,
          status: res.shareStatus,
          usedTurns: res.usedTurns,
          guestMessages: [...withoutDuplicates, res.guestTurn, res.reply],
        };
      });
      if (
        res.shareStatus === "REVOKED" ||
        res.shareStatus === "MERGED" ||
        res.shareStatus === "ARCHIVED"
      ) {
        setSessionRevoked(true);
      }
    } catch (err) {
      setBootstrap((prev) =>
        prev
          ? {
              ...prev,
              guestMessages: prev.guestMessages.filter((msg) => msg.id !== optimisticUser.id),
            }
          : prev,
      );
      if (err instanceof ApiHttpError && err.status === 403) {
        setSessionRevoked(true);
      } else {
        setDraftPrompt(clean);
        setSendError(err instanceof Error ? err.message : m.guest.errSendFallback);
      }
    } finally {
      setSending(false);
      setSendStartedAtMs(null);
    }
  };

  const isClosed =
    sessionRevoked ||
    bootstrap?.status === "REVOKED" ||
    bootstrap?.status === "MERGED" ||
    bootstrap?.status === "ARCHIVED";

  const renderMinimalHeader = (topicTitle?: string, hostName?: string, rightMeta?: React.ReactNode) => (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2.5 border-b border-slate-200/70 bg-white/90 px-4 backdrop-blur-md sm:px-5 dark:border-zinc-800/80 dark:bg-zinc-950/90">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {!embedded && <CyfBrandMark compact />}
        {topicTitle ? (
          <>
            {!embedded && (
              <div className="h-3.5 w-px shrink-0 bg-slate-200 dark:bg-zinc-800" aria-hidden="true" />
            )}
            <div className="flex min-w-0 flex-1 items-baseline gap-2">
              <h1 className="min-w-0 truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {topicTitle}
              </h1>
              {hostName && !embedded && (
                <span className="hidden shrink-0 text-xs text-slate-400 sm:inline dark:text-zinc-500">
                  {m.guest.hostPrefix} {hostName}
                </span>
              )}
            </div>
          </>
        ) : (
          embedded && <CyfBrandMark compact />
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {rightMeta}
        {!embedded && (
          <>
            <ThemeSwitchButton />
            <LanguageSwitchButton />
          </>
        )}
        {embedded && onCloseEmbedded && (
          <button
            type="button"
            onClick={onCloseEmbedded}
            aria-label={m.common.closeSplitPreviewAria}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X size={16} />
          </button>
        )}
      </div>
    </header>
  );

  if (!bootstrap && isClosed) {
    return (
      <div
        className={`flex flex-col bg-[#f7f8fa] text-slate-900 dark:bg-zinc-950 dark:text-zinc-100 ${
          embedded ? "h-full" : "min-h-[100dvh]"
        }`}
      >
        {renderMinimalHeader()}
        <div className="flex flex-1 items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-7 text-center shadow-sm ring-1 ring-slate-200/80 dark:bg-zinc-900 dark:ring-zinc-800">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
              <CheckCircle size={24} weight="duotone" />
            </div>
            <h1 className="mt-4 text-base font-semibold text-slate-900 dark:text-zinc-100">
              {m.guest.concludedTitle}
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
              {publicMeta?.hostDisplayName
                ? m.guest.concludedByHost(
                    publicMeta.hostDisplayName,
                    publicMeta.topic ?? shareId,
                  )
                : m.guest.concludedGeneric}
            </p>
            <p className="mt-4 text-[11px] text-slate-400 dark:text-zinc-500">
              {m.guest.concludedFooter}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!bootstrap) {
    const showSecretInput = initialSecret.trim().length === 0 && secret.trim().length < 8;
    const requirePasscode = Boolean(publicMeta?.requirePasscode) || forceShowPasscode;

    return (
      <div
        className={`flex flex-col bg-[#f7f8fa] text-slate-900 dark:bg-zinc-950 dark:text-zinc-100 ${
          embedded ? "h-full" : "min-h-[100dvh]"
        }`}
      >
        {renderMinimalHeader()}

        <div className="flex flex-1 items-center justify-center p-4 sm:p-6">
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 340, damping: 30 }}
            className="w-full max-w-[400px] rounded-2xl bg-white p-7 shadow-sm ring-1 ring-slate-200/80 dark:bg-zinc-900 dark:ring-zinc-800"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-xs">
              <ChatCircleDots size={22} weight="fill" />
            </div>

            <h1 className="mt-4 text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
              {isSelfRemote
                ? m.guest.selfPasscodeTitle
                : (publicMeta?.topic ?? m.guest.defaultTopic)}
            </h1>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
              {isSelfRemote
                ? m.guest.selfPasscodeDesc
                : publicMeta?.hostDisplayName
                  ? m.guest.invitedBy(publicMeta.hostDisplayName)
                  : m.guest.verifyInviteDesc}
            </p>

            <form onSubmit={(e) => void handleJoin(e)} className="mt-5 space-y-3.5">
              {!isSelfRemote && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="guest-name-input"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300"
                  >
                    {m.guest.yourNameLabel}
                  </label>
                  <input
                    id="guest-name-input"
                    type="text"
                    required
                    autoFocus={!embedded}
                    maxLength={48}
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder={m.guest.yourNamePlaceholder}
                    className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                  />
                </div>
              )}

              {requirePasscode && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="guest-passcode-input"
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 dark:text-zinc-300"
                  >
                    <LockKey size={13} className="text-slate-400" />
                    <span>{m.guest.sessionPasscode}</span>
                  </label>
                  <input
                    id="guest-passcode-input"
                    type="password"
                    required
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder={m.guest.enterPasscodePlaceholder}
                    className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
              )}

              {showSecretInput && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="guest-secret-input"
                    className="block text-xs font-medium text-slate-700 dark:text-zinc-300"
                  >
                    {m.guest.secretFragmentLabel}
                  </label>
                  <input
                    id="guest-secret-input"
                    type="text"
                    required
                    value={secret}
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      const hashIdx = raw.indexOf("#");
                      setSecret(hashIdx >= 0 ? raw.slice(hashIdx + 1) : raw);
                    }}
                    placeholder={m.guest.secretFragmentPlaceholder}
                    className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
              )}

              {authError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
                >
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={joining}
                className="flex h-11 w-full items-center justify-center rounded-xl bg-blue-600 px-4 text-sm font-medium text-white shadow-xs transition-all hover:bg-blue-700 disabled:opacity-50 active:scale-[0.99]"
              >
                <span>
                  {joining
                    ? m.guest.verifyingBtn
                    : isSelfRemote
                      ? m.guest.selfUnlockBtn
                      : m.guest.joinBtn}
                </span>
              </button>
            </form>
          </motion.div>
        </div>
      </div>
    );
  }

  const countdown = formatCountdown(bootstrap.expiresAt, nowMs, locale);
  const isBlindOrClean =
    bootstrap.contextMode === "MODE_A_BLIND_CAPSULE" ||
    bootstrap.contextMode === "MODE_D_CLEAN_INTERVIEW";
  const quotaExhausted = bootstrap.usedTurns >= bootstrap.maxTurns || countdown.expired;

  const headerRightMeta = (
    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
      {isSelfRemote && (
        <span className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 font-medium text-blue-700 dark:border-blue-500/40 dark:bg-blue-950/60 dark:text-blue-300">
          {m.guest.selfRemoteBadge}
        </span>
      )}
      <span className="rounded-full bg-slate-100 px-2.5 py-1 font-medium dark:bg-zinc-900">
        {m.guest.turnsCount(bootstrap.usedTurns, bootstrap.maxTurns)}
      </span>
      <span
        className={`hidden items-center gap-1 rounded-full px-2.5 py-1 font-medium sm:inline-flex ${
          countdown.urgent
            ? "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
            : "bg-slate-100 dark:bg-zinc-900"
        }`}
      >
        <ClockCountdown size={13} className="text-blue-600 dark:text-blue-400" />
        <span>{countdown.label}</span>
      </span>
    </div>
  );

  return (
    <div
      className={`flex flex-col bg-white text-slate-900 dark:bg-zinc-950 dark:text-zinc-100 ${
        embedded ? "h-full" : "min-h-[100dvh]"
      }`}
    >
      {renderMinimalHeader(bootstrap.topic, bootstrap.hostDisplayName, headerRightMeta)}

      <main className="flex-1 overflow-x-hidden overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col space-y-6 px-4 pt-6 pb-8 sm:px-6">
          {isBlindOrClean ? (
            <section className="max-w-full overflow-hidden rounded-2xl bg-[#f7f8fa] p-5 dark:bg-zinc-900/80">
              <div className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                {m.guest.briefHeader}
              </div>
              <div className="mt-1.5 text-slate-600 dark:text-zinc-300">
                <MarkdownRenderer
                  compact
                  content={
                    bootstrap.publicBriefSummary
                      ? bootstrap.publicBriefSummary
                      : m.guest.defaultBrief(bootstrap.topic)
                  }
                />
              </div>

              {bootstrap.suggestedPrompts.length > 0 &&
                bootstrap.guestMessages.length === 0 &&
                !isClosed && (
                  <div className="mt-4 space-y-2">
                    <div className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 dark:text-zinc-500">
                      <Sparkle size={12} weight="fill" className="text-blue-600 dark:text-blue-400" />
                      <span>{m.guest.starterPromptsLabel}</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {bootstrap.suggestedPrompts.map((promptText, i) => (
                        <button
                          key={i}
                          type="button"
                          disabled={sending}
                          onClick={() => void submitMessage(promptText)}
                          className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-left text-xs text-slate-700 shadow-2xs transition-colors hover:border-blue-300 hover:text-blue-600 active:scale-[0.99] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:border-blue-500/50 dark:hover:text-blue-300"
                        >
                          {promptText}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
            </section>
          ) : (
            bootstrap.seedMessages.length > 0 && (
              <section className="rounded-2xl border border-slate-200/80 bg-[#f7f8fa] p-4 dark:border-zinc-800 dark:bg-zinc-900/70">
                <button
                  type="button"
                  onClick={() => setSeedExpanded((prev) => !prev)}
                  className="flex w-full items-center justify-between text-left text-xs font-medium text-slate-700 dark:text-zinc-200"
                >
                  <span>{m.guest.sharedExcerptsHeader(bootstrap.seedMessages.length)}</span>
                  {seedExpanded ? <CaretDown size={14} /> : <CaretRight size={14} />}
                </button>

                {seedExpanded && (
                  <div className="mt-3 space-y-2.5 border-t border-slate-200/70 pt-3 dark:border-zinc-800">
                    {bootstrap.seedMessages.map((seed) => (
                      <div
                        key={seed.id}
                        className="rounded-xl bg-white p-3 text-xs ring-1 ring-slate-200/70 dark:bg-zinc-950 dark:ring-zinc-800"
                      >
                        <div className="flex items-center justify-between text-[11px] text-slate-400 dark:text-zinc-500">
                          <span className="font-medium text-slate-600 dark:text-zinc-300">
                            {seed.role === "user" ? m.guest.hostContext : m.guest.agentContext}
                          </span>
                          <time>{formatClockTime(seed.timestamp)}</time>
                        </div>
                        <div className="mt-1.5 min-w-0 text-slate-700 dark:text-zinc-300">
                          <MarkdownRenderer compact content={seed.content} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )
          )}

          {bootstrap.guestMessages.map((turn) => {
            const isGuest = turn.role === "guest";
            const isGuardBlocked = Boolean(turn.blockedByGuard);
            const isNotice = turn.role === "system_notice";

            if (isGuest) {
              return (
                <article
                  key={turn.id}
                  className="ml-auto flex min-w-0 max-w-[85%] flex-col items-end sm:max-w-[78%]"
                >
                  <div className="max-w-full min-w-0 overflow-hidden rounded-2xl rounded-tr-sm bg-[#eff6ff] px-4 py-3 text-slate-900 ring-1 ring-blue-100 dark:bg-blue-950/60 dark:text-blue-50 dark:ring-blue-900/50">
                    <MarkdownRenderer content={turn.content} />
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 px-1 text-[11px] text-slate-400 dark:text-zinc-500">
                    <span>{turn.guestName ?? (guestName || m.guest.youFallback)}</span>
                    <span>·</span>
                    <time>{formatClockTime(turn.createdAt)}</time>
                  </div>
                </article>
              );
            }

            if (isGuardBlocked || isNotice) {
              return (
                <article
                  key={turn.id}
                  className="max-w-full overflow-hidden rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100"
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <ShieldWarning size={15} weight="fill" className="text-amber-600 dark:text-amber-400" />
                    <span>{m.guest.sandboxNotice}</span>
                  </div>
                  <p className="mt-1.5 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {turn.content}
                  </p>
                </article>
              );
            }

            return (
              <article key={turn.id} className="flex min-w-0 max-w-full items-start gap-3.5">
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-600 ring-1 ring-blue-100 dark:bg-blue-950/60 dark:text-blue-400 dark:ring-blue-900/50">
                  <Sparkle size={14} weight="fill" />
                </div>
                <div className="min-w-0 max-w-full flex-1 overflow-hidden">
                  {turn.executedTools && turn.executedTools.length > 0 && (
                    <details className="mb-2 rounded-xl border border-slate-200/80 bg-[#f7f8fa] px-3 py-1.5 text-xs text-slate-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-300">
                      <summary className="cursor-pointer font-medium select-none">
                        {m.guest.executedToolsSummary(turn.executedTools.length)}
                      </summary>
                      <ul className="mt-1.5 space-y-1 border-t border-slate-200/70 pt-1.5 font-mono text-[11px] text-slate-500 dark:border-zinc-800 dark:text-zinc-400">
                        {turn.executedTools.map((toolItem, idx) => (
                          <li key={idx} className="truncate">
                            · {toolItem}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <div className="min-w-0 max-w-full text-slate-800 dark:text-zinc-200">
                    <MarkdownRenderer content={turn.content} />
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-zinc-500">
                    <span>{m.guest.agentLabel}</span>
                    <span>·</span>
                    <time>{formatClockTime(turn.createdAt)}</time>
                  </div>
                </div>
              </article>
            );
          })}

          {sending && (
            <div aria-label={m.guest.generatingAria} className="flex items-start gap-3.5">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                <Sparkle size={14} weight="fill" className="animate-pulse" />
              </div>
              <div className="min-w-0 flex-1 space-y-2 pt-0.5">
                <div className="truncate text-xs font-medium text-blue-600 dark:text-blue-400">
                  {bootstrap.liveActivity?.summary
                    ? `${bootstrap.liveActivity.summary} (${
                        sendStartedAtMs
                          ? Math.max(1, Math.floor((nowMs - sendStartedAtMs) / 1000))
                          : 1
                      }s)`
                    : m.guest.thinkingStatus(
                        sendStartedAtMs
                          ? Math.max(1, Math.floor((nowMs - sendStartedAtMs) / 1000))
                          : 1,
                      )}
                </div>
                {bootstrap.liveActivity && bootstrap.liveActivity.recentSteps.length > 0 && (
                  <div className="space-y-1 rounded-xl border border-slate-200/80 bg-[#f7f8fa] px-3 py-2 font-mono text-[11px] text-slate-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-300">
                    {bootstrap.liveActivity.recentSteps.map((stepText, idx) => {
                      const isLatest = idx === bootstrap.liveActivity!.recentSteps.length - 1;
                      return (
                        <div key={idx} className="flex items-center gap-1.5 truncate">
                          <span
                            className={
                              isLatest
                                ? "text-blue-600 dark:text-blue-400"
                                : "text-emerald-600 dark:text-emerald-400"
                            }
                          >
                            {isLatest && bootstrap.liveActivity?.phase === "tool_call" ? "●" : "✓"}
                          </span>
                          <span className="truncate">{stepText}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="h-3 w-3/4 animate-pulse rounded-lg bg-slate-100 dark:bg-zinc-800" />
                <div className="h-3 w-1/2 animate-pulse rounded-lg bg-slate-100 dark:bg-zinc-800" />
              </div>
            </div>
          )}

          {bootstrap.status === "AWAITING_APPROVAL" && !isClosed && (
            <div className="flex items-center gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200">
              <ShieldWarning size={16} weight="duotone" className="shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{m.guest.awaitingApprovalNotice(bootstrap.hostDisplayName)}</span>
            </div>
          )}

          {isClosed && (
            <motion.section
              initial={reduceMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className="rounded-2xl border border-slate-200 bg-[#f7f8fa] p-5 text-center dark:border-zinc-800 dark:bg-zinc-900/70"
            >
              <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                <CheckCircle size={20} weight="duotone" />
              </div>
              <h2 className="mt-2.5 text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {m.guest.closedByHostTitle(bootstrap.hostDisplayName)}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                {m.guest.closedByHostDesc(bootstrap.usedTurns)}
              </p>
            </motion.section>
          )}

          <div ref={bottomRef} />
        </div>
      </main>

      {!isClosed && (
        <footer className="shrink-0 bg-gradient-to-t from-white via-white to-white/0 px-4 pt-2 pb-4 sm:px-6 dark:from-zinc-950 dark:via-zinc-950 dark:to-zinc-950/0">
          <div className="mx-auto max-w-3xl space-y-2">
            {sendError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
              >
                {sendError}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitMessage(draftPrompt);
              }}
              className="rounded-2xl border border-slate-200/90 bg-white p-3 shadow-[0_4px_20px_-4px_rgba(15,23,42,0.06)] transition-all focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-500/15 dark:border-zinc-800 dark:bg-zinc-900"
            >
              <textarea
                id="guest-message-box"
                rows={2}
                disabled={sending || quotaExhausted}
                value={draftPrompt}
                onChange={(e) => setDraftPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void submitMessage(draftPrompt);
                  }
                }}
                aria-label={m.guest.composerPlaceholder}
                placeholder={
                  quotaExhausted ? m.guest.quotaEndedPlaceholder : m.guest.composerPlaceholder
                }
                className="w-full resize-none bg-transparent text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none disabled:opacity-50 dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
              <div className="mt-1 flex items-center justify-end">
                <button
                  type="submit"
                  disabled={sending || quotaExhausted || draftPrompt.trim().length === 0}
                  aria-label={m.guest.sendBtn}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-blue-600 text-white shadow-xs transition-all hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 active:scale-[0.96] dark:disabled:bg-zinc-800 dark:disabled:text-zinc-600"
                >
                  <ArrowUp size={17} weight="bold" />
                </button>
              </div>
            </form>
          </div>
        </footer>
      )}
    </div>
  );
}
