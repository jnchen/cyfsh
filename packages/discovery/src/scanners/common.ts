import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import type {
  AgentEngineId,
  CanonicalMessageBlock,
  DiscoveredMessage,
  DiscoveredSession,
  DiscoveredSessionDetail,
  DiscoveredToolCallSummary,
} from "@cyfsh/protocol";
import { buildSanitizedCapsule, redactSecrets } from "../sanitizer.js";

export type JsonRecord = Record<string, unknown>;

export interface EngineScanResult {
  engine: AgentEngineId;
  storageRoot: string;
  storageDetected: boolean;
  sessions: DiscoveredSessionDetail[];
}

export interface CachedFileSummaryEntry {
  mtimeMs: number;
  size: number;
  summary: DiscoveredSession | null;
}

export type FileSummaryCache = Map<string, CachedFileSummaryEntry>;

export interface EnginePreparedScan {
  engine: AgentEngineId;
  storageRoot: string;
  storageDetected: boolean;
  totalItems: number;
  runScan: (onItemDone: (addedSessions: number) => void) => Promise<{
    summaries: DiscoveredSession[];
    cacheHits: number;
  }>;
}

export function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

export function parseTimestampToIso(value: unknown, fallbackIso: string): string {
  if (typeof value === "string" && value.trim().length > 0) {
    const trimmed = value.trim();
    const numeric = Number(trimmed);
    if (!Number.isNaN(numeric) && /^\d+$/.test(trimmed)) {
      const ms = numeric < 10_000_000_000 ? numeric * 1000 : numeric;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) {
        return d.toISOString();
      }
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  } else if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 10_000_000_000 ? value * 1000 : value;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  } else if (typeof value === "bigint") {
    const num = Number(value);
    const ms = num < 10_000_000_000 ? num * 1000 : num;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  }
  return fallbackIso;
}

/**
 * Safely parses JSONL content line by line without allocating a giant `.split()` array.
 * When `skipHeavyToolOutputs` is enabled, multi-kilobyte `tool_result` / `function_call_output`
 * stdout dump lines are bypassed in O(1) before `JSON.parse()`.
 */
export function parseJsonlRecords(
  rawContent: string,
  skipHeavyToolOutputs = false,
): JsonRecord[] {
  const records: JsonRecord[] = [];
  const len = rawContent.length;
  let pos = 0;

  while (pos < len) {
    let nl = rawContent.indexOf("\n", pos);
    if (nl < 0) {
      nl = len;
    }
    let start = pos;
    let end = nl;
    pos = nl + 1;

    while (start < end && rawContent.charCodeAt(start) <= 32) {
      start += 1;
    }
    while (end > start && rawContent.charCodeAt(end - 1) <= 32) {
      end -= 1;
    }

    if (end <= start || rawContent.charCodeAt(start) !== 123 /* '{' */) {
      continue;
    }

    const lineLen = end - start;
    const line = rawContent.slice(start, end);

    if (
      skipHeavyToolOutputs &&
      lineLen > 2048 &&
      (line.includes('"tool_result"') ||
        line.includes('"function_call_output"') ||
        line.includes('"custom_tool_call_output"')) &&
      !line.includes('"tool_use"') &&
      !line.includes('"output_text"')
    ) {
      continue;
    }

    try {
      const parsed: unknown = JSON.parse(line);
      if (isJsonRecord(parsed)) {
        records.push(parsed);
      }
    } catch {
      // Gracefully skip truncated or malformed JSONL lines
    }
  }
  return records;
}

export interface JsonlSliceResult {
  isComplete: boolean;
  records: JsonRecord[];
  sampledBytes: number;
  size: number;
  mtimeMs: number;
  createdAt: string;
  updatedAt: string;
}

function statToIsoDates(stat: fs.Stats): { createdAt: string; updatedAt: string } {
  const createdAt =
    stat.birthtime && stat.birthtime.getTime() > 0
      ? stat.birthtime.toISOString()
      : stat.mtime.toISOString();
  const updatedAt = stat.mtime.toISOString();
  return { createdAt, updatedAt };
}

/**
 * Fast head+tail slice reader for JSONL session files.
 * Avoids reading multi-hundred-MB rollout files (which can even exceed V8's 512MB string limit)
 * when building the session explorer index.
 */
