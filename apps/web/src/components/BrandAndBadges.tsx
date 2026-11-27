import { useState } from "react";
import type { AgentEngineId } from "@cyfsh/protocol";
import {
  ChatCircleDots,
  Check,
  Code,
  Copy,
  Cpu,
  Database,
  Moon,
  Sun,
  TerminalWindow,
  Waveform,
} from "@phosphor-icons/react";
import { ENGINE_VISUAL_META } from "../lib/format";
import { useI18n } from "../lib/i18n";

export function CyfBrandMark({ compact = false }: { compact?: boolean }) {
  const { m } = useI18n();
  return (
    <div
      title="Chat Yourself: stop playing human middleman with your AI"
      className="flex items-center gap-2 select-none whitespace-nowrap"
    >
      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-xs">
        <ChatCircleDots size={16} weight="fill" />
      </div>
      <div className="flex items-baseline gap-1.5">
        <span className="text-[15px] font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
          CYF
        </span>
        {!compact && (
          <span className="hidden text-xs font-normal text-slate-400 sm:inline dark:text-zinc-400">
            {m.common.brandSubtitle}
          </span>
        )}
      </div>
    </div>
  );
}

export function ThemeSwitchButton() {
  const { theme, toggleTheme, m } = useI18n();
  const isDark = theme === "dark";

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={m.common.switchThemeAria}
      title={m.common.switchThemeAria}
      className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 active:scale-[0.97] dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
    >
      {isDark ? <Sun size={16} weight="duotone" /> : <Moon size={16} weight="duotone" />}
    </button>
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
      className="inline-flex h-8 items-center justify-center rounded-full px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 whitespace-nowrap active:scale-[0.97] dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
    >
      <span>{isZh ? "EN" : "中文"}</span>
    </button>
  );
}

export function EngineIcon({
  engine,
  size = 13,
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
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${meta.badgeClass}`}
    >
      <span>{meta.shortName}</span>
    </span>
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
      ? "bg-blue-600 text-white hover:bg-blue-700 font-medium shadow-xs"
      : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700";

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs transition-all whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 ${baseClass}`}
    >
      {copied ? <Check size={14} weight="bold" /> : <Copy size={14} />}
      <span>{copied ? resolvedCopiedLabel : resolvedLabel}</span>
    </button>
  );
}

export function FormattedMessageText({ content }: { content: string }) {
  const tokens = content.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  return (
    <>
      {tokens.map((part, idx) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <strong key={idx} className="font-semibold text-slate-900 dark:text-zinc-100">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return (
            <code
              key={idx}
              className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[12.5px] text-slate-800 dark:bg-zinc-800 dark:text-zinc-200"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </>
  );
}
