import { useState } from "react";
import type { AgentEngineId, EngineHealthStatus } from "@cyfsh/protocol";
import {
  Check,
  Code,
  Copy,
  Cpu,
  Database,
  PlugsConnected,
  TerminalWindow,
  Translate,
  Waveform,
} from "@phosphor-icons/react";
import { ENGINE_VISUAL_META } from "../lib/format";
import { useI18n } from "../lib/i18n";

export function CyfBrandMark({ compact = false }: { compact?: boolean }) {
  const { m } = useI18n();
  return (
    <div
      title="Chat Yourself — stop playing human middleman with your AI"
      className="flex items-center gap-2.5 select-none whitespace-nowrap"
    >
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-950/60 text-emerald-400 shadow-[inset_0_1px_0_rgba(16,185,129,0.2)]">
        <PlugsConnected size={18} weight="duotone" />
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-sm font-semibold tracking-tight text-zinc-100">CYF</span>
        {!compact && (
          <span className="hidden font-mono text-[11px] font-medium text-zinc-400 xl:inline">
            {m.common.brandSubtitle}
          </span>
        )}
      </div>
    </div>
  );
}

export function LanguageSwitchButton() {
  const { locale, toggleLocale, m } = useI18n();
  const isZh = locale === "zh-CN";

  return (
    <button
      type="button"
      onClick={toggleLocale}
      aria-label={m.common.switchLanguageAria}
      title={m.common.switchLanguageAria}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-700/90 bg-zinc-900 px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:bg-zinc-800 whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
    >
      <Translate size={14} weight="duotone" className="text-emerald-400" />
      <span className="inline-flex items-center gap-1 font-mono text-[11px]">
        <span className={isZh ? "font-semibold text-emerald-300" : "text-zinc-400"}>中文</span>
        <span className="text-zinc-600">/</span>
        <span className={!isZh ? "font-semibold text-emerald-300" : "text-zinc-400"}>EN</span>
      </span>
    </button>
  );
}

export function EngineIcon({
  engine,
  size = 14,
  className = "",
}: {
  engine: AgentEngineId;
  size?: number;
  className?: string;
}) {
  switch (engine) {
    case "claude-code":
      return <TerminalWindow size={size} weight="duotone" className={className} />;
    case "codex":
      return <Cpu size={size} weight="duotone" className={className} />;
    case "opencode":
      return <Database size={size} weight="duotone" className={className} />;
    case "dsh":
      return <Waveform size={size} weight="duotone" className={className} />;
    case "codebuddy":
      return <Code size={size} weight="duotone" className={className} />;
  }
}

export function EngineBadge({ engine }: { engine: AgentEngineId }) {
  const meta = ENGINE_VISUAL_META[engine];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${meta.badgeClass}`}
    >
      <EngineIcon engine={engine} size={12} className="text-emerald-400" />
      <span>{meta.shortName}</span>
    </span>
  );
}

export function EngineHealthCapsule({
  status,
  activeFilter,
  onSelectEngine,
}: {
  status: EngineHealthStatus;
  activeFilter: boolean;
  onSelectEngine: (engine: AgentEngineId) => void;
}) {
  const meta = ENGINE_VISUAL_META[status.engine];
  const isOnline =
    status.binaryInstalled || status.storageDetected || status.discoveredSessionCount > 0;

  return (
    <button
      type="button"
      onClick={() => onSelectEngine(status.engine)}
      title={`${status.displayName} (${status.storageRoot})`}
      className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
        activeFilter
          ? "border-emerald-500/60 bg-emerald-950/60 text-emerald-200"
          : "border-zinc-800/90 bg-zinc-900/90 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${isOnline ? meta.dotOnlineClass : "bg-zinc-600"}`}
      />
      <span>{meta.shortName}</span>
      <span
        className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
          activeFilter
            ? "bg-emerald-500/20 text-emerald-200"
            : "bg-zinc-800/90 text-zinc-300"
        }`}
      >
        {status.discoveredSessionCount}
      </span>
    </button>
  );
}

export function CopyActionButton({
  value,
  label,
  copiedLabel,
  variant = "subtle",
}: {
  value: string;
  label?: string;
  copiedLabel?: string;
  variant?: "primary" | "subtle";
}) {
  const { m } = useI18n();
  const [copied, setCopied] = useState(false);

  const resolvedLabel = label ?? m.common.copy;
  const resolvedCopiedLabel = copiedLabel ?? m.common.copied;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = value;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const baseClass =
    variant === "primary"
      ? "bg-emerald-500 text-zinc-950 hover:bg-emerald-400 font-semibold border border-emerald-400/30"
      : "border border-zinc-700/90 bg-zinc-900 text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800 font-medium";

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-all whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${baseClass}`}
    >
      {copied ? <Check size={14} weight="bold" /> : <Copy size={14} />}
      <span>{copied ? resolvedCopiedLabel : resolvedLabel}</span>
    </button>
  );
}
