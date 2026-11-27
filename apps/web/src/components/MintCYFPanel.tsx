import { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type {
  ContextMode,
  CreateShareRequest,
  DiscoveredSessionDetail,
  PermissionTier,
} from "@cyfsh/protocol";
import {
  ArrowsCounterClockwise,
  Broadcast,
  CaretDown,
  CaretUp,
  CheckCircle,
  Columns,
  ListChecks,
  ShareNetwork,
  X,
} from "@phosphor-icons/react";
import { getContextModeMeta, getPermissionTierMeta } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { CopyActionButton } from "./BrandAndBadges";

const HOST_NAME_STORAGE_KEY = "cyf:host-name";

const PRIMARY_MODES: readonly ContextMode[] = [
  "MODE_A_BLIND_CAPSULE",
  "MODE_B_CHERRY_PICK",
  "MODE_C_FULL_FORK",
] as const;

const ORDERED_TIERS: readonly PermissionTier[] = [
  "TIER_1_DISCUSS_AND_DRAFT",
  "TIER_2_WORKTREE_SANDBOX",
] as const;

export interface MintCYFPanelProps {
  open: boolean;
  onClose: () => void;
  session: DiscoveredSessionDetail | null;
  contextMode: ContextMode;
  onContextModeChange: (mode: ContextMode) => void;
  selectedMessageIds: string[];
  onStartPickingMessages: () => void;
  approvedCapsule: string;
  onApprovedCapsuleChange: (val: string) => void;
  onResetCapsule: () => void;
  minting: boolean;
  mintError: string | null;
  mintedUrl: string | null;
  onMintShare: (req: CreateShareRequest) => Promise<boolean>;
  onOpenAuditDrawer: () => void;
  onOpenSplitPreview: () => void;
}

export function MintCYFPanel({
  open,
  onClose,
  session,
  contextMode,
  onContextModeChange,
  selectedMessageIds,
  onStartPickingMessages,
  approvedCapsule,
  onApprovedCapsuleChange,
  onResetCapsule,
  minting,
  mintError,
  mintedUrl,
  onMintShare,
  onOpenAuditDrawer,
  onOpenSplitPreview,
}: MintCYFPanelProps) {
  const { locale, m } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const reduceMotion = Boolean(prefersReducedMotion);

  const [step, setStep] = useState<"form" | "ready">("form");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [topicOverride, setTopicOverride] = useState<string | null>(null);
  const [lastSessionId, setLastSessionId] = useState<string | null>(session?.id ?? null);
  const [hostDisplayName, setHostDisplayName] = useState<string>(() => {
    try {
      const saved = window.localStorage.getItem(HOST_NAME_STORAGE_KEY);
      if (saved && saved.trim().length > 0) return saved;
    } catch {
      // Ignore
    }
    return locale === "zh-CN" ? "陈工" : "Alex";
  });
  const [permissionTier, setPermissionTier] = useState<PermissionTier>("TIER_1_DISCUSS_AND_DRAFT");
  const [maxTurns, setMaxTurns] = useState(20);
  const [ttlMinutes, setTtlMinutes] = useState(120);
  const [passcode, setPasscode] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setStep("form");
      setValidationError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (session && session.id !== lastSessionId) {
    setLastSessionId(session.id);
    setTopicOverride(null);
  }

  const effectiveTopic = topicOverride !== null ? topicOverride : (session?.title ?? "");
  const normalizedMode: ContextMode =
    contextMode === "MODE_D_CLEAN_INTERVIEW" ? "MODE_A_BLIND_CAPSULE" : contextMode;

  const handleHostNameChange = (val: string) => {
    setHostDisplayName(val);
    try {
      if (val.trim().length > 0) {
        window.localStorage.setItem(HOST_NAME_STORAGE_KEY, val.trim());
      }
    } catch {
      // Ignore
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (!session) {
      setValidationError(m.mint.errSelectSession);
      return;
    }
    const cleanTopic = effectiveTopic.trim();
    if (cleanTopic.length < 2) {
      setValidationError(m.mint.errTopicShort);
      return;
    }
    const cleanHost = hostDisplayName.trim() || (locale === "zh-CN" ? "发起人" : "Host");
    if (normalizedMode === "MODE_B_CHERRY_PICK" && selectedMessageIds.length === 0) {
      setValidationError(m.mint.errPickMessage);
      return;
    }

    const req: CreateShareRequest = {
      discoveredSessionId: session.id,
      topic: cleanTopic.slice(0, 160),
      hostDisplayName: cleanHost.slice(0, 64),
      contextMode: normalizedMode,
      selectedMessageIds: normalizedMode === "MODE_B_CHERRY_PICK" ? selectedMessageIds : [],
      approvedCapsule:
        normalizedMode === "MODE_A_BLIND_CAPSULE" || normalizedMode === "MODE_B_CHERRY_PICK"
          ? approvedCapsule.slice(0, 12000)
          : "",
      hideToolPayloads: true,
      permissionTier,
      passcode: passcode.trim().length > 0 ? passcode.trim().slice(0, 32) : undefined,
      maxTurns: Math.min(100, Math.max(1, Number(maxTurns) || 20)),
      ttlMinutes: Math.min(1440, Math.max(5, Number(ttlMinutes) || 120)),
      ownerApprovalOnGreyZone: true,
    };

    const ok = await onMintShare(req);
    if (ok) {
      setStep("ready");
    }
  };

  const showCapsuleEditor =
    normalizedMode === "MODE_A_BLIND_CAPSULE" || normalizedMode === "MODE_B_CHERRY_PICK";

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
          <motion.div
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={reduceMotion ? undefined : { opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-900/35 backdrop-blur-[2px] dark:bg-black/60"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={step === "ready" ? m.mint.readyTitle : m.mint.modalTitle}
            initial={reduceMotion ? false : { opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduceMotion ? undefined : { opacity: 0, scale: 0.97, y: 8 }}
            transition={{ type: "spring", stiffness: 380, damping: 30 }}
            className="relative z-10 flex max-h-[88dvh] w-full max-w-[480px] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-200/90 dark:bg-zinc-900 dark:ring-zinc-800"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-6 pt-5 pb-4 dark:border-zinc-800/80">
              <div className="min-w-0">
                <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
                  {step === "ready" ? m.mint.readyTitle : m.mint.modalTitle}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                  {step === "ready" ? m.mint.readySubtitle : m.mint.modalSubtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={m.common.close}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <X size={16} />
              </button>
            </div>

            {step === "ready" && mintedUrl ? (
              <div className="space-y-5 p-6">
                <div className="rounded-2xl border border-blue-100 bg-blue-50/60 p-4 dark:border-blue-500/30 dark:bg-blue-950/30">
                  <div className="break-all rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 font-mono text-xs text-slate-700 select-all dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
                    {mintedUrl}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <CopyActionButton
                      value={mintedUrl}
                      label={m.watchtower.copySecretLink}
                      copiedLabel={m.watchtower.linkCopied}
                      variant="primary"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onOpenSplitPreview();
                        onClose();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                    >
                      <Columns size={14} />
                      <span>{m.mint.previewColleagueBtn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenAuditDrawer();
                        onClose();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                    >
                      <Broadcast size={14} />
                      <span>{m.mint.openAuditBtn}</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <form
                onSubmit={(e) => void handleSubmit(e)}
                className="flex min-h-0 flex-1 flex-col"
              >
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="mint-topic"
                      className="block text-xs font-medium text-slate-700 dark:text-zinc-300"
                    >
                      {m.mint.topicLabel}
                    </label>
                    <input
                      id="mint-topic"
                      type="text"
                      required
                      maxLength={160}
                      value={effectiveTopic}
                      onChange={(e) => setTopicOverride(e.target.value)}
                      placeholder={m.mint.topicPlaceholder}
                      className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                    />
                  </div>

                  <div className="space-y-2">
                    <span className="block text-xs font-medium text-slate-700 dark:text-zinc-300">
                      {m.mint.modeHeading}
                    </span>

                    <div className="space-y-2">
                      {PRIMARY_MODES.map((modeKey) => {
                        const meta = getContextModeMeta(modeKey, locale);
                        const active = normalizedMode === modeKey;
                        const isCherry = modeKey === "MODE_B_CHERRY_PICK";

                        return (
                          <div
                            key={modeKey}
                            onClick={() => onContextModeChange(modeKey)}
                            role="radio"
                            aria-checked={active}
                            tabIndex={0}
                            onKeyDown={(ev) => {
                              if (ev.key === "Enter" || ev.key === " ") {
                                ev.preventDefault();
                                onContextModeChange(modeKey);
                              }
                            }}
                            className={`cursor-pointer rounded-xl border p-3.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 ${
                              active
                                ? "border-blue-500 bg-blue-50/50 dark:border-blue-500/70 dark:bg-blue-950/30"
                                : "border-slate-200/90 bg-white hover:border-slate-300 hover:bg-slate-50/60 dark:border-zinc-800 dark:bg-zinc-950/60 dark:hover:border-zinc-700"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                    active
                                      ? "border-blue-600 bg-blue-600 text-white"
                                      : "border-slate-300 dark:border-zinc-600"
                                  }`}
                                >
                                  {active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                                </span>
                                <span className="text-[13px] font-semibold text-slate-900 dark:text-zinc-100">
                                  {meta.title}
                                </span>
                              </div>

                              <span
                                className={`rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                                  active
                                    ? "bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-300"
                                    : "bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400"
                                }`}
                              >
                                {isCherry
                                  ? m.mint.pickedCount(selectedMessageIds.length)
                                  : meta.badge}
                              </span>
                            </div>

                            <p className="mt-1 pl-6 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                              {meta.guestViewSummary}
                            </p>

                            {isCherry && active && (
                              <div className="mt-2.5 pl-6">
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    onStartPickingMessages();
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-medium text-blue-600 shadow-2xs transition-colors hover:bg-blue-50 dark:border-blue-500/40 dark:bg-zinc-900 dark:text-blue-300 dark:hover:bg-zinc-800"
                                >
                                  <ListChecks size={14} weight="bold" />
                                  <span>{m.mint.pickMessagesAction}</span>
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => setShowAdvanced((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 transition-colors hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                    >
                      <span>{showAdvanced ? m.mint.hideSettings : m.mint.moreSettings}</span>
                      {showAdvanced ? <CaretUp size={13} /> : <CaretDown size={13} />}
                    </button>

                    {showAdvanced && (
                      <div className="mt-3 space-y-3.5 rounded-2xl border border-slate-200/80 bg-[#f7f8fa] p-4 dark:border-zinc-800 dark:bg-zinc-950/70">
                        <div className="space-y-1">
                          <label
                            htmlFor="mint-host"
                            className="block text-xs font-medium text-slate-700 dark:text-zinc-300"
                          >
                            {m.mint.hostLabel}
                          </label>
                          <input
                            id="mint-host"
                            type="text"
                            maxLength={64}
                            value={hostDisplayName}
                            onChange={(e) => handleHostNameChange(e.target.value)}
                            placeholder={m.mint.hostPlaceholder}
                            className="h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <span className="block text-xs font-medium text-slate-700 dark:text-zinc-300">
                            {m.mint.tierHeading}
                          </span>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {ORDERED_TIERS.map((tierKey) => {
                              const meta = getPermissionTierMeta(tierKey, locale);
                              const active = permissionTier === tierKey;
                              return (
                                <button
                                  key={tierKey}
                                  type="button"
                                  onClick={() => setPermissionTier(tierKey)}
                                  className={`rounded-xl border p-2.5 text-left transition-colors ${
                                    active
                                      ? "border-blue-500 bg-white text-slate-900 shadow-2xs dark:bg-zinc-900 dark:text-zinc-100"
                                      : "border-slate-200 bg-white/60 text-slate-600 hover:bg-white dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400"
                                  }`}
                                >
                                  <div className="text-xs font-medium">{meta.title}</div>
                                  <p className="mt-0.5 text-[11px] leading-snug text-slate-400 dark:text-zinc-500">
                                    {meta.summary}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <div className="space-y-1">
                            <label
                              htmlFor="mint-max-turns"
                              className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400"
                            >
                              {m.mint.maxTurnsLabel}
                            </label>
                            <input
                              id="mint-max-turns"
                              type="number"
                              min={1}
                              max={100}
                              value={maxTurns}
                              onChange={(e) => setMaxTurns(Number(e.target.value))}
                              className="h-8.5 w-full rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                            />
                          </div>

                          <div className="space-y-1">
                            <label
                              htmlFor="mint-ttl"
                              className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400"
                            >
                              {m.mint.ttlLabel}
                            </label>
                            <input
                              id="mint-ttl"
                              type="number"
                              min={5}
                              max={1440}
                              value={ttlMinutes}
                              onChange={(e) => setTtlMinutes(Number(e.target.value))}
                              className="h-8.5 w-full rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                            />
                          </div>

                          <div className="space-y-1">
                            <label
                              htmlFor="mint-passcode"
                              className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400"
                            >
                              {m.mint.passcodeLabel}
                            </label>
                            <input
                              id="mint-passcode"
                              type="text"
                              maxLength={32}
                              value={passcode}
                              onChange={(e) => setPasscode(e.target.value)}
                              placeholder={m.mint.passcodePlaceholder}
                              className="h-8.5 w-full rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                            />
                          </div>
                        </div>

                        {showCapsuleEditor && (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <label
                                htmlFor="mint-capsule"
                                className="text-[11px] font-medium text-slate-600 dark:text-zinc-400"
                              >
                                {m.mint.capsuleLabel}
                              </label>
                              <button
                                type="button"
                                onClick={onResetCapsule}
                                className="inline-flex items-center gap-1 text-[11px] text-blue-600 hover:underline dark:text-blue-400"
                              >
                                <ArrowsCounterClockwise size={11} />
                                <span>{m.mint.resetCapsule}</span>
                              </button>
                            </div>
                            <textarea
                              id="mint-capsule"
                              rows={3}
                              maxLength={12000}
                              value={approvedCapsule}
                              onChange={(e) => onApprovedCapsuleChange(e.target.value)}
                              placeholder={m.mint.capsulePlaceholder}
                              className="w-full rounded-xl border border-slate-200 bg-white p-2.5 text-xs leading-relaxed text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {(validationError || mintError) && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
                    >
                      {validationError ?? mintError}
                    </div>
                  )}
                </div>

                <div className="border-t border-slate-100 bg-white px-6 py-4 dark:border-zinc-800/80 dark:bg-zinc-900">
                  <button
                    type="submit"
                    disabled={minting || !session}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-medium text-white shadow-xs transition-all hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 active:scale-[0.99]"
                  >
                    {minting ? (
                      <>
                        <CheckCircle size={17} weight="bold" className="animate-pulse" />
                        <span>{m.mint.mintingBtn}</span>
                      </>
                    ) : (
                      <>
                        <ShareNetwork size={17} weight="bold" />
                        <span>{m.mint.mintBtn}</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
