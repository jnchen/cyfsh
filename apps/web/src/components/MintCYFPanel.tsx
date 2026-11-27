import { useState } from "react";
import type {
  ContextMode,
  CreateShareRequest,
  DiscoveredSessionDetail,
  PermissionTier,
} from "@cyfsh/protocol";
import {
  ArrowsCounterClockwise,
  CheckCircle,
  LockKey,
  ShieldCheck,
  ShieldWarning,
  Sliders,
} from "@phosphor-icons/react";
import { getContextModeMeta, getPermissionTierMeta } from "../lib/format";
import { useI18n } from "../lib/i18n";

export interface MintCYFPanelProps {
  session: DiscoveredSessionDetail | null;
  contextMode: ContextMode;
  onContextModeChange: (mode: ContextMode) => void;
  selectedMessageIds: string[];
  approvedCapsule: string;
  onApprovedCapsuleChange: (val: string) => void;
  onResetCapsule: () => void;
  minting: boolean;
  mintError: string | null;
  onMintShare: (req: CreateShareRequest) => Promise<void>;
}

const ORDERED_MODES: readonly ContextMode[] = [
  "MODE_A_BLIND_CAPSULE",
  "MODE_B_CHERRY_PICK",
  "MODE_C_FULL_FORK",
  "MODE_D_CLEAN_INTERVIEW",
] as const;

const ORDERED_TIERS: readonly PermissionTier[] = [
  "TIER_1_DISCUSS_AND_DRAFT",
  "TIER_2_WORKTREE_SANDBOX",
] as const;

