import { useState } from "react";
import type {
  ContextMode,
  DiscoveredMessage,
  DiscoveredSessionDetail,
} from "@cyfsh/protocol";
import {
  CaretDown,
  CaretRight,
  CheckSquare,
  Cpu,
  FileCode,
  GitBranch,
  ShieldWarning,
  Square,
  TerminalWindow,
  UserCircle,
} from "@phosphor-icons/react";
import { formatClockTime } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { EngineBadge } from "./BrandAndBadges";

export interface SessionTranscriptPaneProps {
  session: DiscoveredSessionDetail | null;
  loading: boolean;
  contextMode: ContextMode;
  selectedMessageIds: string[];
  onToggleMessage: (messageId: string) => void;
  onSelectAllMessages: () => void;
  onClearSelectedMessages: () => void;
}

function MessageTraceDrawer({ message }: { message: DiscoveredMessage }) {
  const { m } = useI18n();
  const [open, setOpen] = useState(false);
  const hasThinking = Boolean(message.thinkingSummary && message.thinkingSummary.trim().length > 0);
  const toolCount = message.toolCalls?.length ?? 0;

  if (!hasThinking && toolCount === 0) {
    return null;
  }

  return (
    <div className="mt-2.5 rounded-lg border border-zinc-800/90 bg-zinc-950/90">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] font-medium text-zinc-300 hover:text-zinc-100 whitespace-nowrap"
      >
        <span className="inline-flex items-center gap-1.5">
          {open ? <CaretDown size={12} /> : <CaretRight size={12} />}
          <span>
            {m.transcript.internalTrace}
            {hasThinking ? m.transcript.reasoningSummary : ""}
            {toolCount > 0 ? m.transcript.toolCallsCount(toolCount) : ""}
          </span>
        </span>
        <span className="font-mono text-[10px] text-zinc-400">{m.transcript.hostOnly}</span>
      </button>

      {open && (
        <div className="space-y-2 border-t border-zinc-800/80 px-3 py-2.5 text-xs">
          {hasThinking && (
            <div className="space-y-1">
              <div className="font-mono text-[10px] font-semibold text-zinc-400">
                {m.transcript.thinkingSummaryHeader}
              </div>
              <p className="font-mono text-[11px] leading-relaxed text-zinc-300">
                {message.thinkingSummary}
              </p>
            </div>
          )}

          {message.toolCalls && message.toolCalls.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-mono text-[10px] font-semibold text-zinc-400">
                {m.transcript.toolInvocationsHeader}
              </div>
              {message.toolCalls.map((tc, index) => (
                <div
                  key={`${message.id}_tc_${index}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-zinc-800/80 bg-zinc-900/70 px-2.5 py-1.5 font-mono text-[11px]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <TerminalWindow size={13} className="shrink-0 text-emerald-400" />
                    <span className="font-semibold text-zinc-200">{tc.name}</span>
                    <span className="truncate text-zinc-400">{tc.summary}</span>
                  </div>
                  {tc.isSensitive && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-950/60 px-2 py-0.5 text-[10px] font-semibold text-rose-300 whitespace-nowrap">
                      <ShieldWarning size={11} />
                      <span>{m.transcript.sensitiveStripped}</span>
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function SessionTranscriptPane({
  session,
  loading,
  contextMode,
  selectedMessageIds,
  onToggleMessage,
  onSelectAllMessages,
  onClearSelectedMessages,
}: SessionTranscriptPaneProps) {
  const { m } = useI18n();
  const isCherryPick = contextMode === "MODE_B_CHERRY_PICK";
  const selectableCount =
    session?.messages.filter((msg) => msg.role === "user" || msg.role === "assistant").length ?? 0;

  return (
    <section
      aria-label={m.transcript.ariaLabel}
      className="flex h-full min-w-0 flex-col border-b border-zinc-800/80 bg-zinc-950 lg:border-r lg:border-b-0"
    >
      {loading ? (
        <div className="space-y-4 p-5">
          <div className="h-16 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/60" />
          <div className="h-28 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/50" />
          <div className="h-36 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/50" />
        </div>
      ) : !session ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center">
          <div className="max-w-sm space-y-2">
            <p className="text-sm font-semibold text-zinc-200">{m.transcript.selectPromptTitle}</p>
            <p className="text-xs leading-relaxed text-zinc-400">{m.transcript.selectPromptDesc}</p>
          </div>
        </div>
      ) : (
        <>
          <div className="space-y-2.5 border-b border-zinc-800/80 bg-zinc-900/55 px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <EngineBadge engine={session.engine} />
                {session.gitBranch && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-zinc-800 bg-zinc-950 px-2.5 py-0.5 font-mono text-[11px] text-zinc-300">
                    <GitBranch size={12} className="text-emerald-400" />
                    <span>{session.gitBranch}</span>
                  </span>
                )}
                {session.model && (
                  <span className="hidden rounded-full border border-zinc-800 bg-zinc-950 px-2.5 py-0.5 font-mono text-[11px] text-zinc-400 sm:inline-block">
                    {session.model}
                  </span>
                )}
              </div>
              <span className="font-mono text-[11px] text-zinc-400">
                {m.transcript.turnsIndexed(session.messages.length)}
              </span>
            </div>

            <h1 className="text-sm font-semibold tracking-tight text-zinc-100 sm:text-base">
              {session.title}
            </h1>

            <div className="flex items-center gap-1.5 rounded-lg border border-zinc-800/90 bg-zinc-950/90 px-2.5 py-1.5 font-mono text-[11px] text-zinc-400">
              <FileCode size={14} className="shrink-0 text-emerald-400" />
              <span className="truncate" title={session.sourcePath}>
                {session.sourcePath}
              </span>
            </div>

            {isCherryPick && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/35 px-3 py-2">
                <div className="text-xs text-emerald-200">
                  <span className="font-semibold">{m.transcript.cherryPickActive}</span>{" "}
                  <span>
                    {m.transcript.cherryPickSummary(selectedMessageIds.length, selectableCount)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onSelectAllMessages}
                    className="rounded-lg border border-emerald-500/40 bg-emerald-950/80 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-900/80 whitespace-nowrap"
                  >
                    {m.transcript.selectAll}
                  </button>
                  <button
                    type="button"
                    onClick={onClearSelectedMessages}
                    className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap"
                  >
                    {m.common.clear}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {session.messages.map((msg, idx) => {
              const selectable = isCherryPick && (msg.role === "user" || msg.role === "assistant");
              const isChecked = selectedMessageIds.includes(msg.id);
              const isAssistant = msg.role === "assistant";

              return (
                <article
                  key={msg.id}
                  className={`rounded-xl border p-3.5 transition-colors ${
                    selectable && isChecked
                      ? "border-emerald-500/60 bg-emerald-950/20"
                      : isAssistant
                        ? "border-zinc-800/80 bg-zinc-900/65"
                        : "border-zinc-800/60 bg-zinc-950/90"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {selectable && (
                      <button
                        type="button"
                        onClick={() => onToggleMessage(msg.id)}
                        aria-label={m.transcript.includeMsgAria(idx + 1)}
                        aria-pressed={isChecked}
                        className="mt-0.5 shrink-0 rounded text-zinc-400 transition-colors hover:text-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
                      >
                        {isChecked ? (
                          <CheckSquare size={18} weight="fill" className="text-emerald-400" />
                        ) : (
                          <Square size={18} />
                        )}
                      </button>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap ${
                              isAssistant
                                ? "border-emerald-500/35 bg-emerald-950/50 text-emerald-300"
                                : "border-zinc-700 bg-zinc-900 text-zinc-200"
                            }`}
                          >
                            {isAssistant ? <Cpu size={11} /> : <UserCircle size={11} />}
                            <span>
                              {msg.role === "user"
                                ? m.transcript.roleHost
                                : msg.role === "assistant"
                                  ? m.transcript.roleAgent
                                  : m.transcript.roleSystem}
                            </span>
                          </span>
                          <span className="font-mono text-[10px] text-zinc-500">#{idx + 1}</span>
                          {selectable && isChecked && (
                            <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                              {m.transcript.sharedToGuest}
                            </span>
                          )}
                        </div>
                        <time className="font-mono text-[11px] text-zinc-400">
                          {formatClockTime(msg.timestamp)}
                        </time>
                      </div>

                      <div className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-200 sm:text-[13px]">
                        {msg.content}
                      </div>

                      <MessageTraceDrawer message={msg} />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