export async function readJsonlSummarySlice(
  filePath: string,
  headBytes = 32_768,
  tailBytes = 12_288,
): Promise<JsonlSliceResult | null> {
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(filePath, "r");
    const stat = await fh.stat();
    if (!stat.isFile() || stat.size === 0) {
      return null;
    }

    const { createdAt, updatedAt } = statToIsoDates(stat);
    const size = stat.size;

    if (size <= headBytes + tailBytes) {
      const buf = Buffer.allocUnsafe(size);
      const { bytesRead } = await fh.read(buf, 0, size, 0);
      const text = buf.subarray(0, bytesRead).toString("utf8");
      return {
        isComplete: true,
        records: parseJsonlRecords(text, true),
        sampledBytes: bytesRead,
        size,
        mtimeMs: stat.mtimeMs,
        createdAt,
        updatedAt,
      };
    }

    // Read compact 32KB head chunk (session_meta, workspace cwd, git branch, initial user prompt)
    const headBuf = Buffer.allocUnsafe(headBytes);
    const headRes = await fh.read(headBuf, 0, headBytes, 0);
    let headText = headBuf.subarray(0, headRes.bytesRead).toString("utf8");
    const lastHeadNl = headText.lastIndexOf("\n");
    if (lastHeadNl > 0) {
      headText = headText.slice(0, lastHeadNl);
    }

    let headRecords = parseJsonlRecords(headText, true);
    let totalSampled = headRes.bytesRead;

    // If line 1/2 had a huge embedded blob/context and yielded <= 2 records, expand head once to 192KB
    if (headRecords.length <= 2 && size > headBytes) {
      const expandedLen = Math.min(size, 196_608);
      const expBuf = Buffer.allocUnsafe(expandedLen);
      const expRes = await fh.read(expBuf, 0, expandedLen, 0);
      let expText = expBuf.subarray(0, expRes.bytesRead).toString("utf8");
      const lastExpNl = expText.lastIndexOf("\n");
      if (lastExpNl > 0) {
        expText = expText.slice(0, lastExpNl);
      }
      headRecords = parseJsonlRecords(expText, true);
      totalSampled = expRes.bytesRead;
    }

    // Read compact tail chunk for latest turn timestamp
    const tailOffset = Math.max(0, size - tailBytes);
    const tailBuf = Buffer.allocUnsafe(size - tailOffset);
    const tailRes = await fh.read(tailBuf, 0, tailBuf.length, tailOffset);
    let tailText = tailBuf.subarray(0, tailRes.bytesRead).toString("utf8");
    const firstTailNl = tailText.indexOf("\n");
    if (firstTailNl >= 0) {
      tailText = tailText.slice(firstTailNl + 1);
    }
    const tailRecords = parseJsonlRecords(tailText, true);

    return {
      isComplete: false,
      records: [...headRecords, ...tailRecords],
      sampledBytes: Math.min(size, totalSampled + tailRes.bytesRead),
      size,
      mtimeMs: stat.mtimeMs,
      createdAt,
      updatedAt,
    };
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/**
 * Bounded full-detail JSONL reader for `getSessionDetail`.
 * Reads files <= 2.5MB in full while bypassing giant `tool_result` stdout dumps before `JSON.parse`;
 * for giant 50MB-600MB rollout logs, reads first 640KB + last 1.85MB on clean newline boundaries.
 */
export async function readJsonlDetailBounded(
  filePath: string,
  maxFullBytes = Math.floor(2.5 * 1024 * 1024),
): Promise<{ records: JsonRecord[]; createdAt: string; updatedAt: string } | null> {
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(filePath, "r");
    const stat = await fh.stat();
    if (!stat.isFile() || stat.size === 0) {
      return null;
    }
    const { createdAt, updatedAt } = statToIsoDates(stat);

    if (stat.size <= maxFullBytes) {
      const buf = Buffer.allocUnsafe(stat.size);
      const { bytesRead } = await fh.read(buf, 0, stat.size, 0);
      const raw = buf.subarray(0, bytesRead).toString("utf8");
      return { records: parseJsonlRecords(raw, true), createdAt, updatedAt };
    }

    const headLen = Math.floor(maxFullBytes * 0.25);
    const tailLen = maxFullBytes - headLen;

    const headBuf = Buffer.allocUnsafe(headLen);
    const headRes = await fh.read(headBuf, 0, headLen, 0);
    let headText = headBuf.subarray(0, headRes.bytesRead).toString("utf8");
    const lastNl = headText.lastIndexOf("\n");
    if (lastNl > 0) {
      headText = headText.slice(0, lastNl);
    }

    const tailOffset = Math.max(headLen, stat.size - tailLen);
    const actualTailLen = stat.size - tailOffset;
    const tailBuf = Buffer.allocUnsafe(actualTailLen);
    const tailRes = await fh.read(tailBuf, 0, actualTailLen, tailOffset);
    let tailText = tailBuf.subarray(0, tailRes.bytesRead).toString("utf8");
    const firstNl = tailText.indexOf("\n");
    if (firstNl >= 0) {
      tailText = tailText.slice(firstNl + 1);
    }

    return {
      records: [
        ...parseJsonlRecords(headText, true),
        ...parseJsonlRecords(tailText, true),
      ],
      createdAt,
      updatedAt,
    };
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  let cursor = 0;
  const laneCount = Math.max(1, Math.min(concurrency, items.length));

  const runLane = async (): Promise<void> => {
    let processedInLane = 0;
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      const item = items[idx];
      if (item !== undefined) {
        await worker(item, idx);
      }
      processedInLane += 1;
      if (processedInLane % 8 === 0) {
        await yieldToEventLoop();
      }
    }
  };

  await Promise.all(Array.from({ length: laneCount }, () => runLane()));
}

