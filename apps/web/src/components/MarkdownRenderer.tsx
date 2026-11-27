import { memo, useState, type ReactNode } from "react";
import { Check, Copy } from "@phosphor-icons/react";
import { useI18n } from "../lib/i18n";

function CodeBlockCard({ language, code }: { language: string; code: string }) {
  const { m } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div className="my-3 w-full max-w-full overflow-hidden rounded-xl border border-slate-200/85 bg-[#f8fafc] dark:border-zinc-800 dark:bg-zinc-900/95">
      <div className="flex items-center justify-between border-b border-slate-200/75 bg-[#f1f4f9] px-3.5 py-1.5 text-[11px] text-slate-500 dark:border-zinc-800 dark:bg-zinc-800/80 dark:text-zinc-400">
        <span className="font-mono font-medium lowercase">{language || "code"}</span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleCopy();
          }}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-white/80 hover:text-slate-800 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
        >
          {copied ? <Check size={12} weight="bold" /> : <Copy size={12} />}
          <span>{copied ? m.common.copied : m.common.copy}</span>
        </button>
      </div>
      <pre className="max-w-full overflow-x-auto p-3.5 font-mono text-[12.5px] leading-[1.62] text-slate-800 dark:text-zinc-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const INLINE_TOKEN_REGEX =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]]+\]\([^)\s]+\)|https?:\/\/[^\s<>()]+)/g;

