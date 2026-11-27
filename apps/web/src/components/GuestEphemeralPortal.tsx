import { useCallback, useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import type { GuestBootstrapView, GuestTurnMessage } from "@cyfsh/protocol";
import {
  CheckCircle,
  ClockCountdown,
  Cpu,
  LockKey,
  PaperPlaneRight,
  ShieldCheck,
  ShieldWarning,
  Sparkle,
  UserCircle,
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
  getContextModeMeta,
  getPermissionTierMeta,
  loadGuestSessionAuth,
  resolveAndCacheGuestSecret,
  saveGuestSessionAuth,
} from "../lib/format";
import { useI18n } from "../lib/i18n";
import { CyfBrandMark, EngineBadge, LanguageSwitchButton } from "./BrandAndBadges";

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
  const [bootstrap, setBootstrap] = useState<GuestBootstrapView | null>(null);
  const [joining, setJoining] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionRevoked, setSessionRevoked] = useState(false);

  const [draftPrompt, setDraftPrompt] = useState("");
  const [sending, setSending] = useState(false);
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
        setBootstrap(state);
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
    const interval = window.setInterval(() => {
      void refreshBootstrap();
    }, 2800);
    return () => window.clearInterval(interval);
  }, [guestToken, refreshBootstrap]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });
  }, [bootstrap?.guestMessages.length, sending, reduceMotion]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    const cleanName = guestName.trim();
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
        setAuthError(err instanceof Error ? err.message : m.guest.errJoinFallback);
      }
    } finally {
      setJoining(false);
    }
  };

  const autoJoinAttemptedRef = useRef(false);

  useEffect(() => {
    if (autoJoinAttemptedRef.current || guestToken || sessionRevoked) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("join") !== "1") return;
    const cleanName = guestName.trim();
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
  }, [guestName, guestToken, secret, sessionRevoked, shareId]);

  const submitMessage = async (contentText: string) => {
    const clean = contentText.trim();
    if (!clean || !guestToken || sending) return;
    setSendError(null);
    setSending(true);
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
        const withoutOptimistic = prev.guestMessages.filter((msg) => msg.id !== optimisticUser.id);
        return {
          ...prev,
          status: res.shareStatus,
          usedTurns: res.usedTurns,
          guestMessages: [...withoutOptimistic, res.guestTurn, res.reply],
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
    }
  };

  const isClosed =
    sessionRevoked ||
    bootstrap?.status === "REVOKED" ||
    bootstrap?.status === "MERGED" ||
    bootstrap?.status === "ARCHIVED";

  if (!bootstrap && isClosed) {
    return (
      <div
        className={`flex flex-col bg-zinc-950 ${
          embedded ? "h-full" : "min-h-[100dvh]"
        }`}
      >
        <header className="flex h-[60px] shrink-0 items-center justify-between border-b border-zinc-800/80 px-4 sm:px-6">
          <CyfBrandMark compact />
          <div className="flex items-center gap-2">
            <LanguageSwitchButton />
            {embedded && onCloseEmbedded && (
              <button
                type="button"
                onClick={onCloseEmbedded}
                aria-label={m.common.closeSplitPreviewAria}
                className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </header>
        <div className="flex flex-1 items-center justify-center px-4 py-10">
          <div className="w-full max-w-md rounded-xl border border-zinc-800/90 bg-zinc-900/90 p-6 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-emerald-500/40 bg-emerald-950/60 text-emerald-400">
              <CheckCircle size={22} weight="duotone" />
            </div>
            <h1 className="mt-4 text-base font-semibold text-zinc-100">
              {m.guest.concludedTitle}
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-zinc-300">
              {publicMeta?.hostDisplayName
                ? m.guest.concludedByHost(
                    publicMeta.hostDisplayName,
                    publicMeta.topic ?? shareId,
                  )
                : m.guest.concludedGeneric}
            </p>
            <p className="mt-3 font-mono text-[11px] text-zinc-400">
              {m.guest.concludedFooter}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!bootstrap) {
    const showSecretInput = initialSecret.trim().length === 0 && secret.trim().length < 8;
    const requirePasscode = Boolean(publicMeta?.requirePasscode);

    return (
      <div
        className={`flex flex-col bg-zinc-950 ${
          embedded ? "h-full" : "min-h-[100dvh]"
        }`}
      >
        <header className="flex h-[60px] shrink-0 items-center justify-between border-b border-zinc-800/80 px-4 sm:px-6">
          <CyfBrandMark compact />
          <div className="flex items-center gap-2">
            <span className="hidden rounded-full border border-emerald-500/35 bg-emerald-950/60 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 whitespace-nowrap sm:inline-block">
              {m.guest.portalBadge}
            </span>
            <LanguageSwitchButton />
            {embedded && onCloseEmbedded && (
              <button
                type="button"
                onClick={onCloseEmbedded}
                aria-label={m.common.closeSplitPreviewAria}
                className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </header>

        <div className="flex flex-1 items-center justify-center p-4 sm:p-6">
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 300, damping: 28 }}
            className="w-full max-w-md rounded-xl border border-zinc-800/90 bg-zinc-900/90 p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-950/60 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 whitespace-nowrap">
                <ShieldCheck size={12} weight="fill" />
                <span>{m.guest.isolatedShadowBadge}</span>
              </span>
              {publicMeta?.engine && <EngineBadge engine={publicMeta.engine} />}
            </div>

            <h1 className="mt-4 text-lg font-semibold tracking-tight text-zinc-100">
              {publicMeta?.topic ?? m.guest.defaultTopic}
            </h1>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">
              {publicMeta?.hostDisplayName ? (
                <>
                  {m.guest.invitedByPrefix}{" "}
                  <span className="font-semibold text-zinc-100">{publicMeta.hostDisplayName}</span>{" "}
                  {m.guest.invitedBySuffix}
                </>
              ) : (
                m.guest.verifyInviteDesc
              )}
            </p>

            <form onSubmit={(e) => void handleJoin(e)} className="mt-5 space-y-3.5">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="guest-name-input" className="text-xs font-medium text-zinc-200">
                  {m.guest.yourNameLabel}
                </label>
                <input
                  id="guest-name-input"
                  type="text"
                  required
                  maxLength={48}
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder={m.guest.yourNamePlaceholder}
                  className="h-9 rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
                />
              </div>

              {(requirePasscode || publicMeta === null) && (
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="guest-passcode-input"
                    className="inline-flex items-center gap-1 text-xs font-medium text-zinc-200"
                  >
                    <LockKey size={13} className="text-emerald-400" />
                    <span>
                      {requirePasscode ? m.guest.sessionPasscode : m.guest.optionalPasscode}
                    </span>
                  </label>
                  <input
                    id="guest-passcode-input"
                    type="password"
                    required={requirePasscode}
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder={
                      requirePasscode
                        ? m.guest.enterPasscodePlaceholder
                        : m.guest.optionalPasscodePlaceholder
                    }
                    className="h-9 rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
                  />
                </div>
              )}

              {showSecretInput && (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="guest-secret-input" className="text-xs font-medium text-zinc-200">
                    {m.guest.secretFragmentLabel}
                  </label>
                  <input
                    id="guest-secret-input"
                    type="text"
                    required
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder={m.guest.secretFragmentPlaceholder}
                    className="h-9 rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none"
                  />
                </div>
              )}

              {authError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/50 bg-rose-950/60 px-3 py-2 text-xs text-rose-200"
                >
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={joining}
                className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-zinc-950 transition-all hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <span>{joining ? m.guest.verifyingBtn : m.guest.joinBtn}</span>
              </button>
            </form>
          </motion.div>
        </div>
      </div>
    );
  }

  const tierMeta = getPermissionTierMeta(bootstrap.permissionTier, locale);
  const modeMeta = getContextModeMeta(bootstrap.contextMode, locale);
  const countdown = formatCountdown(bootstrap.expiresAt, nowMs, locale);
  const isBlindOrClean =
    bootstrap.contextMode === "MODE_A_BLIND_CAPSULE" ||
    bootstrap.contextMode === "MODE_D_CLEAN_INTERVIEW";
  const quotaExhausted = bootstrap.usedTurns >= bootstrap.maxTurns || countdown.expired;

  return (
    <div
      className={`flex flex-col bg-zinc-950 ${
        embedded ? "h-full" : "min-h-[100dvh]"
      }`}
    >
      <header className="flex min-h-[60px] shrink-0 flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-950/95 px-4 py-2 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <CyfBrandMark compact />
          <div className="h-4 w-px shrink-0 bg-zinc-800" aria-hidden="true" />
          <div className="min-w-0">
            <h1 className="truncate text-xs font-semibold text-zinc-100 sm:text-sm">
              {bootstrap.topic}
            </h1>
            <div className="flex items-center gap-2 text-[11px] text-zinc-400">
              <span>
                {m.guest.hostPrefix} {bootstrap.hostDisplayName}
              </span>
              <span>·</span>
              <span className="font-mono">{tierMeta.guardTag}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 whitespace-nowrap">
          <EngineBadge engine={bootstrap.engine} />
          <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] font-medium text-zinc-200">
            {m.guest.turnsCount(bootstrap.usedTurns, bootstrap.maxTurns)}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[11px] font-medium ${
              countdown.urgent
                ? "border-amber-500/50 bg-amber-950/60 text-amber-300"
                : "border-zinc-800 bg-zinc-900 text-zinc-300"
            }`}
          >
            <ClockCountdown size={13} className="text-emerald-400" />
            <span>{countdown.label}</span>
          </span>
          <LanguageSwitchButton />
          {embedded && onCloseEmbedded && (
            <button
              type="button"
              onClick={onCloseEmbedded}
              aria-label={m.common.closeSplitPreviewAria}
              className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col overflow-y-auto px-4 py-5 sm:px-6">
        <div className="space-y-4">
          {isBlindOrClean ? (
            <section className="rounded-xl border border-zinc-800/90 bg-zinc-900/75 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                  <ShieldCheck size={15} weight="duotone" />
                  <span>
                    {modeMeta.title} · {m.guest.scopedBriefSuffix}
                  </span>
                </span>
                <span className="rounded-full border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                  {bootstrap.workspaceName}
                </span>
              </div>

              <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-zinc-200">
                {bootstrap.publicBriefSummary
                  ? bootstrap.publicBriefSummary
                  : m.guest.defaultBrief(bootstrap.topic)}
              </p>

              {bootstrap.suggestedPrompts.length > 0 && bootstrap.guestMessages.length === 0 && !isClosed && (
                <div className="mt-3.5 space-y-1.5">
                  <div className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-400">
                    <Sparkle size={12} className="text-emerald-400" />
                    <span>{m.guest.starterPromptsLabel}</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {bootstrap.suggestedPrompts.map((promptText, i) => (
                      <button
                        key={i}
                        type="button"
                        disabled={sending}
                        onClick={() => void submitMessage(promptText)}
                        className="rounded-full border border-emerald-500/35 bg-emerald-950/35 px-3 py-1.5 text-left text-xs text-emerald-200 transition-colors hover:border-emerald-400 hover:bg-emerald-900/50 active:scale-[0.99]"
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
              <section
                aria-label={m.guest.sharedExcerptsHeader(bootstrap.seedMessages.length)}
                className="space-y-2.5 rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-4"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-200">
                    {m.guest.sharedExcerptsHeader(bootstrap.seedMessages.length)}
                  </span>
                  <span className="rounded-full border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                    {m.guest.readOnlySeed}
                  </span>
                </div>
                <div className="space-y-2">
                  {bootstrap.seedMessages.map((seed) => (
                    <div
                      key={seed.id}
                      className="rounded-lg border border-zinc-800/80 bg-zinc-950/85 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px] text-zinc-400">
                        <span>
                          {seed.role === "user" ? m.guest.hostContext : m.guest.agentContext}
                        </span>
                        <time>{formatClockTime(seed.timestamp)}</time>
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-zinc-300">
                        {seed.content}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            )
          )}

          {bootstrap.guestMessages.map((turn) => {
            const isGuest = turn.role === "guest";
            const isGuardBlocked = Boolean(turn.blockedByGuard);
            const isNotice = turn.role === "system_notice";

            return (
              <article
                key={turn.id}
                className={`rounded-xl border p-4 ${
                  isGuardBlocked
                    ? "border-amber-500/45 bg-amber-950/25 text-amber-100"
                    : isNotice
                      ? "border-amber-500/40 bg-zinc-900/80 text-amber-200"
                      : isGuest
                        ? "ml-6 border-emerald-500/35 bg-emerald-950/20 text-zinc-100"
                        : "mr-4 border-zinc-800/90 bg-zinc-900/80 text-zinc-100"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    {isGuardBlocked ? (
                      <>
                        <ShieldWarning size={14} weight="fill" className="text-amber-400" />
                        <span className="text-amber-200">{m.guest.sandboxNotice}</span>
                      </>
                    ) : isGuest ? (
                      <>
                        <UserCircle size={14} className="text-emerald-400" />
                        <span>{turn.guestName ?? (guestName || m.guest.youFallback)}</span>
                      </>
                    ) : (
                      <>
                        <Cpu size={14} className="text-emerald-400" />
                        <span>{m.guest.agentLabel}</span>
                      </>
                    )}
                  </span>
                  <time className="font-mono text-[10px] text-zinc-400">
                    {formatClockTime(turn.createdAt)}
                  </time>
                </div>

                <div className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed sm:text-[13px]">
                  {turn.content}
                </div>
              </article>
            );
          })}

          {sending && (
            <div
              aria-label={m.guest.generatingAria}
              className="mr-4 space-y-2 rounded-xl border border-zinc-800/80 bg-zinc-900/70 p-4"
            >
              <div className="h-3 w-28 animate-pulse rounded bg-zinc-800" />
              <div className="h-3 w-full animate-pulse rounded bg-zinc-800/80" />
              <div className="h-3 w-4/5 animate-pulse rounded bg-zinc-800/70" />
            </div>
          )}

          {bootstrap.status === "AWAITING_APPROVAL" && !isClosed && (
            <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/45 bg-amber-950/30 p-3.5 text-xs text-amber-200">
              <ShieldWarning size={16} weight="duotone" className="shrink-0 text-amber-400" />
              <span>{m.guest.awaitingApprovalNotice(bootstrap.hostDisplayName)}</span>
            </div>
          )}

          {isClosed && (
            <motion.section
              initial={reduceMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="rounded-xl border border-emerald-500/45 bg-emerald-950/25 p-5 text-center"
            >
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-emerald-500/40 bg-emerald-950/80 text-emerald-400">
                <CheckCircle size={20} weight="duotone" />
              </div>
              <h2 className="mt-3 text-sm font-semibold text-zinc-100">
                {m.guest.closedByHostTitle(bootstrap.hostDisplayName)}
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">
                {m.guest.closedByHostDesc(bootstrap.usedTurns)}
              </p>
            </motion.section>
          )}

          <div ref={bottomRef} />
        </div>
      </main>

      {!isClosed && (
        <footer className="border-t border-zinc-800/80 bg-zinc-900/75 px-4 py-3 sm:px-6">
          <div className="mx-auto max-w-3xl space-y-2">
            {sendError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/50 bg-rose-950/60 px-3 py-1.5 text-xs text-rose-200"
              >
                {sendError}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitMessage(draftPrompt);
              }}
              className="space-y-1.5"
            >
              <label htmlFor="guest-message-box" className="block text-[11px] font-medium text-zinc-300">
                {m.guest.composerLabel}
              </label>
              <div className="flex items-end gap-2">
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
                  placeholder={
                    quotaExhausted
                      ? m.guest.quotaEndedPlaceholder
                      : m.guest.composerPlaceholder
                  }
                  className="flex-1 resize-none rounded-lg border border-zinc-700/90 bg-zinc-950 px-3 py-2 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/50 disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={sending || quotaExhausted || draftPrompt.trim().length === 0}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-emerald-500 px-4 text-xs font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  <PaperPlaneRight size={15} weight="bold" />
                  <span>{m.guest.sendBtn}</span>
                </button>
              </div>
            </form>
          </div>
        </footer>
      )}
    </div>
  );
}