function resolveDashSegmentsOnDisk(rootPrefix: string, rawRest: string): string | null {
  const parts = rawRest.split("-").filter(Boolean);
  if (parts.length === 0) {
    return null;
  }
  try {
    if (!fs.existsSync(rootPrefix)) {
      return null;
    }
    let current = rootPrefix;
    let i = 0;
    while (i < parts.length) {
      let matchedNext: string | null = null;
      let matchedEnd = i;
      // Greedily match hyphenated directory names (e.g., `do-yourself`, `code-everywhere`) when they exist on disk
      for (let j = Math.min(parts.length, i + 6); j > i; j -= 1) {
        const candidateSeg = parts.slice(i, j).join("-");
        const candidateFull = path.join(current, candidateSeg);
        if (fs.existsSync(candidateFull)) {
          matchedNext = candidateFull;
          matchedEnd = j;
          break;
        }
      }
      if (matchedNext) {
        current = matchedNext;
        i = matchedEnd;
      } else {
        current = path.join(current, parts[i] ?? "");
        i += 1;
      }
    }
    return fs.existsSync(current) ? current.replace(/\\/g, "/") : null;
  } catch {
    return null;
  }
}

/**
 * Decodes mangled workspace folder names used by Claude Code (`-Users-alice-app`)
 * and CodeBuddy (`C--Codes-app`, `c-Codes-ai-app`, or `%2FUsers%2Falice%2Fapp`) when JSONL lines omit `cwd`.
 */
export function decodeEncodedCwd(encodedDirName: string): string {
  const trimmed = encodedDirName.trim();
  if (!trimmed) {
    return "";
  }
  if (/%2f|%5c|%3a/i.test(trimmed)) {
    try {
      return decodeURIComponent(trimmed);
    } catch {
      // Ignore malformed URI sequence and fall through
    }
  }
  const winDriveDoubleMatch = /^([A-Za-z])--(.+)$/.exec(trimmed);
  if (winDriveDoubleMatch) {
    const drive = winDriveDoubleMatch[1];
    const rest = winDriveDoubleMatch[2];
    if (drive && rest) {
      const prefix = `${drive.toUpperCase()}:/`;
      return resolveDashSegmentsOnDisk(prefix, rest) ?? `${prefix}${rest.replace(/-/g, "/")}`;
    }
  }
  const winDriveSingleMatch = /^([A-Za-z])-(.+)$/.exec(trimmed);
  if (winDriveSingleMatch) {
    const drive = winDriveSingleMatch[1];
    const rest = winDriveSingleMatch[2];
    if (drive && rest) {
      const resolved = resolveDashSegmentsOnDisk(`${drive.toUpperCase()}:/`, rest);
      if (resolved) {
        return resolved;
      }
    }
  }
  if (trimmed.startsWith("-")) {
    const rest = trimmed.slice(1);
    return resolveDashSegmentsOnDisk("/", rest) ?? `/${rest.replace(/-/g, "/")}`;
  }
  return trimmed;
}

