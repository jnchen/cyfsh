import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type {
  AuditEvent,
  PendingPermissionRequest,
  ShareRecord,
  WatchtowerSnapshot,
} from "@cyfsh/protocol";
import {
  ArrowSquareOut,
  ArrowUp,
  CaretDown,
  CaretRight,
  Check,
  CheckCircle,
  ClockCountdown,
  Columns,
  DeviceMobile,
  Eye,
  Key,
  LinkSimple,
  LockKey,
  Prohibit,
  ShieldWarning,
  Sparkle,
  Trash,
  UserCircle,
  Users,
  WarningOctagon,
  X,
  XCircle,
} from "@phosphor-icons/react";
import {
  buildFullShareUrl,
  formatClockTime,
  formatCountdown,
  formatShareStatusLabel,
  getOwnerShareSecret,
  isShareLive,
} from "../lib/format";
import { useI18n } from "../lib/i18n";
import { CopyActionButton, EngineBadge } from "./BrandAndBadges";

export interface LiveWatchtowerPanelProps {
  open: boolean;
  onClose: () => void;
  shares: ShareRecord[];
  activeShareId: string | null;
  onSelectShareId: (shareId: string) => void;
  snapshot: WatchtowerSnapshot | null;
  loading: boolean;
  latestSecretUrl: string | null;
  preferredOrigin?: string;
  splitPreviewOpen: boolean;
  onToggleSplitPreview: () => void;
  onRevoke: () => Promise<void>;
  onDecision: (requestId: string, decision: "ALLOW_ONCE" | "REJECT", note?: string) => Promise<void>;
  onWhisper: (message: string) => Promise<void>;
  onDeleteShare: (shareId: string) => Promise<void>;
  onClearEndedShares: () => Promise<void>;
}

type AuditFilter = "ALL" | "CONVERSATION" | "THINKING" | "SECURITY";