export function renderInlineMarkdown(text: string, keyPrefix = "in"): ReactNode[] {
  const parts = text.split(INLINE_TOKEN_REGEX);
  const nodes: ReactNode[] = [];

  for (let i = 0; i < parts.length; i += 1) {
    const token = parts[i];
    if (!token) continue;

    if (token.startsWith("`") && token.endsWith("`") && token.length >= 2) {
      nodes.push(
        <code
          key={`${keyPrefix}_${i}`}
          className="rounded-md bg-slate-200/65 px-1.5 py-0.5 font-mono text-[12.5px] text-slate-800 [overflow-wrap:anywhere] dark:bg-zinc-800 dark:text-zinc-200"
        >
          {token.slice(1, -1)}
        </code>,
      );
      continue;
    }

    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      nodes.push(
        <strong
          key={`${keyPrefix}_${i}`}
          className="font-semibold text-slate-900 dark:text-zinc-100"
        >
          {token.slice(2, -2)}
        </strong>,
      );
      continue;
    }

    const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
    if (linkMatch && linkMatch[1] && linkMatch[2]) {
      const label = linkMatch[1].trim();
      const href = linkMatch[2].trim();
      if (/^https?:\/\//i.test(href)) {
        nodes.push(
          <a
            key={`${keyPrefix}_${i}`}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            onClick={(e) => e.stopPropagation()}
            className="font-medium text-blue-600 underline decoration-blue-300 underline-offset-2 hover:text-blue-700 [overflow-wrap:anywhere] dark:text-blue-400 dark:decoration-blue-500/50"
          >
            {label}
          </a>,
        );
      } else {
        // Local file reference (e.g. `[docs/adr.md](C:/Codes/...)`) -> crisp file chip
        nodes.push(
          <code
            key={`${keyPrefix}_${i}`}
            title={href}
            className="rounded-md border border-slate-200/85 bg-slate-50 px-1.5 py-0.5 font-mono text-[12px] text-slate-700 [overflow-wrap:anywhere] dark:border-zinc-700 dark:bg-zinc-800/90 dark:text-zinc-200"
          >
            {label}
          </code>,
        );
      }
      continue;
    }

    if (/^https?:\/\//i.test(token)) {
      nodes.push(
        <a
          key={`${keyPrefix}_${i}`}
          href={token}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(e) => e.stopPropagation()}
          className="text-blue-600 underline decoration-blue-300 underline-offset-2 hover:text-blue-700 [overflow-wrap:anywhere] dark:text-blue-400"
        >
          {token}
        </a>,
      );
      continue;
    }

    nodes.push(<span key={`${keyPrefix}_${i}`}>{token}</span>);
  }

  return nodes;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
  return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function renderMarkdownProseChunk(chunk: string, chunkKey: string): ReactNode[] {
  const lines = chunk.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      blocks.push(
        <hr
          key={`${chunkKey}_hr_${i}`}
          className="my-3.5 border-slate-200/80 dark:border-zinc-800"
        />,
      );
      i += 1;
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const titleText = headingMatch[2].trim();
      const sizeClass =
        level === 1
          ? "mt-4 mb-2 text-[16.5px] font-semibold tracking-tight text-slate-900 dark:text-zinc-100"
          : level === 2
            ? "mt-4 mb-1.5 text-[15px] font-semibold tracking-tight text-slate-900 dark:text-zinc-100"
            : "mt-3 mb-1 text-[14px] font-semibold text-slate-900 dark:text-zinc-100";
      blocks.push(
        <div key={`${chunkKey}_h_${i}`} className={`${sizeClass} [overflow-wrap:anywhere]`}>
          {renderInlineMarkdown(titleText, `${chunkKey}_hi_${i}`)}
        </div>,
      );
      i += 1;
      continue;
    }

    // GFM Table
    const nextLine = lines[i + 1];
    if (trimmed.includes("|") && nextLine !== undefined && isTableSeparatorLine(nextLine)) {
      const headerCells = splitTableRow(rawLine);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        bodyRows.push(splitTableRow(rowLine));
        i += 1;
      }
      blocks.push(
        <div
          key={`${chunkKey}_tbl_${i}`}
          className="my-3 max-w-full overflow-x-auto rounded-xl border border-slate-200/85 dark:border-zinc-800"
        >
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-slate-50 text-slate-700 dark:bg-zinc-900 dark:text-zinc-300">
              <tr>
                {headerCells.map((cell, cIdx) => (
                  <th
                    key={cIdx}
                    className="border-b border-slate-200/80 px-3 py-2 font-semibold dark:border-zinc-800"
                  >
                    {renderInlineMarkdown(cell, `${chunkKey}_th_${i}_${cIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60 dark:divide-zinc-800/80">
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx} className="bg-white dark:bg-zinc-950/50">
                  {headerCells.map((_, cIdx) => (
                    <td
                      key={cIdx}
                      className="px-3 py-2 text-slate-700 [overflow-wrap:anywhere] dark:text-zinc-300"
                    >
                      {renderInlineMarkdown(row[cIdx] ?? "", `${chunkKey}_td_${i}_${rIdx}_${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`${chunkKey}_q_${i}`}
          className="my-2.5 rounded-r-xl border-l-3 border-blue-500/60 bg-slate-50/80 py-1.5 pr-3 pl-3.5 text-[13.5px] leading-relaxed text-slate-600 [overflow-wrap:anywhere] dark:bg-zinc-900/70 dark:text-zinc-300"
        >
          {quoteLines.map((ql, qIdx) => (
            <p key={qIdx}>{renderInlineMarkdown(ql, `${chunkKey}_ql_${i}_${qIdx}`)}</p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list (- / * / •)
    if (/^(?:[-*•])\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^(?:[-*•])\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^(?:[-*•])\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul
          key={`${chunkKey}_ul_${i}`}
          className="my-2 list-disc space-y-1.5 pl-5 [overflow-wrap:anywhere] marker:text-slate-400 dark:marker:text-zinc-500"
        >
          {items.map((item, idx) => (
            <li key={idx} className="leading-[1.68]">
              {renderInlineMarkdown(item, `${chunkKey}_uli_${i}_${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list (1. / 2.)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol
          key={`${chunkKey}_ol_${i}`}
          className="my-2 list-decimal space-y-1.5 pl-5 [overflow-wrap:anywhere] marker:font-medium marker:text-slate-500 dark:marker:text-zinc-400"
        >
          {items.map((item, idx) => (
            <li key={idx} className="leading-[1.68]">
              {renderInlineMarkdown(item, `${chunkKey}_oli_${i}_${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Standard paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^(#{1,4})\s+/.test(curTrim) ||
        /^(?:[-*•])\s+/.test(curTrim) ||
        /^\d+\.\s+/.test(curTrim) ||
        curTrim.startsWith(">") ||
        /^(?:---|\*\*\*|___)\s*$/.test(curTrim) ||
        (curTrim.includes("|") && lines[i + 1] !== undefined && isTableSeparatorLine(lines[i + 1]!))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }

    blocks.push(
      <p
        key={`${chunkKey}_p_${i}`}
        className="my-2 first:mt-0 last:mb-0 leading-[1.7] whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
        {paraLines.map((pl, pIdx) => (
          <span key={pIdx}>
            {pIdx > 0 && "\n"}
            {renderInlineMarkdown(pl, `${chunkKey}_pl_${i}_${pIdx}`)}
          </span>
        ))}
      </p>,
    );
  }

  return blocks;
}

/**
 * Protocol-standard GFM Markdown renderer for CYF Canonical Turn blocks.
 * Memoized so Watchtower SSE updates or message checkbox clicks never re-parse unchanged turns.
 */
export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  compact = false,
}: {
  content: string;
  compact?: boolean;
}) {
  if (!content || !content.trim()) {
    return null;
  }

  const normalized = content.replace(/\r\n/g, "\n");
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  const elements: ReactNode[] = [];

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let segIdx = 0;

  while ((match = fenceRegex.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      const prose = normalized.slice(lastIndex, match.index);
      elements.push(...renderMarkdownProseChunk(prose, `seg_${segIdx}`));
      segIdx += 1;
    }
    const lang = (match[1] ?? "").trim();
    const codeBody = (match[2] ?? "").replace(/\n$/, "");
    elements.push(
      <CodeBlockCard key={`code_${segIdx}`} language={lang} code={codeBody} />,
    );
    segIdx += 1;
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < normalized.length) {
    const trailing = normalized.slice(lastIndex);
    // Handle unclosed trailing code fence gracefully
    const unclosedIdx = trailing.indexOf("```");
    if (unclosedIdx >= 0) {
      const beforeFence = trailing.slice(0, unclosedIdx);
      if (beforeFence.trim()) {
        elements.push(...renderMarkdownProseChunk(beforeFence, `seg_${segIdx}`));
        segIdx += 1;
      }
      const afterMarker = trailing.slice(unclosedIdx + 3);
      const nlIdx = afterMarker.indexOf("\n");
      const lang = nlIdx >= 0 ? afterMarker.slice(0, nlIdx).trim() : "";
      const codeBody = nlIdx >= 0 ? afterMarker.slice(nlIdx + 1) : afterMarker;
      elements.push(
        <CodeBlockCard key={`code_unclosed_${segIdx}`} language={lang} code={codeBody} />,
      );
    } else {
      elements.push(...renderMarkdownProseChunk(trailing, `seg_${segIdx}`));
    }
  }

  return (
    <div
      className={`min-w-0 max-w-full overflow-hidden break-words [overflow-wrap:anywhere] ${
        compact ? "text-[13.5px]" : "text-[14px]"
      }`}
    >
      {elements}
    </div>
  );
});