export function extractWorkspaceName(workspacePath: string): string {
  const normalized = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "").trim();
  if (!normalized) {
    return "unknown-workspace";
  }
  const segments = normalized.split("/").filter(Boolean);
  const last = segments[segments.length - 1];
  return last ?? "unknown-workspace";
}

const SENSITIVE_TOOL_HINT_PATTERN =
  /(?:\.env\b|\.ssh\b|id_rsa|id_ed25519|credentials|secret|token|\/etc\/passwd|\/etc\/shadow|rm\s+-rf|\.pem\b|keychain)/i;

export function summarizeToolCall(
  toolName: string,
  rawInput: unknown,
): DiscoveredToolCallSummary {
  let rawDetail = "";
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isJsonRecord(parsed)) {
          rawDetail = extractToolInputDetail(parsed);
        } else {
          rawDetail = trimmed;
        }
      } catch {
        rawDetail = trimmed;
      }
    } else {
      rawDetail = trimmed;
    }
  } else if (isJsonRecord(rawInput)) {
    rawDetail = extractToolInputDetail(rawInput);
  }

  const combinedCheck = `${toolName} ${rawDetail}`;
  const isSensitive = SENSITIVE_TOOL_HINT_PATTERN.test(combinedCheck);
  const redactedDetail = redactSecrets(rawDetail).replace(/\s+/g, " ").trim();
  const summary =
    redactedDetail.length > 140
      ? `${redactedDetail.slice(0, 139).trimEnd()}…`
      : redactedDetail || toolName;

  return {
    name: toolName,
    summary,
    ...(isSensitive ? { isSensitive: true } : {}),
  };
}

