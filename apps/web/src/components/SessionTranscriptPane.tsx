import { memo, useEffect, useMemo, useState } from "react";
import type {
  DiscoveredMessage,
  DiscoveredSessionDetail,
} from "@cyfsh/protocol";
import {
  CaretDown,
  CaretRight,
  ChatCircleDots,
  CheckCircle,
  Circle,
  ShieldWarning,
  Sparkle,
  TerminalWindow,
} from "@phosphor-icons/react";
import { formatClockTime } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { MarkdownRenderer } from "./MarkdownRenderer";

export interface SessionTranscriptPaneProps {
  session: DiscoveredSessionDetail | null;
  loading: boolean;
  pickingMode: boolean;
  selectedMessageIds: string[];
  onToggleMessage: (messageId: string) => void;
  onSelectAllMessages: () => void;
  onClearSelectedMessages: () => void;
  onFinishPicking: () => void;
  onCancelPicking: () => void;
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
    <div className={message.content.trim().length > 0 ? "mb-2.5 max-w-full" : "max-w-full"}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-200"
      >
        <span>{m.transcript.thoughtToggle(hasThinking, toolCount)}</span>
        {open ? <CaretDown size={12} /> : <CaretRight size={12} />}
      </button>

      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-2 max-w-full space-y-2 overflow-hidden rounded-xl border-l-2 border-slate-200 pl-3.5 text-xs text-slate-500 dark:border-zinc-700 dark:text-zinc-400"
        >
          {hasThinking && (
            <p className="leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
              {message.thinkingSummary}
            </p>
          )}

