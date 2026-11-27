import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import type {
  AgentEngineId,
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
 * Safely parses JSONL content line by line, skipping malformed or partially-written lines.
 */
export function parseJsonlRecords(rawContent: string): JsonRecord[] {
  const records: JsonRecord[] = [];
  const lines = rawContent.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) {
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
  headBytes = 98_304,
  tailBytes = 24_576,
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
        records: parseJsonlRecords(text),
        sampledBytes: bytesRead,
        size,
        mtimeMs: stat.mtimeMs,
        createdAt,
        updatedAt,
      };
    }

    // Read head chunk (session_meta, workspace cwd, git branch, initial user prompt)
    const headBuf = Buffer.allocUnsafe(headBytes);
    const headRes = await fh.read(headBuf, 0, headBytes, 0);
    let headText = headBuf.subarray(0, headRes.bytesRead).toString("utf8");
    const lastHeadNl = headText.lastIndexOf("\n");
    if (lastHeadNl > 0) {
      headText = headText.slice(0, lastHeadNl);
    }

    let headRecords = parseJsonlRecords(headText);
    let totalSampled = headRes.bytesRead;

    // If line 1/2 had a huge embedded blob/context and yielded <= 1 record, expand head once to 384KB
    if (headRecords.length <= 1 && size > headBytes) {
      const expandedLen = Math.min(size, 393_216);
      const expBuf = Buffer.allocUnsafe(expandedLen);
      const expRes = await fh.read(expBuf, 0, expandedLen, 0);
      let expText = expBuf.subarray(0, expRes.bytesRead).toString("utf8");
      const lastExpNl = expText.lastIndexOf("\n");
      if (lastExpNl > 0) {
        expText = expText.slice(0, lastExpNl);
      }
      headRecords = parseJsonlRecords(expText);
      totalSampled = expRes.bytesRead;
    }

    // Read tail chunk for latest turn timestamp & activity
    const tailOffset = Math.max(0, size - tailBytes);
    const tailBuf = Buffer.allocUnsafe(size - tailOffset);
    const tailRes = await fh.read(tailBuf, 0, tailBuf.length, tailOffset);
    let tailText = tailBuf.subarray(0, tailRes.bytesRead).toString("utf8");
    const firstTailNl = tailText.indexOf("\n");
    if (firstTailNl >= 0) {
      tailText = tailText.slice(firstTailNl + 1);
    }
    const tailRecords = parseJsonlRecords(tailText);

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
 * Reads files <= 6MB in full; for giant 50MB-600MB rollout logs, reads first 1.5MB + last 3.5MB
 * on clean newline boundaries so V8 never hits ERR_STRING_TOO_LONG and UI loads in <60ms.
 */
export async function readJsonlDetailBounded(
  filePath: string,
  maxFullBytes = 6 * 1024 * 1024,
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
      return { records: parseJsonlRecords(raw), createdAt, updatedAt };
    }

    const headLen = Math.floor(maxFullBytes * 0.3);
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
      records: [...parseJsonlRecords(headText), ...parseJsonlRecords(tailText)],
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

/**
 * Decodes mangled workspace folder names used by Claude Code (`-Users-alice-app`)
 * and CodeBuddy (`C--Codes-app` or `%2FUsers%2Falice%2Fapp`) when JSONL lines omit `cwd`.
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
  const winDriveMatch = /^([A-Za-z])--(.+)$/.exec(trimmed);
  if (winDriveMatch) {
    const drive = winDriveMatch[1];
    const rest = winDriveMatch[2];
    if (drive && rest) {
      return `${drive.toUpperCase()}:/${rest.replace(/-/g, "/")}`;
    }
  }
  if (trimmed.startsWith("-")) {
    return `/${trimmed.slice(1).replace(/-/g, "/")}`;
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
  return cleaned.length > 260 ? `${cleaned.slice(0, 259).trimEnd()}…` : cleaned;
}

export function deriveSessionTitle(
  explicitTitle: string | undefined,
  messages: DiscoveredMessage[],
  workspaceName: string,
  rawSessionId: string,
): string {
  if (explicitTitle && explicitTitle.trim().length > 0) {
    const cleanExplicit = redactSecrets(explicitTitle).replace(/\s+/g, " ").trim();
    return cleanExplicit.length > 96
      ? `${cleanExplicit.slice(0, 95).trimEnd()}…`
      : cleanExplicit;
  }

  const firstUser = messages.find(
    (m) => m.role === "user" && m.content.trim().length > 0,
  );
  const candidate = firstUser ?? messages[0];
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
  estimatedMessageCount?: number | undefined;
  fallbackCreatedAt: string;
  fallbackUpdatedAt: string;
  gitBranch?: string | undefined;
  model?: string | undefined;
}): DiscoveredSession | null {
  const msgCount = params.estimatedMessageCount ?? params.messages.length;
  if (msgCount === 0 && params.messages.length === 0) {
    return null;
  }
  const normalizedWorkspace =
    params.workspacePath.trim().length > 0 ? params.workspacePath.trim() : "/unknown-workspace";
  const workspaceName = extractWorkspaceName(normalizedWorkspace);
  const firstMsg = params.messages[0];
  const lastMsg = params.messages[params.messages.length - 1];
  const createdAt = firstMsg?.timestamp ?? params.fallbackCreatedAt;
  const updatedAt = lastMsg?.timestamp ?? params.fallbackUpdatedAt;
  const title = deriveSessionTitle(
    params.explicitTitle,
    params.messages,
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
    messageCount: Math.max(msgCount, params.messages.length),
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
  const summary = finalizeSessionSummary(params);
  if (!summary) {
    return null;
  }
  return {
    ...summary,
    messages: params.messages,
    suggestedCapsule: buildSanitizedCapsule(params.messages, summary.workspaceName),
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
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath, depth + 1);
      } else if (entry.isFile() && predicate(fullPath, entry.name)) {
        collected.push(fullPath);
      }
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