function extractToolInputDetail(input: JsonRecord): string {
  const candidateKeys = [
    "command",
    "cmd",
    "file_path",
    "filePath",
    "path",
    "target_file",
    "pattern",
    "query",
    "url",
    "description",
  ];
  for (const key of candidateKeys) {
    const val = input[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
    if (Array.isArray(val)) {
      const joined = val
        .filter((item): item is string => typeof item === "string")
        .join(" ")
        .trim();
      if (joined.length > 0) {
        return joined;
      }
    }
  }
  const keys = Object.keys(input);
  if (keys.length === 0) {
    return "";
  }
  try {
    return JSON.stringify(input);
  } catch {
    return keys.join(", ");
  }
}

export function summarizeThinking(rawThinking: string): string | undefined {
  const cleaned = redactSecrets(rawThinking).replace(/\s+/g, " ").trim();
  if (!cleaned) {
    return undefined;
  }
  return cleaned.length > 480 ? `${cleaned.slice(0, 479).trimEnd()}…` : cleaned;
}

const SYNTHETIC_USER_PREFIXES: readonly RegExp[] = [
  /^\[CE_BTW_SIDE_QUERY\]/i,
  /^\[Request interrupted/i,
  /^<command-name>/i,
  /^<command-message>/i,
  /^<local-command-/i,
  /^#\s*AGENTS\.md instructions\b/i,
  /^<INSTRUCTIONS>/i,
  /^<permissions instructions>/i,
  /^<environment_context>/i,
  /^<collaboration_mode>/i,
  /^<user_instructions>/i,
  /^<subagent_notification>/i,
  /^<agent-teams-message>/i,
  /^#\s*Environment\s*\r?\nYou have been invoked/i,
];

const PLACEHOLDER_TITLE_PATTERN =
  /^(?:New session\s*-\s*\d{4}-\d{2}-\d{2}|#\s*AGENTS\.md instructions|\[CE_BTW_SIDE_QUERY\]|\[调用工具:|<command-name>|<environment_context>|<permissions instructions>)/i;

export function isPlaceholderSessionTitle(title: string | undefined): boolean {
  if (!title) return true;
  const trimmed = title.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_TITLE_PATTERN.test(trimmed);
}

function unwrapKanbanMessage(raw: string): string {
  const match = /^<ce-kanban-message>\s*([\s\S]*?)<\/ce-kanban-message>/i.exec(raw.trim());
  if (!match || !match[1]) return raw;
  const inner = match[1];
  const titleLine = /^Title:\s*(.+)$/m.exec(inner)?.[1]?.trim();
  const contentIdx = inner.indexOf("Content:");
  const contentBody =
    contentIdx >= 0 ? inner.slice(contentIdx + "Content:".length).trim() : "";
  if (titleLine && contentBody) {
    return `${titleLine}\n\n${contentBody}`;
  }
  return titleLine ?? (contentBody || inner.trim());
}

/**
 * Cleans injected CLI system wrappers from user prompts and returns `null` when a record
 * is purely an internal CLI meta/system injection (e.g. AGENTS.md, environment_context, /btw).
 */
export function sanitizeAndFilterUserPrompt(rawText: string): string | null {
  let text = rawText.trim();
  if (!text) {
    return null;
  }

  for (const rx of SYNTHETIC_USER_PREFIXES) {
    if (rx.test(text)) {
      return null;
    }
  }

  // 1. Fast-path: only run XML envelope stripping when '<' is actually present
  if (text.includes("<")) {
    text = text
      .replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi, "")
      .replace(/<system-reminder\b[^>]*>[\s\S]*$/gi, "")
      .replace(/<environment_context\b[^>]*>[\s\S]*?<\/environment_context>/gi, "")
      .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>/gi, "")
      .replace(/<collaboration_mode\b[^>]*>[\s\S]*?<\/collaboration_mode>/gi, "")
      .replace(/<user_instructions\b[^>]*>[\s\S]*?<\/user_instructions>/gi, "")
      .replace(/<INSTRUCTIONS\b[^>]*>[\s\S]*?<\/INSTRUCTIONS>/gi, "")
      .replace(/<ADDITIONAL_METADATA\b[^>]*>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
      .replace(/<subagent_notification\b[^>]*>[\s\S]*?<\/subagent_notification>/gi, "")
      .trim();
  }
  if (text.includes("AGENTS.md")) {
    text = text.replace(/^#\s*AGENTS\.md instructions for [^\r\n]+[\r\n]*/gim, "").trim();
  }

  // 2. Unwrap <USER_REQUEST>, <user_query>, and <ce-kanban-message> when '<' is present
  if (text.includes("<")) {
    const userReqMatch =
      /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text) ??
      /<user_query>\s*([\s\S]*?)\s*<\/user_query>/i.exec(text);
    if (userReqMatch?.[1]) {
      text = userReqMatch[1].trim();
    }
    if (text.startsWith("<ce-kanban-message>")) {
      text = unwrapKanbanMessage(text).trim();
    }
    if (text.startsWith("<user_query>") || text.endsWith("</user_query>")) {
      text = text.replace(/^<user_query>\s*/i, "").replace(/\s*<\/user_query>$/i, "").trim();
    }
  }

  for (const rx of SYNTHETIC_USER_PREFIXES) {
    if (rx.test(text)) {
      return null;
    }
  }

  text = text.replace(/\n{3,}/g, "\n\n").trim();
  return text.length > 0 ? text : null;
}

export function sanitizeAssistantMarkdown(rawText: string): string {
  if (!rawText) return "";
  let cleaned = rawText;
  if (cleaned.includes("[调用工具:")) {
    cleaned = cleaned.replace(/^\[调用工具:[^\]]*\]$/gm, "");
  }
  if (cleaned.includes("<system-reminder")) {
    cleaned = cleaned.replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi, "");
  }
  return cleaned.replace(/\n{3,}/g, "\n\n").trim();
}

function buildCanonicalBlocks(
  content: string,
  thinkingSummary: string | undefined,
  toolCalls: readonly DiscoveredToolCallSummary[] | undefined,
): CanonicalMessageBlock[] {
  const blocks: CanonicalMessageBlock[] = [];
  if (thinkingSummary) {
    blocks.push({ type: "thinking", summary: thinkingSummary });
  }
  if (toolCalls && toolCalls.length > 0) {
    for (const tc of toolCalls) {
      blocks.push({
        type: "tool_use",
        name: tc.name,
        summary: tc.summary,
        ...(tc.isSensitive ? { isSensitive: true } : {}),
      });
    }
  }
  if (content.trim().length > 0) {
    blocks.push({ type: "markdown", text: content });
  }
  return blocks;
}