          {message.toolCalls && message.toolCalls.length > 0 && (
            <div className="max-h-60 space-y-1 overflow-y-auto pr-1">
              {message.toolCalls.map((tc, index) => (
                <div
                  key={`${message.id}_tc_${index}`}
                  className="flex max-w-full items-center gap-2 overflow-hidden rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-600 dark:bg-zinc-900 dark:text-zinc-300"
                >
                  <TerminalWindow size={13} className="shrink-0 text-slate-400" />
                  <span className="shrink-0 font-medium">{tc.name}</span>
                  <span className="min-w-0 flex-1 truncate text-slate-400 dark:text-zinc-500">
                    {tc.summary}
                  </span>
                  {tc.isSensitive && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-600 dark:bg-rose-950/60 dark:text-rose-300">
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

const INITIAL_TRANSCRIPT_WINDOW = 80;
const TRANSCRIPT_WINDOW_STEP = 120;

export const SessionTranscriptPane = memo(function SessionTranscriptPane({
  session,
  loading,
  pickingMode,
  selectedMessageIds,
  onToggleMessage,
  onSelectAllMessages,
  onClearSelectedMessages,
  onFinishPicking,
  onCancelPicking,
}: SessionTranscriptPaneProps) {
  const { locale, m } = useI18n();
  const [renderedTailCount, setRenderedTailCount] = useState(INITIAL_TRANSCRIPT_WINDOW);

  useEffect(() => {
    setRenderedTailCount(INITIAL_TRANSCRIPT_WINDOW);
  }, [session?.id]);

  const totalMsgCount = session?.messages.length ?? 0;
  const hiddenEarlierCount = Math.max(0, totalMsgCount - renderedTailCount);

  const visibleMessages = useMemo(() => {
    if (!session) return [];
    if (hiddenEarlierCount === 0) return session.messages;
    return session.messages.slice(hiddenEarlierCount);
  }, [session, hiddenEarlierCount]);

  const selectedIdSet = useMemo(
    () => new Set(selectedMessageIds),
    [selectedMessageIds],
  );

  const selectableCount =
    session?.messages.filter((msg) => msg.role === "user" || msg.role === "assistant").length ?? 0;

  return (
    <section
      aria-label={m.transcript.ariaLabel}
      className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-zinc-950"
    >
      {loading ? (
        <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-6 lg:max-w-[min(92%,1280px)] 2xl:max-w-[min(88%,1480px)]">
          <div className="ml-auto h-14 w-2/3 animate-pulse rounded-2xl bg-slate-100 dark:bg-zinc-900" />
          <div className="h-28 w-5/6 animate-pulse rounded-2xl bg-slate-100/80 dark:bg-zinc-900/70" />
          <div className="ml-auto h-12 w-1/2 animate-pulse rounded-2xl bg-slate-100 dark:bg-zinc-900" />
        </div>
      ) : !session ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center">
          <div className="max-w-sm space-y-2.5">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-950/50 dark:text-blue-400">
              <ChatCircleDots size={24} weight="duotone" />
            </div>
            <p className="text-base font-semibold text-slate-900 dark:text-zinc-100">
              {m.transcript.selectPromptTitle}
            </p>
            <p className="text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
              {m.transcript.selectPromptDesc}
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-x-hidden overflow-y-auto">
            <div className="mx-auto w-full max-w-4xl space-y-6 px-4 pt-6 pb-28 sm:px-6 lg:max-w-[min(92%,1280px)] 2xl:max-w-[min(88%,1480px)]">
              {hiddenEarlierCount > 0 && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() =>
                      setRenderedTailCount((prev) => prev + TRANSCRIPT_WINDOW_STEP)
                    }
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/85 bg-slate-50 px-4 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <span>
                      {locale.startsWith("zh")
                        ? `加载更早的对话（还有 ${hiddenEarlierCount} 条）`
                        : `Load earlier messages (${hiddenEarlierCount} more)`}
                    </span>
                  </button>
                </div>
              )}

              {visibleMessages.map((msg, localIdx) => {
                const idx = hiddenEarlierCount + localIdx;
                const selectable =
                  pickingMode && (msg.role === "user" || msg.role === "assistant");
                const isChecked = selectedIdSet.has(msg.id);
                const isUser = msg.role === "user";
                const isAssistant = msg.role === "assistant";
                const hasContent = msg.content.trim().length > 0;

                return (
                  <article
                    key={msg.id}
                    onClick={selectable ? () => onToggleMessage(msg.id) : undefined}
                    className={`group relative min-w-0 max-w-full transition-all ${
                      selectable
                        ? `cursor-pointer rounded-2xl p-3 -mx-3 ${
                            isChecked
                              ? "bg-blue-50/70 ring-1 ring-blue-300 dark:bg-blue-950/25 dark:ring-blue-500/40"
                              : "hover:bg-slate-50 dark:hover:bg-zinc-900/60"
                          }`
                        : ""
                    }`}
                  >
                    <div className="flex min-w-0 max-w-full items-start gap-3">
                      {selectable && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleMessage(msg.id);
                          }}
                          aria-label={m.transcript.includeMsgAria(idx + 1)}
                          aria-pressed={isChecked}
                          className="mt-1 shrink-0 text-slate-300 transition-colors hover:text-blue-600 dark:text-zinc-600 dark:hover:text-blue-400"
                        >
                          {isChecked ? (
                            <CheckCircle
                              size={20}
                              weight="fill"
                              className="text-blue-600 dark:text-blue-400"
                            />
                          ) : (
                            <Circle size={20} />
                          )}
                        </button>
                      )}

                      {isUser ? (
                        <div className="ml-auto flex min-w-0 max-w-[85%] flex-col items-end sm:max-w-[78%]">
                          <div className="max-w-full min-w-0 overflow-hidden rounded-2xl rounded-tr-sm bg-[#f3f5f8] px-4 py-3 text-slate-800 dark:bg-zinc-800/90 dark:text-zinc-100">
                            <MarkdownRenderer content={msg.content} />
                          </div>
                          <div className="mt-1 flex items-center gap-2 px-1 text-[11px] text-slate-400 opacity-0 transition-opacity group-hover:opacity-100 dark:text-zinc-500">
                            {selectable && isChecked && (
                              <span className="font-medium text-blue-600 dark:text-blue-400">
                                {m.transcript.sharedToGuest}
                              </span>
                            )}
                            <time>{formatClockTime(msg.timestamp)}</time>
                          </div>
                        </div>
                      ) : (
                        <div className="flex min-w-0 max-w-full flex-1 items-start gap-3.5">
                          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-600 ring-1 ring-blue-100 dark:bg-blue-950/60 dark:text-blue-400 dark:ring-blue-900/50">
                            <Sparkle size={14} weight="fill" />
                          </div>

                          <div className="min-w-0 max-w-full flex-1 overflow-hidden">
                            {isAssistant && <MessageTraceDrawer message={msg} />}

                            {hasContent && (
                              <div className="min-w-0 max-w-full text-slate-800 dark:text-zinc-200">
                                <MarkdownRenderer content={msg.content} />
                              </div>
                            )}

                            <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-400 opacity-0 transition-opacity group-hover:opacity-100 dark:text-zinc-500">
                              <span>
                                {isAssistant ? m.transcript.roleAgent : m.transcript.roleSystem}
                              </span>
                              <span>·</span>
                              <time>{formatClockTime(msg.timestamp)}</time>
                              {selectable && isChecked && (
                                <>
                                  <span>·</span>
                                  <span className="font-medium text-blue-600 dark:text-blue-400">
                                    {m.transcript.sharedToGuest}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </div>

          {pickingMode && (
            <div className="pointer-events-none absolute right-0 bottom-5 left-0 z-20 flex justify-center px-4">
              <div className="pointer-events-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white/95 px-4 py-3 shadow-xl backdrop-blur-md lg:max-w-[min(90%,1080px)] dark:border-zinc-700 dark:bg-zinc-900/95">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700 dark:text-zinc-200">
                  <span className="font-medium">
                    {m.studio.pickingBanner(selectedMessageIds.length)}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={onSelectAllMessages}
                      disabled={selectedMessageIds.length >= selectableCount}
                      className="rounded-lg px-2 py-1 text-xs font-medium text-blue-600 hover:bg-blue-50 disabled:opacity-40 dark:text-blue-400 dark:hover:bg-blue-950/50"
                    >
                      {m.transcript.selectAll}
                    </button>
                    <button
                      type="button"
                      onClick={onClearSelectedMessages}
                      disabled={selectedMessageIds.length === 0}
                      className="rounded-lg px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800"
                    >
                      {m.common.clear}
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onCancelPicking}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                  >
                    {m.studio.cancelPickingBtn}
                  </button>
                  <button
                    type="button"
                    onClick={onFinishPicking}
                    disabled={selectedMessageIds.length === 0}
                    className="rounded-xl bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
                  >
                    {m.studio.finishPickingBtn}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
});