function AuditEventItem({ event }: { event: AuditEvent }) {
  const { m } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const isThinking = event.eventType === "AGENT_THINKING";
  const isToolCall = event.eventType === "AGENT_TOOL_CALL";
  const isIntercepted = event.eventType === "TOOL_INTERCEPTED";
  const isApproval =
    event.eventType === "APPROVAL_REQUESTED" || event.eventType === "APPROVAL_RESOLVED";
  const isWhisper = event.eventType === "OWNER_WHISPER";

  const cardStyle = isIntercepted
    ? "border-rose-200 bg-rose-50/70 text-rose-900 dark:border-rose-500/40 dark:bg-rose-950/30 dark:text-rose-100"
    : isApproval
      ? "border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100"
      : isWhisper || isToolCall
        ? "border-blue-200 bg-blue-50/60 text-slate-800 dark:border-blue-500/35 dark:bg-blue-950/25 dark:text-zinc-100"
        : "border-slate-200/80 bg-white text-slate-800 dark:border-zinc-800 dark:bg-zinc-950/70 dark:text-zinc-200";

  return (
    <article className={`rounded-xl border p-3 text-xs ${cardStyle}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {isThinking ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
              <Eye size={11} />
              <span>{m.watchtower.thinkingOwnerOnly}</span>
            </span>
          ) : isToolCall ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950/80 dark:text-blue-300">
              <Sparkle size={11} weight="fill" />
              <span>{m.watchtower.toolCallBadge}</span>
            </span>
          ) : isIntercepted ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950/80 dark:text-rose-300">
              <WarningOctagon size={11} weight="fill" />
              <span>{m.watchtower.toolBlocked}</span>
            </span>
          ) : isWhisper ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950/80 dark:text-blue-300">
              <Key size={11} />
              <span>{m.watchtower.whisperPrivate}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-zinc-200">
              {event.actor === "GUEST" ? (
                <UserCircle size={13} className="text-slate-400" />
              ) : (
                <Sparkle size={12} weight="fill" className="text-blue-600 dark:text-blue-400" />
              )}
              <span className="truncate">{event.actorLabel}</span>
            </span>
          )}
        </div>

        <time className="shrink-0 text-[11px] text-slate-400 dark:text-zinc-500">
          {formatClockTime(event.createdAt)}
        </time>
      </div>

      <p className="mt-1.5 leading-relaxed whitespace-pre-wrap break-words">{event.summary}</p>

      {event.detailJson && event.detailJson !== "{}" && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-300"
          >
            {expanded ? <CaretDown size={11} /> : <CaretRight size={11} />}
            <span>{expanded ? m.watchtower.hideDetail : m.watchtower.inspectDetail}</span>
          </button>
          {expanded && (
            <pre className="mt-1.5 overflow-x-auto rounded-lg bg-slate-50 p-2 font-mono text-[10px] leading-relaxed text-slate-600 dark:bg-zinc-900 dark:text-zinc-300">
              {event.detailJson}
            </pre>
          )}
        </div>
      )}
    </article>
  );
}

function PendingApprovalCard({
  approval,
  busyId,
  onDecision,
}: {
  approval: PendingPermissionRequest;
  busyId: string | null;
  onDecision: (requestId: string, decision: "ALLOW_ONCE" | "REJECT", note?: string) => Promise<void>;
}) {
  const { m } = useI18n();
  const [note, setNote] = useState("");
  const isBusy = busyId === approval.requestId;

  return (
    <div className="rounded-2xl border border-amber-300 bg-amber-50/80 p-4 dark:border-amber-500/50 dark:bg-amber-950/35">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
          <ShieldWarning size={16} weight="fill" className="shrink-0 text-amber-600 dark:text-amber-400" />
          <span>{m.watchtower.greyZoneIntercepted}</span>
        </div>
        <span className="rounded-full bg-amber-200/80 px-2 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-900/80 dark:text-amber-200">
          {m.watchtower.pendingBadge}
        </span>
      </div>

      <div className="mt-2 space-y-1.5 text-xs text-amber-900/90 dark:text-amber-100/90">
        <div>
          <span>{m.watchtower.colleagueLabel}:</span>{" "}
          <span className="font-semibold">{approval.guestName}</span> ·{" "}
          <span>{m.watchtower.toolLabel}:</span>{" "}
          <span className="font-mono font-semibold">{approval.toolName}</span>
        </div>
        <div className="rounded-xl border border-amber-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-800 dark:border-amber-500/30 dark:bg-zinc-950 dark:text-amber-200">
          {approval.commandOrPath}
        </div>
        <p className="text-[11px] text-amber-800/80 dark:text-amber-200/80">{approval.reason}</p>
      </div>

      <input
        type="text"
        maxLength={400}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder={m.watchtower.auditNotePlaceholder}
        className="mt-2.5 h-8.5 w-full rounded-xl border border-amber-200 bg-white px-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-amber-400 focus:outline-none dark:border-amber-500/35 dark:bg-zinc-950 dark:text-zinc-100"
      />

      <div className="mt-2.5 flex items-center gap-2">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void onDecision(approval.requestId, "ALLOW_ONCE", note || undefined)}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-600 disabled:opacity-50"
        >
          <CheckCircle size={14} weight="bold" />
          <span>{m.watchtower.allowOnce}</span>
        </button>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void onDecision(approval.requestId, "REJECT", note || undefined)}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/40 dark:bg-zinc-900 dark:text-rose-300"
        >
          <XCircle size={14} weight="bold" />
          <span>{m.watchtower.reject}</span>
        </button>
      </div>
    </div>
  );
}

type ShareHistoryFilter = "ALL" | "ACTIVE" | "ENDED";

function ShareHistorySelector({
  shares,
  selectedShare,
  onSelectShareId,
  onClearEndedShares,
  clearingEnded,
  nowMs,
  reduceMotion,
}: {
  shares: ShareRecord[];
  selectedShare: ShareRecord | undefined;
  onSelectShareId: (shareId: string) => void;
  onClearEndedShares: () => Promise<void>;
  clearingEnded: boolean;
  nowMs: number;
  reduceMotion: boolean;
}) {
  const { locale, m } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [filter, setFilter] = useState<ShareHistoryFilter>("ALL");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;

    const handlePointerDown = (ev: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
    };

    const handleKeyDownCapture = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        setMenuOpen(false);
      }
    };

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDownCapture, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDownCapture, true);
    };
  }, [menuOpen]);

  const current = selectedShare ?? shares[0];
  if (!current) return null;

  const currentIdx = Math.max(
    0,
    shares.findIndex((item) => item.shareId === current.shareId),
  );
  const activeSharesCount = shares.filter((s) => isShareLive(s, nowMs)).length;
  const endedSharesCount = shares.length - activeSharesCount;

  const visibleShares = shares.filter((item) => {
    const live = isShareLive(item, nowMs);
    if (filter === "ACTIVE") return live;
    if (filter === "ENDED") return !live;
    return true;
  });

  const currentEnded = !isShareLive(current, nowMs);
  const currentSelf = current.audience === "SELF_REMOTE";
  const currentPending = current.status === "AWAITING_APPROVAL";

  return (
    <div ref={containerRef} className="relative z-20">
      <button
        id="watchtower-share-picker-trigger"
        type="button"
        aria-label={m.watchtower.channelSelectLabel}
        aria-haspopup="listbox"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((prev) => !prev)}
        className={`group flex w-full items-center justify-between gap-2.5 rounded-2xl border bg-white px-3 py-2.5 text-left shadow-2xs transition-all active:scale-[0.99] dark:bg-zinc-900 ${
          menuOpen
            ? "border-blue-500 ring-2 ring-blue-500/15 dark:border-blue-500/80"
            : "border-slate-200/90 hover:border-slate-300 dark:border-zinc-800 dark:hover:border-zinc-700"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-colors ${
              currentEnded
                ? "bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400"
                : currentPending
                  ? "bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400"
                  : "bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400"
            }`}
          >
            {currentSelf ? (
              <DeviceMobile size={15} weight="bold" />
            ) : (
              <Users size={15} weight="bold" />
            )}
            <span
              className={`absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-zinc-900 ${
                currentEnded
                  ? "bg-slate-300 dark:bg-zinc-600"
                  : currentPending
                    ? "bg-amber-500"
                    : "bg-emerald-500"
              }`}
            />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-slate-900 dark:text-zinc-100">
                {current.topic}
              </span>
              {current.requirePasscode && (
                <LockKey
                  size={12}
                  weight="fill"
                  className="shrink-0 text-slate-400 dark:text-zinc-500"
                />
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
              <span>
                {currentSelf
                  ? m.watchtower.audienceSelfBadge
                  : m.watchtower.audienceTeammateBadge}
              </span>
              <span className="text-slate-300 dark:text-zinc-700">·</span>
              <span className="truncate max-w-[110px]">{current.workspaceName}</span>
              <span className="text-slate-300 dark:text-zinc-700">·</span>
              <span className="shrink-0">{formatClockTime(current.createdAt)}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-medium text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
            {m.watchtower.historyCountBadge(currentIdx + 1, shares.length)}
          </span>
          <CaretDown
            size={14}
            weight="bold"
            className={`text-slate-400 transition-transform duration-150 group-hover:text-slate-600 dark:text-zinc-500 dark:group-hover:text-zinc-300 ${
              menuOpen ? "rotate-180 text-blue-600 dark:text-blue-400" : ""
            }`}
          />
        </div>
      </button>

      <AnimatePresence>
        {menuOpen && (
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: -6, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? undefined : { opacity: 0, y: -4, scale: 0.985 }}
            transition={{ type: "spring", stiffness: 440, damping: 32 }}
            className="absolute right-0 left-0 mt-1.5 overflow-hidden rounded-2xl border border-slate-200/90 bg-white p-2 shadow-xl shadow-slate-900/10 dark:border-zinc-700/90 dark:bg-zinc-900 dark:shadow-black/50"
          >
            {shares.length > 2 && (
              <div className="mb-1.5 grid grid-cols-3 gap-1 rounded-xl bg-slate-100/90 p-1 dark:bg-zinc-800/80">
                {(
                  [
                    ["ALL", m.watchtower.historyFilterAll(shares.length)],
                    ["ACTIVE", m.watchtower.historyFilterActive(activeSharesCount)],
                    ["ENDED", m.watchtower.historyFilterEnded(endedSharesCount)],
                  ] as const
                ).map(([key, label]) => {
                  const activeTab = filter === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setFilter(key)}
                      className={`rounded-lg py-1 text-[11px] font-medium transition-all ${
                        activeTab
                          ? "bg-white text-slate-900 shadow-2xs dark:bg-zinc-950 dark:text-zinc-100"
                          : "text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}

            <div
              role="listbox"
              aria-label={m.watchtower.channelSelectLabel}
              className="max-h-[272px] space-y-1 overflow-y-auto pr-0.5"
            >
              {visibleShares.length === 0 ? (
                <div className="py-5 text-center text-xs text-slate-400 dark:text-zinc-500">
                  {m.watchtower.emptyFilteredShares}
                </div>
              ) : (
                visibleShares.map((item) => {
                  const isSelected = item.shareId === current.shareId;
                  const itemEnded = !isShareLive(item, nowMs);
                  const itemStatus = formatShareStatusLabel(
                    itemEnded ? "REVOKED" : item.status,
                    locale,
                  );
                  const itemSelf = item.audience === "SELF_REMOTE";

                  return (
                    <button
                      key={item.shareId}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onSelectShareId(item.shareId);
                        setMenuOpen(false);
                      }}
                      className={`flex w-full items-start justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition-all active:scale-[0.99] ${
                        isSelected
                          ? "bg-blue-50/75 ring-1 ring-blue-500/30 dark:bg-blue-950/35 dark:ring-blue-500/40"
                          : "hover:bg-slate-50 dark:hover:bg-zinc-800/70"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {itemSelf ? (
                            <DeviceMobile
                              size={13}
                              weight="bold"
                              className={
                                itemEnded
                                  ? "shrink-0 text-slate-400 dark:text-zinc-500"
                                  : "shrink-0 text-blue-600 dark:text-blue-400"
                              }
                            />
                          ) : (
                            <Users
                              size={13}
                              weight="bold"
                              className={
                                itemEnded
                                  ? "shrink-0 text-slate-400 dark:text-zinc-500"
                                  : "shrink-0 text-slate-600 dark:text-zinc-300"
                              }
                            />
                          )}
                          <span
                            className={`truncate text-xs font-medium ${
                              isSelected
                                ? "text-blue-950 dark:text-blue-100"
                                : itemEnded
                                  ? "text-slate-600 dark:text-zinc-300"
                                  : "text-slate-900 dark:text-zinc-100"
                            }`}
                          >
                            {item.topic}
                          </span>
                          {item.requirePasscode && (
                            <LockKey
                              size={11}
                              weight="fill"
                              className="shrink-0 text-slate-400 dark:text-zinc-500"
                            />
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                          <span
                            className={`rounded-full border px-1.5 py-0 text-[10px] font-medium ${itemStatus.pillClass}`}
                          >
                            {itemStatus.label}
                          </span>
                          <EngineBadge engine={item.engine} />
                          <span>{m.watchtower.turnsUsed(item.usedTurns, item.maxTurns)}</span>
                          <span className="text-slate-300 dark:text-zinc-700">·</span>
                          <span>{formatClockTime(item.createdAt)}</span>
                        </div>
                      </div>

                      {isSelected && (
                        <span className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white">
                          <Check size={11} weight="bold" />
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {endedSharesCount > 0 && (
              <div className="mt-1.5 border-t border-slate-100 pt-1.5 dark:border-zinc-800">
                <button
                  id="watchtower-clear-ended-btn"
                  type="button"
                  disabled={clearingEnded}
                  onClick={() => {
                    void onClearEndedShares().then(() => setMenuOpen(false));
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
                >
                  <Trash size={13} />
                  <span>{m.watchtower.clearEndedBtn(endedSharesCount)}</span>
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function LiveWatchtowerPanel({
  open,
  onClose,
  shares,
  activeShareId,
  onSelectShareId,
  snapshot,
  loading,
  latestSecretUrl,
  preferredOrigin,
  splitPreviewOpen,
  onToggleSplitPreview,
  onRevoke,
  onDecision,
  onWhisper,
  onDeleteShare,
  onClearEndedShares,
}: LiveWatchtowerPanelProps) {
  const { locale, m } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const reduceMotion = Boolean(prefersReducedMotion);

  const [auditFilter, setAuditFilter] = useState<AuditFilter>("ALL");
  const [whisperInput, setWhisperInput] = useState("");
  const [whisperSending, setWhisperSending] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [clearingEnded, setClearingEnded] = useState(false);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  const share = snapshot?.share ?? shares.find((s) => s.shareId === activeShareId) ?? shares[0];
  const resolvedShareUrl = share
    ? latestSecretUrl && latestSecretUrl.includes(share.shareId)
      ? latestSecretUrl
      : buildFullShareUrl(
          share.shareId,
          `/s/${share.shareId}`,
          getOwnerShareSecret(share.shareId),
          preferredOrigin,
        )
    : null;

  const isClosed = share ? !isShareLive(share, nowMs) : false;

  const pendingList =
    snapshot?.pendingApprovals.filter((item) => item.status === "PENDING") ?? [];

  const filteredEvents = (snapshot?.auditEvents ?? []).filter((ev) => {
    if (auditFilter === "ALL") return true;
    if (auditFilter === "THINKING") {
      return ev.eventType === "AGENT_THINKING" || ev.eventType === "AGENT_TOOL_CALL";
    }
    if (auditFilter === "SECURITY") {
      return (
        ev.eventType === "TOOL_INTERCEPTED" ||
        ev.eventType === "APPROVAL_REQUESTED" ||
        ev.eventType === "APPROVAL_RESOLVED" ||
        ev.eventType === "SHARE_REVOKED"
      );
    }
    return (
      ev.eventType === "GUEST_PROMPT" ||
      ev.eventType === "AGENT_TOOL_CALL" ||
      ev.eventType === "AGENT_REPLY" ||
      ev.eventType === "OWNER_WHISPER" ||
      ev.eventType === "GUEST_AUTH"
    );
  }).slice().reverse();

  const handleKillSwitch = async () => {
    setActionError(null);
    setRevoking(true);
    try {
      await onRevoke();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : m.watchtower.errRevoke);
    } finally {
      setRevoking(false);
    }
  };

  const handleApprovalDecision = async (
    requestId: string,
    decision: "ALLOW_ONCE" | "REJECT",
    note?: string,
  ) => {
    setActionError(null);
    setBusyApprovalId(requestId);
    try {
      await onDecision(requestId, decision, note);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : m.watchtower.errApproval);
    } finally {
      setBusyApprovalId(null);
    }
  };

  const handleWhisperSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = whisperInput.trim();
    if (!clean) return;
    setActionError(null);
    setWhisperSending(true);
    try {
      await onWhisper(clean);
      setWhisperInput("");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : m.watchtower.errWhisper);
    } finally {
      setWhisperSending(false);
    }
  };

  const handleDeleteCurrentShare = async () => {
    if (!share) return;
    setActionError(null);
    setDeleting(true);
    try {
      await onDeleteShare(share.shareId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : m.watchtower.errDelete);
    } finally {
      setDeleting(false);
    }
  };

  const handleClearEndedClick = async () => {
    setActionError(null);
    setClearingEnded(true);
    try {
      await onClearEndedShares();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : m.watchtower.errDelete);
    } finally {
      setClearingEnded(false);
    }
  };

  const statusBadge = share
    ? formatShareStatusLabel(isClosed ? "REVOKED" : share.status, locale)
    : null;
  const countdown = share ? formatCountdown(share.expiresAt, nowMs, locale) : null;
  const showHandoffSummary =
    Boolean(snapshot?.handoff) &&
    ((share?.usedTurns ?? 0) > 0 || Boolean(snapshot?.handoff?.draftDiffPreview));

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <motion.div
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={reduceMotion ? undefined : { opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-900/25 backdrop-blur-[1px] dark:bg-black/50"
          />

          <motion.aside
            aria-label={m.watchtower.drawerTitle}
            initial={reduceMotion ? false : { x: "100%" }}
            animate={{ x: 0 }}
            exit={reduceMotion ? undefined : { x: "100%" }}
            transition={{ type: "spring", stiffness: 360, damping: 34 }}
            className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
          >
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-100 px-5 dark:border-zinc-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {m.watchtower.drawerTitle}
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label={m.common.close}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <X size={16} />
              </button>
            </div>

            {shares.length === 0 && !snapshot ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                <div className="max-w-xs space-y-2">
                  <p className="text-sm font-semibold text-slate-800 dark:text-zinc-200">
                    {m.watchtower.emptyTitle}
                  </p>
                  <p className="text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                    {m.watchtower.emptyDesc}
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-3 border-b border-slate-100 bg-[#f7f8fa] p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
                  {shares.length > 1 && (
                    <ShareHistorySelector
                      shares={shares}
                      selectedShare={share}
                      onSelectShareId={onSelectShareId}
                      onClearEndedShares={handleClearEndedClick}
                      clearingEnded={clearingEnded}
                      nowMs={nowMs}
                      reduceMotion={reduceMotion}
                    />
                  )}

                  {share && resolvedShareUrl && !isClosed && (
                    <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-2xs dark:border-zinc-800 dark:bg-zinc-900">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200">
                        <LinkSimple size={14} className="text-blue-600 dark:text-blue-400" />
                        <span className="truncate">{share.topic}</span>
                      </div>
                      <div className="mt-2 truncate rounded-xl bg-slate-50 px-3 py-1.5 font-mono text-[11px] text-slate-600 select-all dark:bg-zinc-950 dark:text-zinc-300">
                        {resolvedShareUrl}
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <CopyActionButton
                          value={resolvedShareUrl}
                          label={m.watchtower.copySecretLink}
                          copiedLabel={m.watchtower.linkCopied}
                          variant="primary"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            onToggleSplitPreview();
                            onClose();
                          }}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                        >
                          <Columns size={14} />
                          <span>
                            {splitPreviewOpen ? m.watchtower.hideSplit : m.watchtower.splitPreview}
                          </span>
                        </button>
                        <a
                          href={resolvedShareUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                        >
                          <ArrowSquareOut size={14} />
                          <span>{m.watchtower.openAsColleague}</span>
                        </a>
                      </div>
                    </div>
                  )}

                  {share && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {statusBadge && (
                          <span
                            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${statusBadge.pillClass}`}
                          >
                            {statusBadge.label}
                          </span>
                        )}
                        <EngineBadge engine={share.engine} />
                        <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200/80 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800">
                          {m.watchtower.turnsUsed(share.usedTurns, share.maxTurns)}
                        </span>
                        {countdown && !isClosed && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200/80 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800">
                            <ClockCountdown size={12} className="text-blue-600 dark:text-blue-400" />
                            <span>{countdown.label}</span>
                          </span>
                        )}
                      </div>

                      {!isClosed ? (
                        <button
                          id="watchtower-end-share-btn"
                          type="button"
                          disabled={revoking}
                          onClick={() => void handleKillSwitch()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-100 disabled:opacity-50 dark:border-rose-500/40 dark:bg-rose-950/60 dark:text-rose-300"
                        >
                          <Prohibit size={14} weight="bold" />
                          <span>{revoking ? m.watchtower.closingBtn : m.watchtower.killSwitchBtn}</span>
                        </button>
                      ) : (
                        <button
                          id="watchtower-delete-share-btn"
                          type="button"
                          disabled={deleting}
                          onClick={() => void handleDeleteCurrentShare()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-rose-500/40 dark:hover:bg-rose-950/50 dark:hover:text-rose-300"
                        >
                          <Trash size={14} />
                          <span>{m.watchtower.deleteRecordBtn}</span>
                        </button>
                      )}
                    </div>
                  )}

                  {actionError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
                    >
                      {actionError}
                    </div>
                  )}
                </div>

                <div className="flex-1 space-y-4 overflow-y-auto p-4">
                  {pendingList.map((pending) => (
                    <PendingApprovalCard
                      key={pending.requestId}
                      approval={pending}
                      busyId={busyApprovalId}
                      onDecision={handleApprovalDecision}
                    />
                  ))}

                  {isClosed && !showHandoffSummary && (
                    <div className="rounded-2xl border border-slate-200/80 bg-[#f7f8fa] px-4 py-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-950/60">
                      <div className="font-medium text-slate-700 dark:text-zinc-200">
                        {m.watchtower.endedBanner}
                      </div>
                      <p className="mt-1 text-slate-500 dark:text-zinc-400">
                        {m.watchtower.endedNoTurnsDesc}
                      </p>
                    </div>
                  )}

                  {showHandoffSummary && snapshot?.handoff && (
                    <section
                      aria-label={m.watchtower.mergeCardAria}
                      className="space-y-3 rounded-2xl border border-blue-200/80 bg-blue-50/40 p-4 dark:border-blue-500/35 dark:bg-blue-950/20"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                          {m.watchtower.mergeCardTitle}
                        </h3>
                        <CopyActionButton
                          value={snapshot.handoff.injectionXmlPayload}
                          label={m.watchtower.copyXml}
                          copiedLabel={m.watchtower.xmlCopied}
                          variant="primary"
                        />
                      </div>

                      <div className="space-y-2 rounded-xl bg-white p-3 ring-1 ring-slate-200/70 dark:bg-zinc-900 dark:ring-zinc-800">
                        <div className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                          {m.watchtower.agreedDecisions(snapshot.handoff.agreedPoints.length)}
                        </div>
                        <ul className="space-y-1 text-xs text-slate-700 dark:text-zinc-200">
                          {snapshot.handoff.agreedPoints.map((pt, i) => (
                            <li key={i} className="leading-relaxed">
                              {i + 1}. {pt}
                            </li>
                          ))}
                        </ul>
                      </div>

                      {snapshot.handoff.openQuestions.length > 0 && (
                        <div className="space-y-2 rounded-xl bg-white p-3 ring-1 ring-slate-200/70 dark:bg-zinc-900 dark:ring-zinc-800">
                          <div className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                            {m.watchtower.openQuestions(snapshot.handoff.openQuestions.length)}
                          </div>
                          <ul className="space-y-1 text-xs text-slate-700 dark:text-zinc-200">
                            {snapshot.handoff.openQuestions.map((q, i) => (
                              <li key={i} className="leading-relaxed">
                                {i + 1}. {q}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </section>
                  )}

                  <div className="space-y-2.5">
                    {snapshot?.liveActivity && (
                      <div className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50/80 px-3 py-2 text-xs text-blue-800 dark:border-blue-500/40 dark:bg-blue-950/40 dark:text-blue-200">
                        <Sparkle size={14} weight="fill" className="shrink-0 animate-pulse text-blue-600 dark:text-blue-400" />
                        <span className="truncate font-medium">
                          {m.watchtower.liveActivityBanner(
                            snapshot.liveActivity.summary,
                            snapshot.liveActivity.toolCount,
                          )}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                        {m.watchtower.auditStreamTitle}
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {(
                          [
                            ["ALL", m.watchtower.filterAll],
                            ["CONVERSATION", m.watchtower.filterTurns],
                            ["THINKING", m.watchtower.filterThinking],
                            ["SECURITY", m.watchtower.filterSecurity],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setAuditFilter(key)}
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                              auditFilter === key
                                ? "bg-blue-600 text-white"
                                : "bg-slate-100 text-slate-600 hover:bg-slate-200/70 dark:bg-zinc-800 dark:text-zinc-300"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {loading && !snapshot ? (
                      <div className="space-y-2">
                        <div className="h-16 animate-pulse rounded-xl bg-slate-100 dark:bg-zinc-800" />
                        <div className="h-16 animate-pulse rounded-xl bg-slate-100 dark:bg-zinc-800" />
                      </div>
                    ) : filteredEvents.length === 0 ? (
                      <div className="rounded-2xl bg-slate-50 p-5 text-center text-xs text-slate-400 dark:bg-zinc-950/50 dark:text-zinc-500">
                        {m.watchtower.emptyAuditEvents}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {filteredEvents.map((ev) => (
                          <AuditEventItem key={ev.eventId} event={ev} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {!isClosed && share && (
                  <form
                    onSubmit={(e) => void handleWhisperSubmit(e)}
                    className="border-t border-slate-100 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-900"
                  >
                    <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-[#f7f8fa] px-3 py-1.5 focus-within:border-blue-500 focus-within:bg-white dark:border-zinc-700 dark:bg-zinc-950">
                      <input
                        id="owner-whisper-input"
                        type="text"
                        maxLength={2000}
                        value={whisperInput}
                        onChange={(e) => setWhisperInput(e.target.value)}
                        placeholder={m.watchtower.whisperPlaceholder}
                        aria-label={m.watchtower.whisperPlaceholder}
                        className="h-8 flex-1 bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
                      />
                      <button
                        type="submit"
                        disabled={whisperSending || whisperInput.trim().length === 0}
                        aria-label={m.watchtower.sendWhisper}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white transition-colors hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-600"
                      >
                        <ArrowUp size={14} weight="bold" />
                      </button>
                    </div>
                  </form>
                )}
              </>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