/**
 * Enforces the CYF Canonical Turn Protocol across all 5 engines:
 * 1. Drops internal `system` environment dumps and synthetic CLI meta records;
 * 2. Deduplicates consecutive identical user frames (e.g. Codex response_item + event_msg);
 * 3. Coalesces multi-step consecutive `assistant` tool/thinking/text records into a single
 *    unified Assistant Turn so 50 tool calls never explode into 50 `[调用工具: ...]` bubbles.
 */
export function coalesceCanonicalMessages(
  rawMessages: readonly DiscoveredMessage[],
  includeBlocks = true,
): DiscoveredMessage[] {
  const normalized: DiscoveredMessage[] = [];
  // Strictly O(N) linear accumulators per coalesced assistant turn
  let pendingThinkingChunks: string[] = [];
  let pendingTextChunks: string[] = [];

  const flushAssistantAt = (target: DiscoveredMessage | undefined) => {
    if (!target || target.role !== "assistant") return;
    if (pendingTextChunks.length > 0) {
      target.content = pendingTextChunks.join("\n\n");
      pendingTextChunks = [];
    }
    if (pendingThinkingChunks.length > 0) {
      const joined = pendingThinkingChunks.join(" ").slice(0, 1200);
      const summary = summarizeThinking(joined);
      if (summary) {
        target.thinkingSummary = summary;
      }
      pendingThinkingChunks = [];
    }
    if (includeBlocks) {
      target.blocks = buildCanonicalBlocks(
        target.content,
        target.thinkingSummary,
        target.toolCalls,
      );
    }
  };

  for (const msg of rawMessages) {
    if (msg.role === "system") {
      continue;
    }

    if (msg.role === "user") {
      const cleanUser = sanitizeAndFilterUserPrompt(msg.content);
      if (!cleanUser) {
        continue;
      }
      const prev = normalized[normalized.length - 1];
      if (prev && prev.role === "assistant") {
        flushAssistantAt(prev);
      } else if (prev && prev.role === "user" && prev.content === cleanUser) {
        continue;
      }
      normalized.push({
        id: msg.id,
        role: "user",
        content: cleanUser,
        timestamp: msg.timestamp,
        ...(includeBlocks
          ? { blocks: [{ type: "markdown", text: cleanUser }] }
          : {}),
      });
      continue;
    }

    // Assistant step — O(1) amortized append without re-cloning arrays or re-running regexes
    const cleanText = sanitizeAssistantMarkdown(msg.content);
    const stepTools = msg.toolCalls ?? [];
    const stepThinking = msg.thinkingSummary?.trim() || undefined;

    if (!cleanText && !stepThinking && stepTools.length === 0) {
      continue;
    }

    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === "assistant") {
      if (cleanText) {
        const lastTxt = pendingTextChunks[pendingTextChunks.length - 1];
        if (lastTxt !== cleanText) {
          pendingTextChunks.push(cleanText);
        }
      }
      if (stepThinking && pendingThinkingChunks.length < 6) {
        const lastTh = pendingThinkingChunks[pendingThinkingChunks.length - 1];
        if (lastTh !== stepThinking) {
          pendingThinkingChunks.push(stepThinking);
        }
      }
      if (stepTools.length > 0) {
        if (!prev.toolCalls) {
          prev.toolCalls = [...stepTools];
        } else {
          for (const tc of stepTools) {
            prev.toolCalls.push(tc);
          }
        }
      }
      prev.timestamp = msg.timestamp || prev.timestamp;
      continue;
    }

    pendingTextChunks = cleanText ? [cleanText] : [];
    pendingThinkingChunks = stepThinking ? [stepThinking] : [];
    const mergedMsg: DiscoveredMessage = {
      id: msg.id,
      role: "assistant",
      content: cleanText,
      timestamp: msg.timestamp,
      ...(stepTools.length > 0 ? { toolCalls: [...stepTools] } : {}),
    };
    normalized.push(mergedMsg);
  }

  flushAssistantAt(normalized[normalized.length - 1]);
  return normalized;
}