export function MintCYFPanel({
  session,
  contextMode,
  onContextModeChange,
  selectedMessageIds,
  approvedCapsule,
  onApprovedCapsuleChange,
  onResetCapsule,
  minting,
  mintError,
  onMintShare,
}: MintCYFPanelProps) {
  const { locale, m } = useI18n();

  const [topicOverride, setTopicOverride] = useState<string | null>(null);
  const [lastSessionId, setLastSessionId] = useState<string | null>(session?.id ?? null);
  const [hostDisplayName, setHostDisplayName] = useState("Alex Chen");
  const [permissionTier, setPermissionTier] = useState<PermissionTier>("TIER_1_DISCUSS_AND_DRAFT");
  const [ownerApprovalOnGreyZone, setOwnerApprovalOnGreyZone] = useState(true);
  const [hideToolPayloads, setHideToolPayloads] = useState(true);
  const [maxTurns, setMaxTurns] = useState(20);
  const [ttlMinutes, setTtlMinutes] = useState(120);
  const [passcode, setPasscode] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  if (session && session.id !== lastSessionId) {
    setLastSessionId(session.id);
    setTopicOverride(null);
  }

  const effectiveTopic = topicOverride !== null ? topicOverride : (session?.title ?? "");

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
    const cleanHost = hostDisplayName.trim();
    if (cleanHost.length < 1) {
      setValidationError(m.mint.errHostRequired);
      return;
    }
    if (contextMode === "MODE_B_CHERRY_PICK" && selectedMessageIds.length === 0) {
      setValidationError(m.mint.errPickMessage);
      return;
    }

    const req: CreateShareRequest = {
      discoveredSessionId: session.id,
      topic: cleanTopic.slice(0, 160),
      hostDisplayName: cleanHost.slice(0, 64),
      contextMode,
      selectedMessageIds: contextMode === "MODE_B_CHERRY_PICK" ? selectedMessageIds : [],
      approvedCapsule:
        contextMode === "MODE_A_BLIND_CAPSULE" || contextMode === "MODE_B_CHERRY_PICK"
          ? approvedCapsule.slice(0, 12000)
          : "",
      hideToolPayloads,
      permissionTier,
      passcode: passcode.trim().length > 0 ? passcode.trim().slice(0, 32) : undefined,
      maxTurns: Math.min(100, Math.max(1, Number(maxTurns) || 20)),
      ttlMinutes: Math.min(1440, Math.max(5, Number(ttlMinutes) || 120)),
      ownerApprovalOnGreyZone,
    };

    await onMintShare(req);
  };

  const showCapsuleEditor =
    contextMode === "MODE_A_BLIND_CAPSULE" || contextMode === "MODE_B_CHERRY_PICK";

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <label htmlFor="mint-topic" className="text-xs font-medium text-zinc-200">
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
            className="h-9 rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
          />
        </div>

        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <label htmlFor="mint-host" className="text-xs font-medium text-zinc-200">
            {m.mint.hostLabel}
          </label>
          <input
            id="mint-host"
            type="text"
            required
            maxLength={64}
            value={hostDisplayName}
            onChange={(e) => setHostDisplayName(e.target.value)}
            placeholder={m.mint.hostPlaceholder}
            className="h-9 rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
          />
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-zinc-200">{m.mint.slicingHeading}</span>
          <span className="font-mono text-[10px] text-zinc-400">H_view / C_runtime</span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {ORDERED_MODES.map((modeKey) => {
            const meta = getContextModeMeta(modeKey, locale);
            const active = contextMode === modeKey;
            const isFullFork = modeKey === "MODE_C_FULL_FORK";

            return (
              <button
                key={modeKey}
                type="button"
                onClick={() => onContextModeChange(modeKey)}
                className={`flex flex-col justify-between rounded-xl border p-3 text-left transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                  active
                    ? isFullFork
                      ? "border-amber-500/60 bg-amber-950/25"
                      : "border-emerald-500/60 bg-emerald-950/25 shadow-[inset_0_1px_0_rgba(16,185,129,0.15)]"
                    : "border-zinc-800/80 bg-zinc-950/75 hover:border-zinc-700 hover:bg-zinc-900/70"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-mono text-[10px] font-semibold text-zinc-400">
                      {meta.code}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 font-mono text-[9px] font-semibold whitespace-nowrap ${
                        isFullFork
                          ? "border-amber-500/40 bg-amber-950/60 text-amber-300"
                          : active
                            ? "border-emerald-500/40 bg-emerald-950/70 text-emerald-300"
                            : "border-zinc-800 bg-zinc-900 text-zinc-300"
                      }`}
                    >
                      {modeKey === "MODE_B_CHERRY_PICK"
                        ? m.mint.pickedCount(selectedMessageIds.length)
                        : meta.badge}
                    </span>
                  </div>
                  <div className="mt-1 text-xs font-semibold text-zinc-100">{meta.title}</div>
                  <p className="mt-1 text-[11px] leading-snug text-zinc-400">
                    {meta.guestViewSummary}
                  </p>
                </div>

                <div className="mt-2 border-t border-zinc-800/70 pt-1.5 font-mono text-[10px] text-zinc-300">
                  {meta.runtimeContextSummary}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {contextMode === "MODE_C_FULL_FORK" && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/45 bg-amber-950/35 p-3 text-xs text-amber-200">
          <ShieldWarning size={16} weight="duotone" className="mt-0.5 shrink-0 text-amber-400" />
          <div className="leading-relaxed">
            <span className="font-semibold">{m.mint.trustedPeerTitle}</span>{" "}
            {m.mint.trustedPeerPrefix}{" "}
            <code className="rounded bg-amber-950/80 px-1 py-0.5 font-mono text-[11px]">
              --fork-session
            </code>{" "}
            {m.mint.trustedPeerMid}{" "}
            <code className="rounded bg-amber-950/80 px-1 py-0.5 font-mono text-[11px]">
              thread/fork
            </code>
            {m.mint.trustedPeerSuffix}
          </div>
        </div>
      )}

      {showCapsuleEditor && (
        <div className="space-y-1.5 rounded-xl border border-zinc-800/90 bg-zinc-950/75 p-3">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="mint-capsule" className="text-xs font-semibold text-zinc-200">
              {m.mint.capsuleLabel}
            </label>
            <button
              type="button"
              onClick={onResetCapsule}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 whitespace-nowrap"
            >
              <ArrowsCounterClockwise size={12} />
              <span>{m.mint.resetCapsule}</span>
            </button>
          </div>
          <p className="text-[11px] text-zinc-400">{m.mint.capsuleDesc}</p>
          <textarea
            id="mint-capsule"
            rows={5}
            maxLength={12000}
            value={approvedCapsule}
            onChange={(e) => onApprovedCapsuleChange(e.target.value)}
            placeholder={m.mint.capsulePlaceholder}
            className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
          />
          <div className="flex items-center justify-between font-mono text-[10px] text-zinc-400">
            <span>{m.mint.immunityActive}</span>
            <span>{m.mint.charsCount(approvedCapsule.length)}</span>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <span className="block text-xs font-semibold text-zinc-200">{m.mint.tierHeading}</span>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {ORDERED_TIERS.map((tierKey) => {
            const meta = getPermissionTierMeta(tierKey, locale);
            const active = permissionTier === tierKey;
            return (
              <button
                key={tierKey}
                type="button"
                onClick={() => setPermissionTier(tierKey)}
                className={`rounded-xl border p-3 text-left transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                  active
                    ? "border-emerald-500/60 bg-emerald-950/25"
                    : "border-zinc-800/80 bg-zinc-950/75 hover:border-zinc-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-semibold text-emerald-400">
                    {meta.code}
                  </span>
                  <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[9px] text-zinc-300 whitespace-nowrap">
                    {meta.guardTag}
                  </span>
                </div>
                <div className="mt-1 text-xs font-semibold text-zinc-100">{meta.title}</div>
                <p className="mt-1 text-[11px] leading-snug text-zinc-400">{meta.summary}</p>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2.5 rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
          <Sliders size={14} className="text-emerald-400" />
          <span>{m.mint.guardrailsHeading}</span>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-zinc-800/70 bg-zinc-900/50 px-3 py-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-zinc-200">{m.mint.greyZoneTitle}</div>
            <div className="text-[11px] text-zinc-400">{m.mint.greyZoneDesc}</div>
          </div>
          <input
            type="checkbox"
            checked={ownerApprovalOnGreyZone}
            onChange={(e) => setOwnerApprovalOnGreyZone(e.target.checked)}
            className="h-4 w-4 shrink-0 accent-emerald-500"
          />
        </label>

        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-zinc-800/70 bg-zinc-900/50 px-3 py-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-zinc-200">{m.mint.redactTitle}</div>
            <div className="text-[11px] text-zinc-400">{m.mint.redactDesc}</div>
          </div>
          <input
            type="checkbox"
            checked={hideToolPayloads}
            onChange={(e) => setHideToolPayloads(e.target.checked)}
            className="h-4 w-4 shrink-0 accent-emerald-500"
          />
        </label>

        <div className="grid grid-cols-3 gap-2 pt-1">
          <div className="flex flex-col gap-1">
            <label htmlFor="mint-max-turns" className="text-[11px] font-medium text-zinc-300">
              {m.mint.maxTurnsLabel}
            </label>
            <input
              id="mint-max-turns"
              type="number"
              min={1}
              max={100}
              value={maxTurns}
              onChange={(e) => setMaxTurns(Number(e.target.value))}
              className="h-8 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 font-mono text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="mint-ttl" className="text-[11px] font-medium text-zinc-300">
              {m.mint.ttlLabel}
            </label>
            <input
              id="mint-ttl"
              type="number"
              min={5}
              max={1440}
              value={ttlMinutes}
              onChange={(e) => setTtlMinutes(Number(e.target.value))}
              className="h-8 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 font-mono text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="mint-passcode"
              className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-300"
            >
              <LockKey size={11} className="text-zinc-400" />
              <span>{m.mint.passcodeLabel}</span>
            </label>
            <input
              id="mint-passcode"
              type="text"
              maxLength={32}
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder={m.mint.passcodePlaceholder}
              className="h-8 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {(validationError || mintError) && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/50 bg-rose-950/50 px-3 py-2 text-xs text-rose-200"
        >
          {validationError ?? mintError}
        </div>
      )}

      <button
        type="submit"
        disabled={minting || !session}
        className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-zinc-950 transition-all hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
      >
        {minting ? (
          <>
            <ShieldCheck size={17} weight="bold" className="animate-pulse" />
            <span>{m.mint.mintingBtn}</span>
          </>
        ) : (
          <>
            <CheckCircle size={17} weight="bold" />
            <span>{m.mint.mintBtn}</span>
          </>
        )}
      </button>
    </form>
  );
}
