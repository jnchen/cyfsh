import { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type {
  AuditEvent,
  MergeResolution,
  PendingPermissionRequest,
  ShareRecord,
  WatchtowerSnapshot,
} from "@cyfsh/protocol";
import {
  Archive,
  ArrowSquareOut,
  CaretDown,
  CaretRight,
  CheckCircle,
  ClockCountdown,
  Columns,
  Cpu,
  Eye,
  Fingerprint,
  GitDiff,
  GitMerge,
  Key,
  LinkSimple,
  PaperPlaneRight,
  Prohibit,
  ShieldCheck,
  ShieldWarning,
  UserCircle,
  WarningOctagon,
  XCircle,
} from "@phosphor-icons/react";
import {
  buildFullShareUrl,
  formatClockTime,
  formatCountdown,
  formatShareStatusLabel,
  getOwnerShareSecret,
} from "../lib/format";
import { useI18n } from "../lib/i18n";
import { CopyActionButton, EngineBadge } from "./BrandAndBadges";

export interface LiveWatchtowerPanelProps {
  shares: ShareRecord[];
  activeShareId: string | null;
  onSelectShareId: (shareId: string) => void;
  snapshot: WatchtowerSnapshot | null;
  loading: boolean;
  latestSecretUrl: string | null;
  splitPreviewOpen: boolean;
  onToggleSplitPreview: () => void;
  onRevoke: () => Promise<void>;
  onDecision: (requestId: string, decision: "ALLOW_ONCE" | "REJECT", note?: string) => Promise<void>;
  onWhisper: (message: string) => Promise<void>;
  onMerge: (resolution: MergeResolution) => Promise<void>;
}

type AuditFilter = "ALL" | "CONVERSATION" | "THINKING" | "SECURITY";

function AuditEventItem({
  event,
  reduceMotion,
}: {
  event: AuditEvent;
  reduceMotion: boolean;
}) {
  const { m } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const isThinking = event.eventType === "AGENT_THINKING";
  const isIntercepted = event.eventType === "TOOL_INTERCEPTED";
  const isApproval =
    event.eventType === "APPROVAL_REQUESTED" || event.eventType === "APPROVAL_RESOLVED";
  const isWhisper = event.eventType === "OWNER_WHISPER";

  const cardStyle = isIntercepted
    ? "border-rose-500/50 bg-rose-950/35 text-rose-100"
    : isThinking
      ? "border-zinc-700/90 bg-zinc-950 text-zinc-200"
      : isApproval
        ? "border-amber-500/45 bg-amber-950/25 text-zinc-100"
        : isWhisper
          ? "border-emerald-500/40 bg-emerald-950/20 text-zinc-100"
          : "border-zinc-800/80 bg-zinc-900/60 text-zinc-200";

  return (
    <motion.article
      layout={!reduceMotion}
      initial={reduceMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 320, damping: 28 }}
      className={`rounded-xl border p-3 ${cardStyle}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-[10px] text-zinc-400">#{event.seq}</span>

          {isThinking ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 whitespace-nowrap">
              <Eye size={11} />
              <span>{m.watchtower.thinkingOwnerOnly}</span>
            </span>
          ) : isIntercepted ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/50 bg-rose-950/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-300 whitespace-nowrap">
              <WarningOctagon size={11} weight="fill" />
              <span>{m.watchtower.toolBlocked}</span>
            </span>
          ) : isWhisper ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-950/70 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 whitespace-nowrap">
              <Key size={11} />
              <span>{m.watchtower.whisperPrivate}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] font-semibold text-zinc-200 whitespace-nowrap">
              {event.actor === "GUEST" ? <UserCircle size={11} /> : <Cpu size={11} />}
              <span>{event.eventType}</span>
            </span>
          )}

          <span className="text-[11px] font-medium text-zinc-300">{event.actorLabel}</span>
        </div>

        <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-400">
          <span
            title={`SHA-256 Event Hash: ${event.eventHash}\nPrev Hash: ${event.prevHash}`}
            className="inline-flex items-center gap-1 rounded bg-zinc-950/90 px-1.5 py-0.5 text-zinc-300"
          >
            <Fingerprint size={11} className="text-emerald-400" />
            <span>{event.eventHash.slice(0, 10)}</span>
          </span>
          <time>{formatClockTime(event.createdAt)}</time>
        </div>
      </div>

      <p
        className={`mt-2 whitespace-pre-wrap break-words leading-relaxed ${
          isThinking ? "font-mono text-xs text-zinc-300" : "text-xs text-zinc-100"
        }`}
      >
        {event.summary}
      </p>

      {event.detailJson && event.detailJson !== "{}" && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-400 hover:text-zinc-200 whitespace-nowrap"
          >
            {expanded ? <CaretDown size={11} /> : <CaretRight size={11} />}
            <span>{expanded ? m.watchtower.hideDetail : m.watchtower.inspectDetail}</span>
          </button>
          {expanded && (
            <pre className="mt-1.5 overflow-x-auto rounded-lg border border-zinc-800/90 bg-zinc-950 p-2 font-mono text-[10px] leading-relaxed text-zinc-300">
              {event.detailJson}
            </pre>
          )}
        </div>
      )}
    </motion.article>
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
    <div className="rounded-xl border border-amber-500/60 bg-amber-950/40 p-3.5 shadow-[inset_0_1px_0_rgba(245,158,11,0.2)]">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
          <ShieldWarning size={16} weight="fill" className="shrink-0 text-amber-400" />
          <span>{m.watchtower.greyZoneIntercepted}</span>
        </div>
        <span className="rounded-full border border-amber-500/50 bg-amber-950/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300 whitespace-nowrap">
          {m.watchtower.pendingBadge}
        </span>
      </div>

      <div className="mt-2 space-y-1.5 text-xs text-amber-100/90">
        <div>
          <span className="text-amber-300/80">{m.watchtower.colleagueLabel}</span>{" "}
          <span className="font-semibold">{approval.guestName}</span> ·{" "}
          <span className="text-amber-300/80">{m.watchtower.toolLabel}</span>{" "}
          <span className="font-mono font-semibold">{approval.toolName}</span>
        </div>
        <div className="rounded-lg border border-amber-500/35 bg-zinc-950/90 px-2.5 py-1.5 font-mono text-xs text-amber-200">
          {approval.commandOrPath}
        </div>
        <p className="text-[11px] text-amber-200/80">{approval.reason}</p>
      </div>

      <div className="mt-2.5 flex flex-col gap-1">
        <label
          htmlFor={`approval-note-${approval.requestId}`}
          className="text-[11px] font-medium text-amber-200"
        >
          {m.watchtower.auditNoteLabel}
        </label>
        <input
          id={`approval-note-${approval.requestId}`}
          type="text"
          maxLength={400}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={m.watchtower.auditNotePlaceholder}
          className="h-8 rounded-lg border border-amber-500/35 bg-zinc-950 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400 focus:outline-none"
        />
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void onDecision(approval.requestId, "ALLOW_ONCE", note || undefined)}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300 disabled:opacity-50 whitespace-nowrap active:scale-[0.98]"
        >
          <CheckCircle size={14} weight="bold" />
          <span>{m.watchtower.allowOnce}</span>
        </button>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void onDecision(approval.requestId, "REJECT", note || undefined)}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-950/70 px-3 py-1.5 text-xs font-semibold text-rose-200 transition-colors hover:bg-rose-900/80 disabled:opacity-50 whitespace-nowrap active:scale-[0.98]"
        >
          <XCircle size={14} weight="bold" />
          <span>{m.watchtower.reject}</span>
        </button>
      </div>
    </div>
  );
}

export function LiveWatchtowerPanel({
  shares,
  activeShareId,
  onSelectShareId,
  snapshot,
  loading,
  latestSecretUrl,
  splitPreviewOpen,
  onToggleSplitPreview,
  onRevoke,
  onDecision,
  onWhisper,
  onMerge,
}: LiveWatchtowerPanelProps) {
  const { locale, m } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const reduceMotion = Boolean(prefersReducedMotion);

  const [auditFilter, setAuditFilter] = useState<AuditFilter>("ALL");
  const [whisperInput, setWhisperInput] = useState("");
  const [whisperSending, setWhisperSending] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [merging, setMerging] = useState<MergeResolution | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  if (shares.length === 0 && !snapshot) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center">
        <div className="max-w-xs space-y-2">
          <p className="text-sm font-semibold text-zinc-200">{m.watchtower.emptyTitle}</p>
          <p className="text-xs leading-relaxed text-zinc-400">{m.watchtower.emptyDesc}</p>
        </div>
      </div>
    );
  }

  const share = snapshot?.share ?? shares.find((s) => s.shareId === activeShareId) ?? shares[0];
  const resolvedShareUrl = share
    ? latestSecretUrl && latestSecretUrl.includes(share.shareId)
      ? latestSecretUrl
      : buildFullShareUrl(share.shareId, `/s/${share.shareId}`, getOwnerShareSecret(share.shareId))
    : null;

  const hasSecretFragment = Boolean(resolvedShareUrl && resolvedShareUrl.includes("#"));
  const isClosed =
    share?.status === "REVOKED" || share?.status === "MERGED" || share?.status === "ARCHIVED";

  const pendingList =
    snapshot?.pendingApprovals.filter((item) => item.status === "PENDING") ?? [];

  const filteredEvents = (snapshot?.auditEvents ?? []).filter((ev) => {
    if (auditFilter === "ALL") return true;
    if (auditFilter === "THINKING") return ev.eventType === "AGENT_THINKING";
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
      ev.eventType === "AGENT_REPLY" ||
      ev.eventType === "OWNER_WHISPER" ||
      ev.eventType === "GUEST_AUTH"
    );
  });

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

  const handleMergeClick = async (resolution: MergeResolution) => {
    setActionError(null);
    setMerging(resolution);
    try {
      await onMerge(resolution);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : m.watchtower.errMerge);
    } finally {
      setMerging(null);
    }
  };

  const statusBadge = share ? formatShareStatusLabel(share.status, locale) : null;
  const countdown = share ? formatCountdown(share.expiresAt, nowMs, locale) : null;

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-3 border-b border-zinc-800/80 bg-zinc-900/60 p-3.5">
        {shares.length > 1 && (
          <div className="flex flex-col gap-1">
            <label htmlFor="watchtower-share-select" className="text-[11px] font-medium text-zinc-300">
              {m.watchtower.channelSelectLabel}
            </label>
            <select
              id="watchtower-share-select"
              value={share?.shareId ?? ""}
              onChange={(e) => onSelectShareId(e.target.value)}
              className="h-8 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
            >
              {shares.map((item) => (
                <option key={item.shareId} value={item.shareId}>
                  {item.shareId} · {item.topic} ({formatShareStatusLabel(item.status, locale).label})
                </option>
              ))}
            </select>
          </div>
        )}

        {share && resolvedShareUrl && !isClosed && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-200">
                <LinkSimple size={14} className="text-emerald-400" />
                <span>{m.watchtower.secretLinkTitle}</span>
              </span>
              {!hasSecretFragment && (
                <span className="font-mono text-[10px] text-amber-300">
                  {m.watchtower.secretCachedNote}
                </span>
              )}
            </div>
            <div className="mt-1.5 truncate rounded-lg border border-zinc-800/90 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300">
              {resolvedShareUrl}
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <CopyActionButton
                value={resolvedShareUrl}
                label={m.watchtower.copySecretLink}
                copiedLabel={m.watchtower.linkCopied}
                variant="primary"
              />
              <a
                href={resolvedShareUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:border-zinc-600 hover:bg-zinc-800 whitespace-nowrap"
              >
                <ArrowSquareOut size={14} />
                <span>{m.watchtower.openAsColleague}</span>
              </a>
              <button
                type="button"
                onClick={onToggleSplitPreview}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:border-zinc-600 hover:bg-zinc-800 whitespace-nowrap"
              >
                <Columns size={14} />
                <span>
                  {splitPreviewOpen ? m.watchtower.hideSplit : m.watchtower.splitPreview}
                </span>
              </button>
            </div>
          </div>
        )}

        {share && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {statusBadge && (
                <span
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold whitespace-nowrap ${statusBadge.pillClass}`}
                >
                  {statusBadge.label}
                </span>
              )}
              <EngineBadge engine={share.engine} />
              <span className="rounded-full border border-zinc-800 bg-zinc-950 px-2.5 py-0.5 font-mono text-[10px] text-zinc-300 whitespace-nowrap">
                {m.watchtower.turnsUsed(share.usedTurns, share.maxTurns)}
              </span>
              {countdown && !isClosed && (
                <span className="inline-flex items-center gap-1 rounded-full border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[10px] text-zinc-300 whitespace-nowrap">
                  <ClockCountdown size={11} className="text-emerald-400" />
                  <span>{countdown.label}</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold whitespace-nowrap ${
                  snapshot?.auditChainValid !== false
                    ? "border-emerald-500/40 bg-emerald-950/60 text-emerald-300"
                    : "border-rose-500/50 bg-rose-950/70 text-rose-300"
                }`}
              >
                {snapshot?.auditChainValid !== false ? (
                  <ShieldCheck size={12} weight="fill" />
                ) : (
                  <ShieldWarning size={12} weight="fill" />
                )}
                <span>
                  {snapshot?.auditChainValid !== false
                    ? m.watchtower.chainVerified
                    : m.watchtower.chainAlert}
                </span>
              </span>

              {!isClosed && (
                <button
                  type="button"
                  disabled={revoking}
                  onClick={() => void handleKillSwitch()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                >
                  <Prohibit size={14} weight="bold" />
                  <span>{revoking ? m.watchtower.closingBtn : m.watchtower.killSwitchBtn}</span>
                </button>
              )}
            </div>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/50 bg-rose-950/60 px-3 py-2 text-xs text-rose-200"
          >
            {actionError}
          </div>
        )}
      </div>

      <div className="flex-1 space-y-3.5 overflow-y-auto p-3.5">
        <AnimatePresence initial={false}>
          {pendingList.map((pending) => (
            <motion.div
              key={pending.requestId}
              initial={reduceMotion ? false : { opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduceMotion ? undefined : { opacity: 0, scale: 0.98 }}
              transition={{ type: "spring", stiffness: 360, damping: 28 }}
            >
              <PendingApprovalCard
                approval={pending}
                busyId={busyApprovalId}
                onDecision={handleApprovalDecision}
              />
            </motion.div>
          ))}
        </AnimatePresence>

        {snapshot?.handoff && (
          <section
            aria-label={m.watchtower.mergeCardAria}
            className="space-y-3 rounded-xl border border-emerald-500/50 bg-zinc-900/90 p-4 shadow-[inset_0_1px_0_rgba(16,185,129,0.16)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitMerge size={16} weight="duotone" className="text-emerald-400" />
                <h3 className="text-xs font-semibold text-zinc-100">
                  {m.watchtower.mergeCardTitle}
                </h3>
              </div>
              {share?.mergeResolution && (
                <span className="rounded-full border border-emerald-500/45 bg-emerald-950/70 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 whitespace-nowrap">
                  {m.watchtower.resolvedPrefix} {share.mergeResolution}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-3">
                <div className="font-mono text-[10px] font-semibold text-emerald-400">
                  {m.watchtower.agreedDecisions(snapshot.handoff.agreedPoints.length)}
                </div>
                <ul className="mt-1.5 space-y-1.5 text-xs text-zinc-200">
                  {snapshot.handoff.agreedPoints.map((pt, i) => (
                    <li key={i} className="leading-snug">
                      {i + 1}. {pt}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-3">
                <div className="font-mono text-[10px] font-semibold text-amber-300">
                  {m.watchtower.openQuestions(snapshot.handoff.openQuestions.length)}
                </div>
                <ul className="mt-1.5 space-y-1.5 text-xs text-zinc-200">
                  {snapshot.handoff.openQuestions.map((q, i) => (
                    <li key={i} className="leading-snug">
                      {i + 1}. {q}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {snapshot.handoff.draftDiffPreview && (
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold text-zinc-400">
                  <GitDiff size={12} className="text-emerald-400" />
                  <span>{m.watchtower.draftDiffHeader}</span>
                </div>
                <pre className="max-h-36 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300">
                  {snapshot.handoff.draftDiffPreview}
                </pre>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] font-semibold text-zinc-300">
                  {m.watchtower.xmlPayloadHeader}
                </span>
                <CopyActionButton
                  value={snapshot.handoff.injectionXmlPayload}
                  label={m.watchtower.copyXml}
                  copiedLabel={m.watchtower.xmlCopied}
                />
              </div>
              <pre className="max-h-40 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] leading-relaxed text-emerald-300">
                {snapshot.handoff.injectionXmlPayload}
              </pre>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={merging !== null}
                onClick={() => void handleMergeClick("SUMMARY_INJECTED")}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap active:scale-[0.98]"
              >
                <CheckCircle size={14} weight="bold" />
                <span>{m.watchtower.injectSummary}</span>
              </button>
              <button
                type="button"
                disabled={merging !== null}
                onClick={() => void handleMergeClick("PATCH_AND_SUMMARY")}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-950/60 px-3 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/70 disabled:opacity-50 whitespace-nowrap active:scale-[0.98]"
              >
                <GitMerge size={14} weight="bold" />
                <span>{m.watchtower.applyPatchAndSummary}</span>
              </button>
              <button
                type="button"
                disabled={merging !== null}
                onClick={() => void handleMergeClick("ARCHIVED_ONLY")}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap active:scale-[0.98]"
              >
                <Archive size={14} />
                <span>{m.watchtower.archiveOnly}</span>
              </button>
            </div>
          </section>
        )}

        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-zinc-200">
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
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                    auditFilter === key
                      ? "border-emerald-500/50 bg-emerald-500 text-zinc-950 font-semibold"
                      : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:text-zinc-100"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {loading && !snapshot ? (
            <div className="space-y-2">
              <div className="h-20 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/60" />
              <div className="h-20 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/60" />
            </div>
          ) : filteredEvents.length === 0 ? (
            <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4 text-center text-xs text-zinc-400">
              {m.watchtower.emptyAuditEvents}
            </div>
          ) : (
            <div className="space-y-2">
              {filteredEvents.map((ev) => (
                <AuditEventItem key={ev.eventId} event={ev} reduceMotion={reduceMotion} />
              ))}
            </div>
          )}
        </div>
      </div>

      {!isClosed && share && (
        <form
          onSubmit={(e) => void handleWhisperSubmit(e)}
          className="border-t border-zinc-800/80 bg-zinc-900/75 p-3"
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor="owner-whisper-input" className="text-[11px] font-medium text-zinc-300">
              {m.watchtower.whisperLabel}
            </label>
            <div className="flex items-center gap-2">
              <input
                id="owner-whisper-input"
                type="text"
                maxLength={2000}
                value={whisperInput}
                onChange={(e) => setWhisperInput(e.target.value)}
                placeholder={m.watchtower.whisperPlaceholder}
                className="h-9 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
              />
              <button
                type="submit"
                disabled={whisperSending || whisperInput.trim().length === 0}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap active:scale-[0.98]"
              >
                <PaperPlaneRight size={14} weight="bold" />
                <span>{m.watchtower.sendWhisper}</span>
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