export function deriveSessionTitle(
  explicitTitle: string | undefined,
  messages: DiscoveredMessage[],
  workspaceName: string,
  rawSessionId: string,
): string {
  if (explicitTitle && !isPlaceholderSessionTitle(explicitTitle)) {
    const cleanedPrompt = sanitizeAndFilterUserPrompt(explicitTitle) ?? explicitTitle.trim();
    if (!isPlaceholderSessionTitle(cleanedPrompt)) {
      const cleanExplicit = redactSecrets(cleanedPrompt).replace(/\s+/g, " ").trim();
      if (cleanExplicit.length > 0) {
        return cleanExplicit.length > 96
          ? `${cleanExplicit.slice(0, 95).trimEnd()}…`
          : cleanExplicit;
      }
    }
  }

  const firstUser = messages.find(
    (m) => m.role === "user" && m.content.trim().length > 0,
  );
  const candidate = firstUser ?? messages.find((m) => m.content.trim().length > 0);
  if (candidate) {
    const clean = redactSecrets(candidate.content).replace(/\s+/g, " ").trim();
    if (clean.length > 0) {
      return clean.length > 84 ? `${clean.slice(0, 83).trimEnd()}…` : clean;
    }
  }
  return `${workspaceName} (${rawSessionId.slice(0, 12)})`;
}

export function finalizeSessionSummary(params: {
  engine: AgentEngineId;
  rawSessionId: string;
  explicitTitle?: string | undefined;
  workspacePath: string;
  sourcePath: string;
  messages: DiscoveredMessage[];
  alreadyCoalesced?: boolean | undefined;
  estimatedMessageCount?: number | undefined;
  fallbackCreatedAt: string;
  fallbackUpdatedAt: string;
  gitBranch?: string | undefined;
  model?: string | undefined;
}): DiscoveredSession | null {
  const canonicalMessages = params.alreadyCoalesced
    ? params.messages
    : coalesceCanonicalMessages(params.messages, false);
  const hasExplicitValidTitle =
    Boolean(params.explicitTitle) && !isPlaceholderSessionTitle(params.explicitTitle);

  // If messages were parsed, require at least 1 real user turn (or explicit non-placeholder title)
  if (
    params.messages.length > 0 &&
    canonicalMessages.length === 0 &&
    !hasExplicitValidTitle
  ) {
    return null;
  }
  if (
    canonicalMessages.length > 0 &&
    !canonicalMessages.some((m) => m.role === "user") &&
    !hasExplicitValidTitle
  ) {
    return null;
  }

  const msgCount = params.estimatedMessageCount ?? canonicalMessages.length;
  if (msgCount === 0 && canonicalMessages.length === 0) {
    return null;
  }
  const normalizedWorkspace =
    params.workspacePath.trim().length > 0 ? params.workspacePath.trim() : "/unknown-workspace";
  const workspaceName = extractWorkspaceName(normalizedWorkspace);
  const firstMsg = canonicalMessages[0];
  const lastMsg = canonicalMessages[canonicalMessages.length - 1];
  const createdAt = firstMsg?.timestamp ?? params.fallbackCreatedAt;
  const updatedAt = lastMsg?.timestamp ?? params.fallbackUpdatedAt;
  const title = deriveSessionTitle(
    params.explicitTitle,
    canonicalMessages,
    workspaceName,
    params.rawSessionId,
  );

  return {
    id: `${params.engine}:${params.rawSessionId}`,
    rawSessionId: params.rawSessionId,
    engine: params.engine,
    title,
    workspacePath: normalizedWorkspace,
    workspaceName,
    sourcePath: params.sourcePath,
    messageCount: Math.max(msgCount, canonicalMessages.length),
    createdAt,
    updatedAt,
    ...(params.gitBranch ? { gitBranch: params.gitBranch } : {}),
    ...(params.model ? { model: params.model } : {}),
  };
}

export function finalizeDiscoveredSession(params: {
  engine: AgentEngineId;
  rawSessionId: string;
  explicitTitle?: string | undefined;
  workspacePath: string;
  sourcePath: string;
  messages: DiscoveredMessage[];
  fallbackCreatedAt: string;
  fallbackUpdatedAt: string;
  gitBranch?: string | undefined;
  model?: string | undefined;
}): DiscoveredSessionDetail | null {
  const canonicalMessages = coalesceCanonicalMessages(params.messages, true);
  const summary = finalizeSessionSummary({
    ...params,
    messages: canonicalMessages,
    alreadyCoalesced: true,
  });
  if (!summary) {
    return null;
  }
  return {
    ...summary,
    messageCount: canonicalMessages.length,
    messages: canonicalMessages,
    suggestedCapsule: buildSanitizedCapsule(canonicalMessages, summary.workspaceName),
  };
}

export function toSessionSummary(detail: DiscoveredSessionDetail): DiscoveredSession {
  const { messages: _messages, suggestedCapsule: _capsule, ...summary } = detail;
  return summary;
}

export async function sampleJsonlFileSummary(params: {
  filePath: string;
  cache: FileSummaryCache;
  parseSummaryFromRecords: (
    records: JsonRecord[],
    filePath: string,
    createdAt: string,
    updatedAt: string,
    estimatedMessageCount?: number,
  ) => DiscoveredSession | null;
}): Promise<{ summary: DiscoveredSession | null; fromCache: boolean }> {
  const { filePath, cache, parseSummaryFromRecords } = params;
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) {
      return { summary: null, fromCache: false };
    }
    if (stat.size === 0) {
      return { summary: null, fromCache: true };
    }
    const cached = cache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { summary: cached.summary, fromCache: true };
    }

    const slice = await readJsonlSummarySlice(filePath);
    if (!slice || slice.records.length === 0) {
      cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, summary: null });
      return { summary: null, fromCache: false };
    }

    const rawParsed = parseSummaryFromRecords(
      slice.records,
      filePath,
      slice.createdAt,
      slice.updatedAt,
    );

    let finalSummary = rawParsed;
    if (rawParsed && !slice.isComplete && slice.sampledBytes > 0) {
      const scaledCount = Math.max(
        rawParsed.messageCount,
        Math.round((rawParsed.messageCount / slice.sampledBytes) * slice.size),
      );
      finalSummary = {
        ...rawParsed,
        messageCount: scaledCount,
        updatedAt: stat.mtime.toISOString(),
      };
    }

    cache.set(filePath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      summary: finalSummary,
    });
    return { summary: finalSummary, fromCache: false };
  } catch {
    return { summary: null, fromCache: false };
  }
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fsp.access(targetPath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    const stat = await fsp.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export async function isRegularFile(targetPath: string): Promise<boolean> {
  try {
    const stat = await fsp.stat(targetPath);
    return stat.isFile();
  } catch {
    return false;
  }
}

const IGNORED_SUBDIR_NAMES = new Set([
  "subagents",
  "memory",
  "tool-results",
  "artifacts",
  "logs",
  "cache",
  "blobs",
  "node_modules",
  ".git",
]);

export async function walkFiles(
  rootDir: string,
  predicate: (filePath: string, fileName: string) => boolean,
  maxDepth = 6,
): Promise<string[]> {
  const collected: string[] = [];

  async function visit(currentDir: string, depth: number): Promise<void> {
    if (depth > maxDepth) {
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    const childDirTasks: Promise<void>[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (depth < maxDepth && !IGNORED_SUBDIR_NAMES.has(entry.name.toLowerCase())) {
          childDirTasks.push(visit(path.join(currentDir, entry.name), depth + 1));
        }
      } else if (entry.isFile()) {
        const fullPath = path.join(currentDir, entry.name);
        if (predicate(fullPath, entry.name)) {
          collected.push(fullPath);
        }
      }
    }
    if (childDirTasks.length > 0) {
      await Promise.all(childDirTasks);
    }
  }

  await visit(rootDir, 0);
  return collected;
}

export async function safeStatDates(
  filePath: string,
): Promise<{ createdAt: string; updatedAt: string }> {
  const nowIso = new Date().toISOString();
  try {
    const stat = await fsp.stat(filePath);
    return statToIsoDates(stat);
  } catch {
    return { createdAt: nowIso, updatedAt: nowIso };
  }
}

/**
 * Pure filesystem PATH probe without spawning shell processes.
 */
export function detectCliBinary(binaryName: string): {
  binaryInstalled: boolean;
  binaryPath?: string;
} {
  const rawPath = process.env.PATH ?? process.env.Path ?? "";
  if (!rawPath) {
    return { binaryInstalled: false };
  }
  const pathDirs = rawPath.split(path.delimiter).filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.PS1")
          .split(";")
          .filter(Boolean)
          .map((ext) => ext.toLowerCase())
      : [""];

  for (const dir of pathDirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${binaryName}${ext}`);
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile()) {
          return { binaryInstalled: true, binaryPath: candidate };
        }
      } catch {
        // Ignore inaccessible PATH entries
      }
    }
  }
  return { binaryInstalled: false };
}
