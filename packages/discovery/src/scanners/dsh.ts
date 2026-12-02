import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import * as zlib from "node:zlib";
import { decompress } from "fzstd";
import type {
  DiscoveredMessage,
  DiscoveredSession,
  DiscoveredSessionDetail,
  DiscoveredToolCallSummary,
} from "@cyfsh/protocol";
import {
  asNonEmptyString,
  decodeEncodedCwd,
  discoverWslDistroHomes,
  type EnginePreparedScan,
  type EngineScanResult,
  type FileSummaryCache,
  finalizeDiscoveredSession,
  finalizeSessionSummary,
  isDirectory,
  isJsonRecord,
  isRegularFile,
  type JsonRecord,
  normalizeSessionWorkspacePath,
  parseJsonlRecords,
  parseTimestampToIso,
  parseWslUncRoot,
  readJsonlDetailBounded,
  runWithConcurrency,
  safeStatDates,
  sampleJsonlFileSummary,
  summarizeThinking,
  summarizeToolCall,
  toSessionSummary,
} from "./common.js";
import {
  computeSqliteSignature,
  type SqliteSummaryCache,
  withReadOnlySqlite,
} from "./opencode.js";

type SqlRow = Record<string, SQLOutputValue>;

const ZSTD_FRAME_MAGIC = 0xfd2fb528;
const ZSTD_SKIPPABLE_MAGIC_MASK = 0xfffffff0;
const ZSTD_SKIPPABLE_MAGIC_BASE = 0x184d2a50;

/**
 * Matches canonical DeepSeek Harness per-session generation filenames:
 * `session.jsonl`, `session.jsonl.zstd`, `session.v1.jsonl.zstd` .. `session.v4.jsonl.zstd` (and `.zst`).
 */
const CANONICAL_DSH_GEN_RE = /^session(?:\.v([1-9][0-9]*))?\.jsonl(?:\.(?:zstd|zst))?$/;

/**
 * Non-session internal subdirectories inside `~/.dsh` (`$DSH_HOME`) that must never be walked as session logs.
 */
const IGNORED_DSH_ROOT_SUBDIRS = new Set([
  "profiles",
  "storages",
  "attachments",
  "spill",
  "credentials",
  "cache",
  "logs",
  "blobs",
  "skills",
  "subagents",
  "memory",
  "tool-results",
  "artifacts",
  "node_modules",
  ".git",
]);

/**
 * Synthetic `user/message` `source.kind` values emitted by `agent.inject()` in DeepSeek Harness
 * (e.g. AGENTS.md instructions, skill catalogs, subagent internal reports).
 */
const SYNTHETIC_DSH_USER_SOURCE_KINDS = new Set([
  "agent-instructions",
  "skill-catalog",
  "skill-invocation",
  "system-prompt",
  "session-reference",
  "subagent-report",
  "subagent-settled",
  "coordinator",
  "agent-message",
  "tool",
]);

const SYNTHETIC_DSH_CONTEXT_FORMS = new Set([
  "instructions",
  "catalog",
  "snapshot",
  "notice",
  "recall",
  "relay",
]);

interface DshProjCacheEntry {
  title?: string;
  cwd?: string;
  createdAtIso?: string;
  updatedAtIso?: string;
}

interface ZstdFrameRange {
  start: number;
  end: number;
}

interface ZstdFrameScan {
  frames: ZstdFrameRange[];
  tornStart?: number;
}

function effectiveHomeDir(): string {
  return process.env.CYF_HOME_OVERRIDE?.trim() || os.homedir();
}

function expandHomeTilde(rawPath: string, homeOverride?: string): string {
  const home = homeOverride ?? effectiveHomeDir();
  if (rawPath === "~") {
    return home;
  }
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(home, rawPath.slice(2));
  }
  return rawPath;
}

/**
 * Adds Windows extended-length path prefix (`\\?\`) for deep DSH `--projectKey--/<sessionId>/session.v4.jsonl.zstd`
 * paths exceeding `MAX_PATH` on hosts without `LongPathsEnabled`, while keeping public `sourcePath` clean.
 */
function toWinLongFsPath(targetPath: string): string {
  if (
    process.platform !== "win32" ||
    !targetPath ||
    targetPath.startsWith("\\\\?\\") ||
    targetPath.length < 220
  ) {
    return targetPath;
  }
  return path.toNamespacedPath(path.resolve(targetPath));
}

function stripWinLongFsPrefix(rawPath: string): string {
  if (rawPath.startsWith("\\\\?\\UNC\\")) {
    return `\\\\${rawPath.slice("\\\\?\\UNC\\".length)}`;
  }
  if (rawPath.startsWith("\\\\?\\")) {
    return rawPath.slice("\\\\?\\".length);
  }
  return rawPath;
}

export function resolveDshStorageRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim().length > 0) {
    return path.resolve(expandHomeTilde(customRoot.trim()));
  }
  const dshHome =
    asNonEmptyString(process.env.DSH_HOME) ??
    asNonEmptyString(process.env.DSH_DATA_DIR) ??
    asNonEmptyString(process.env.DEEPSEEK_HOME);
  if (dshHome) {
    return path.resolve(expandHomeTilde(dshHome));
  }
  return path.join(effectiveHomeDir(), ".dsh");
}

export function resolveDshStorageRoots(customRoot?: string): string[] {
  if (customRoot && customRoot.trim().length > 0) {
    return [resolveDshStorageRoot(customRoot)];
  }
  const home = effectiveHomeDir();
  const rawRoots: string[] = [];
  for (const envVal of [
    asNonEmptyString(process.env.DSH_HOME),
    asNonEmptyString(process.env.DSH_DATA_DIR),
    asNonEmptyString(process.env.DEEPSEEK_HOME),
  ]) {
    if (envVal) {
      rawRoots.push(path.resolve(expandHomeTilde(envVal, home)));
    }
  }
  rawRoots.push(path.join(home, ".dsh"));

  const xdgData = asNonEmptyString(process.env.XDG_DATA_HOME);
  if (xdgData) {
    rawRoots.push(path.join(xdgData, "dsh"));
  }
  const xdgConfig = asNonEmptyString(process.env.XDG_CONFIG_HOME);
  if (xdgConfig) {
    rawRoots.push(path.join(xdgConfig, "dsh"));
  }
  rawRoots.push(
    path.join(home, ".config", "dsh"),
    path.join(home, "Library", "Application Support", "DeepSeek Harness"),
    path.join(home, "Library", "Application Support", "dsh"),
  );

  for (const wslHome of discoverWslDistroHomes()) {
    rawRoots.push(
      path.join(wslHome.uncHome, ".dsh"),
      path.join(wslHome.uncHome, ".config", "dsh"),
    );
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const candidate of rawRoots) {
    const key = process.platform === "win32" ? candidate.toLowerCase() : candidate;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(candidate);
    }
  }
  return deduped;
}

function isZstdPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".zstd") || lower.endsWith(".zst");
}

function isSupportedDshSessionFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (
    lower.endsWith(".tmp") ||
    lower.endsWith(".lock") ||
    lower.startsWith(".")
  ) {
    return false;
  }
  return (
    lower.endsWith(".jsonl.zstd") ||
    lower.endsWith(".jsonl.zst") ||
    lower.endsWith(".json.zstd") ||
    lower.endsWith(".json.zst") ||
    lower.endsWith(".zstd") ||
    lower.endsWith(".zst") ||
    lower.endsWith(".jsonl") ||
    lower.endsWith(".json")
  );
}

function stripDshSessionExtensions(fileName: string): string {
  const suffixes = [
    ".jsonl.zstd",
    ".jsonl.zst",
    ".json.zstd",
    ".json.zst",
    ".zstd",
    ".zst",
    ".jsonl",
    ".json",
  ];
  const lower = fileName.toLowerCase();
  for (const suffix of suffixes) {
    if (lower.endsWith(suffix)) {
      return fileName.slice(0, -suffix.length);
    }
  }
  return fileName;
}

/**
 * Decodes a path segment escaped via `@deepseek-ai/dsh-session-persistence-jsonl`'s `encodeSegment`
 * (`~XXXX` uppercase 4-hex UTF-16 code units, e.g. `~002E` -> `.`).
 */
export function decodeDshSegment(encoded: string): string {
  if (!encoded.includes("~")) {
    return encoded;
  }
  return encoded.replace(/~([0-9A-Fa-f]{4})/g, (_match, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

/**
 * Decodes DSH's `--project-slug--` directory name as a last-resort fallback when both
 * `SessionHeader.cwd` and `session_projcache` omit `cwd`.
 */
function decodeDshProjectDirFallback(dirName: string): string {
  const trimmed = dirName.trim();
  if (!trimmed || trimmed === "_no-cwd" || trimmed === "sessions") {
    return "";
  }
  if (trimmed.startsWith("--") && trimmed.endsWith("--") && trimmed.length > 4) {
    const inner = decodeDshSegment(trimmed.slice(2, -2));
    if (inner === "root") {
      return "/";
    }
    return decodeEncodedCwd(/^[A-Za-z]-/.test(inner) ? inner : `-${inner}`);
  }
  return "";
}

function deriveFallbackDshSessionId(filePath: string): string {
  const cleanPath = stripWinLongFsPrefix(filePath);
  const base = path.basename(cleanPath);
  if (CANONICAL_DSH_GEN_RE.test(base)) {
    const parentName = path.basename(path.dirname(cleanPath));
    if (parentName && parentName !== "." && parentName !== "sessions") {
      return decodeDshSegment(parentName);
    }
  }
  const stripped = stripDshSessionExtensions(base);
  if (/^session(?:\.v\d+)?$/i.test(stripped)) {
    const parentName = path.basename(path.dirname(cleanPath));
    if (parentName && parentName !== "." && parentName !== "sessions") {
      return decodeDshSegment(parentName);
    }
  }
  return stripped;
}

/**
 * Scans concatenated Zstandard frame boundaries without decompressing blocks.
 * Preserves all structurally complete frames when an active session or crash leaves
 * a torn trailing frame at EOF, while rejecting genuinely corrupt frame headers.
 */
function scanZstdFrames(buffer: Buffer): ZstdFrameScan {
  const frames: ZstdFrameRange[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4) {
      return { frames, tornStart: start };
    }
    const magic = buffer.readUInt32LE(offset);
    if ((magic & ZSTD_SKIPPABLE_MAGIC_MASK) === ZSTD_SKIPPABLE_MAGIC_BASE) {
      if (buffer.length - offset < 8) {
        return { frames, tornStart: start };
      }
      const skipLen = buffer.readUInt32LE(offset + 4);
      if (buffer.length - (offset + 8) < skipLen) {
        return { frames, tornStart: start };
      }
      offset += 8 + skipLen;
      continue;
    }
    if (magic !== ZSTD_FRAME_MAGIC) {
      throw new Error(`Corrupt Zstandard session log: invalid frame magic at byte ${offset}`);
    }
    offset += 4;

    if (offset === buffer.length) {
      return { frames, tornStart: start };
    }
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    if ((descriptor & 0x18) !== 0) {
      throw new Error(
        `Corrupt Zstandard session log: reserved frame-header bit at byte ${offset - 1}`,
      );
    }

    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 0x20) !== 0;
    const checksum = (descriptor & 0x04) !== 0;
    const dictionaryFlag = descriptor & 0x03;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes =
      contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    const remainingHeaderBytes =
      (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < remainingHeaderBytes) {
      return { frames, tornStart: start };
    }
    offset += remainingHeaderBytes;

    for (;;) {
      if (buffer.length - offset < 3) {
        return { frames, tornStart: start };
      }
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 0x03;
      const blockSize = blockHeader >>> 3;
      if (blockType === 0x03) {
        throw new Error(
          `Corrupt Zstandard session log: reserved block type at byte ${offset - 3}`,
        );
      }
      const payloadBytes = blockType === 0x01 ? 1 : blockSize;
      if (buffer.length - offset < payloadBytes) {
        return { frames, tornStart: start };
      }
      offset += payloadBytes;
      if (lastBlock) {
        break;
      }
    }

    if (checksum) {
      if (buffer.length - offset < 4) {
        return { frames, tornStart: start };
      }
      offset += 4;
    }
    frames.push({ start, end: offset });
  }

  return { frames };
}

function decompressCompleteZstdRange(
  source: Buffer,
  frames: readonly ZstdFrameRange[],
): Buffer {
  if (frames.length === 0) {
    return Buffer.alloc(0);
  }
  // Node's `zlib.zstdDecompressSync` stops after the first Zstd frame when given a
  // concatenated stream, so we MUST decode each scanned frame individually!
  const hasNativeZstd = typeof zlib.zstdDecompressSync === "function";
  const decodedChunks: Uint8Array[] = [];
  for (const frame of frames) {
    const rawFrame = source.subarray(frame.start, frame.end);
    if (hasNativeZstd) {
      decodedChunks.push(zlib.zstdDecompressSync(rawFrame));
    } else {
      decodedChunks.push(decompress(new Uint8Array(rawFrame)));
    }
  }
  return Buffer.concat(decodedChunks);
}

function tryRecoverTornZstdPrefix(tornSlice: Buffer): string {
  if (tornSlice.length === 0 || typeof zlib.zstdDecompressSync !== "function") {
    return "";
  }
  try {
    const zstdFlushConst = (zlib.constants as Record<string, number>)["ZSTD_e_flush"];
    const partial = zlib.zstdDecompressSync(
      tornSlice,
      zstdFlushConst !== undefined ? { finishFlush: zstdFlushConst } : undefined,
    );
    const text = partial.toString("utf8");
    const lastNl = text.lastIndexOf("\n");
    return lastNl >= 0 ? text.slice(0, lastNl + 1) : "";
  } catch {
    return "";
  }
}

function decompressDshZstdBuffer(
  compressedBuf: Buffer,
  summarySampleOnly: boolean,
): { text: string; isPartialSample: boolean; sampledRatio: number } {
  const { frames, tornStart } = scanZstdFrames(compressedBuf);

  if (frames.length === 0) {
    if (tornStart !== undefined) {
      const recovered = tryRecoverTornZstdPrefix(compressedBuf.subarray(tornStart));
      if (recovered.trim().length > 0) {
        return { text: recovered, isPartialSample: false, sampledRatio: 1 };
      }
    }
    throw new Error("Empty or incomplete Zstandard session log");
  }

  // Fast O(1) head+tail frame sampling when building list summaries over multi-MB compressed logs
  if (summarySampleOnly && frames.length > 24 && compressedBuf.length > 512 * 1024) {
    const headFrames = frames.slice(0, 12);
    const tailFrames = frames.slice(-8);
    const headBuf = decompressCompleteZstdRange(compressedBuf, headFrames);
    const tailBuf = decompressCompleteZstdRange(compressedBuf, tailFrames);
    const sampledBytes =
      (headFrames[headFrames.length - 1]!.end - headFrames[0]!.start) +
      (tailFrames[tailFrames.length - 1]!.end - tailFrames[0]!.start);
    return {
      text: `${headBuf.toString("utf8")}\n${tailBuf.toString("utf8")}`,
      isPartialSample: true,
      sampledRatio: Math.min(1, sampledBytes / compressedBuf.length),
    };
  }

  const mainText = decompressCompleteZstdRange(compressedBuf, frames).toString("utf8");
  if (tornStart !== undefined && !summarySampleOnly) {
    const recoveredTail = tryRecoverTornZstdPrefix(compressedBuf.subarray(tornStart));
    if (recoveredTail) {
      const joiner = mainText.endsWith("\n") ? "" : "\n";
      return {
        text: `${mainText}${joiner}${recoveredTail}`,
        isPartialSample: false,
        sampledRatio: 1,
      };
    }
  }

  return { text: mainText, isPartialSample: false, sampledRatio: 1 };
}

function extractDshToolCalls(
  rec: JsonRecord,
  includeDetails: boolean,
  seenCallIds?: Set<string>,
): DiscoveredToolCallSummary[] {
  const calls: DiscoveredToolCallSummary[] = [];
  const rawList =
    (Array.isArray(rec.tool_calls) ? rec.tool_calls : undefined) ??
    (Array.isArray(rec.toolCalls) ? rec.toolCalls : undefined);

  if (rawList) {
    for (const item of rawList) {
      if (!isJsonRecord(item)) {
        continue;
      }
      const callId = asNonEmptyString(item.id) ?? asNonEmptyString(item.callId);
      if (callId && seenCallIds) {
        if (seenCallIds.has(callId)) continue;
        seenCallIds.add(callId);
      }
      if (isJsonRecord(item.function)) {
        const fnName = asNonEmptyString(item.function.name) ?? "tool";
        calls.push(
          includeDetails
            ? summarizeToolCall(fnName, item.function.arguments)
            : { name: fnName, summary: fnName },
        );
      } else {
        const name =
          asNonEmptyString(item.name) ?? asNonEmptyString(item.tool) ?? "tool";
        calls.push(
          includeDetails
            ? summarizeToolCall(
                name,
                item.input ?? item.arguments ?? item.args ?? item.summary,
              )
            : { name, summary: name },
        );
      }
    }
  }

  if (Array.isArray(rec.content)) {
    for (const block of rec.content) {
      if (!isJsonRecord(block)) {
        continue;
      }
      const bType = asNonEmptyString(block.type);
      // Real DSH uses `type: "tool-call"` with JSON `arguments`; legacy/Claude uses `tool_use` with `input`
      if (bType === "tool-call" || bType === "tool_use") {
        const callId = asNonEmptyString(block.id) ?? asNonEmptyString(block.callId);
        if (callId && seenCallIds) {
          if (seenCallIds.has(callId)) continue;
          seenCallIds.add(callId);
        }
        const name = asNonEmptyString(block.name) ?? "tool";
        calls.push(
          includeDetails
            ? summarizeToolCall(name, block.arguments ?? block.input)
            : { name, summary: name },
        );
      }
    }
  }

  return calls;
}

function extractDshTextAndThinking(
  rec: JsonRecord,
  includeDetails: boolean,
): {
  text: string;
  thinking: string;
  hasReasoning: boolean;
} {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const attachmentFallbackParts: string[] = [];
  let hasReasoning = false;

  const directReasoning =
    asNonEmptyString(rec.reasoning_content) ??
    asNonEmptyString(rec.reasoningContent) ??
    asNonEmptyString(rec.thinking);
  if (directReasoning) {
    hasReasoning = true;
    if (includeDetails) {
      thinkingParts.push(directReasoning);
    }
  }

  if (typeof rec.content === "string" && rec.content.trim().length > 0) {
    textParts.push(rec.content.trim());
  } else if (Array.isArray(rec.content)) {
    for (const block of rec.content) {
      if (!isJsonRecord(block)) {
        continue;
      }
      const bType = asNonEmptyString(block.type);
      if (bType === "text" || bType === "input_text" || bType === "output_text" || !bType) {
        const t = asNonEmptyString(block.text) ?? asNonEmptyString(block.content);
        if (t) {
          textParts.push(t);
        }
      } else if (bType === "thinking" || bType === "reasoning") {
        const th = asNonEmptyString(block.thinking) ?? asNonEmptyString(block.text);
        if (th) {
          hasReasoning = true;
          if (includeDetails) {
            thinkingParts.push(th);
          }
        }
      } else if (bType === "file" || bType === "image") {
        const att = isJsonRecord(block.attachment) ? block.attachment : undefined;
        const attName =
          asNonEmptyString(att?.name) ??
          asNonEmptyString(att?.attachmentId) ??
          bType;
        attachmentFallbackParts.push(`[${bType}: ${attName}]`);
      }
    }
  } else {
    const fallbackText = asNonEmptyString(rec.text) ?? asNonEmptyString(rec.message);
    if (fallbackText) {
      textParts.push(fallbackText);
    }
  }

  const joinedText =
    textParts.length > 0
      ? textParts.join("\n").trim()
      : attachmentFallbackParts.join(" ").trim();

  return {
    text: joinedText,
    thinking: thinkingParts.join("\n").trim(),
    hasReasoning,
  };
}

function isSyntheticDshUserInjection(msgObj: JsonRecord): boolean {
  if (!isJsonRecord(msgObj.source)) {
    return false;
  }
  const kind = asNonEmptyString(msgObj.source.kind);
  if (kind && SYNTHETIC_DSH_USER_SOURCE_KINDS.has(kind)) {
    return true;
  }
  const form = asNonEmptyString(msgObj.source.form);
  if (form && SYNTHETIC_DSH_CONTEXT_FORMS.has(form)) {
    return true;
  }
  return false;
}

function isSubagentDshHeader(rec: JsonRecord): boolean {
  if (asNonEmptyString(rec.origin) === "subagent") {
    return true;
  }
  const depth = rec.delegationDepth;
  return typeof depth === "number" && Number.isFinite(depth) && depth > 0;
}

function extractDshSessionCore(
  records: JsonRecord[],
  filePath: string,
  fallbackCreatedAt: string,
  fallbackUpdatedAt: string,
  includeDetails: boolean,
  projCache?: ReadonlyMap<string, DshProjCacheEntry>,
) {
  const cleanFilePath = stripWinLongFsPrefix(filePath);
  let rawSessionId = deriveFallbackDshSessionId(cleanFilePath);
  let workspacePath = "";
  let gitBranch: string | undefined;
  let model: string | undefined;
  let explicitTitle: string | undefined;
  let sessionCreatedAt = fallbackCreatedAt;
  let latestEventAt: string | undefined;
  let isSubagent = false;

  const messages: DiscoveredMessage[] = [];
  const seenToolCallIds = new Set<string>();

  for (let idx = 0; idx < records.length; idx += 1) {
    const rec = records[idx];
    if (!rec) {
      continue;
    }

    const recType = asNonEmptyString(rec.type);
    const dataObj = isJsonRecord(rec.data)
      ? rec.data
      : isJsonRecord(rec.payload)
        ? rec.payload
        : undefined;

    if (rec.time !== undefined || rec.timestamp !== undefined || rec.created_at !== undefined) {
      latestEventAt = parseTimestampToIso(
        rec.time ?? rec.timestamp ?? rec.created_at,
        latestEventAt ?? fallbackUpdatedAt,
      );
    }

    const sId =
      asNonEmptyString(rec.sessionId) ??
      asNonEmptyString(rec.session_id);
    if (sId) {
      rawSessionId = sId;
    }

    const cwdCandidate =
      asNonEmptyString(rec.cwd) ??
      asNonEmptyString(rec.workspacePath) ??
      asNonEmptyString(rec.workdir) ??
      asNonEmptyString(rec.directory);
    if (cwdCandidate && !workspacePath) {
      workspacePath = cwdCandidate;
    }

    const branchCandidate =
      asNonEmptyString(rec.gitBranch) ??
      asNonEmptyString(rec.git_branch) ??
      asNonEmptyString(rec.branch) ??
      (isJsonRecord(rec.git) ? asNonEmptyString(rec.git.branch) : undefined);
    if (branchCandidate && !gitBranch) {
      gitBranch = branchCandidate;
    }

    const modelCandidate = asNonEmptyString(rec.model);
    if (modelCandidate) {
      model = modelCandidate;
    }

    // 1. Canonical DSH `SessionHeader` (`type: "session"`) & legacy header records
    if (
      recType === "session" ||
      recType === "session_meta" ||
      recType === "session_start" ||
      recType === "meta" ||
      recType === "init"
    ) {
      if (recType === "session" && isSubagentDshHeader(rec)) {
        isSubagent = true;
      }
      const metaId =
        asNonEmptyString(rec.id) ??
        asNonEmptyString(rec.sessionId) ??
        asNonEmptyString(rec.session_id);
      if (metaId) {
        rawSessionId = metaId;
      }
      if (rec.createdAt !== undefined || rec.created_at !== undefined) {
        sessionCreatedAt = parseTimestampToIso(
          rec.createdAt ?? rec.created_at,
          sessionCreatedAt,
        );
      }
      const metaTitle = asNonEmptyString(rec.title) ?? asNonEmptyString(rec.topic);
      if (metaTitle) {
        explicitTitle = metaTitle;
      }
      if (dataObj) {
        if (isSubagentDshHeader(dataObj)) {
          isSubagent = true;
        }
        rawSessionId =
          asNonEmptyString(dataObj.id) ??
          asNonEmptyString(dataObj.sessionId) ??
          rawSessionId;
        workspacePath =
          workspacePath ||
          asNonEmptyString(dataObj.cwd) ||
          asNonEmptyString(dataObj.workdir) ||
          "";
        gitBranch =
          gitBranch ??
          asNonEmptyString(dataObj.gitBranch) ??
          (isJsonRecord(dataObj.git) ? asNonEmptyString(dataObj.git.branch) : undefined);
        model = model ?? asNonEmptyString(dataObj.model);
        explicitTitle = explicitTitle ?? asNonEmptyString(dataObj.title);
      }
      continue;
    }

    // 2. Log-only DSH `session/title` event (last-wins)
    if (recType === "session/title") {
      const nextTitle =
        asNonEmptyString(dataObj?.title) ?? asNonEmptyString(rec.title);
      if (nextTitle) {
        explicitTitle = nextTitle;
      }
      continue;
    }

    // 3. Log-only DSH model/route metadata (`request/context`, `model/selection`, `request/header`)
    if (recType === "request/context" || recType === "model/selection") {
      const routeModel = asNonEmptyString(dataObj?.model);
      if (routeModel) {
        model = routeModel;
      }
      continue;
    }
    if (recType === "request/header" && dataObj && isJsonRecord(dataObj.header)) {
      const cfg = isJsonRecord(dataObj.header.config)
        ? dataObj.header.config
        : undefined;
      const hdrModel = asNonEmptyString(cfg?.model);
      if (hdrModel) {
        model = hdrModel;
      }
      continue;
    }

    // 4. Standalone `tool/call` event (deduplicated against `assistant/message` `tool-call` blocks by `callId`)
    if (recType === "tool/call" && dataObj) {
      const callId = asNonEmptyString(dataObj.callId) ?? asNonEmptyString(dataObj.id);
      if (callId && seenToolCallIds.has(callId)) {
        continue;
      }
      if (callId) {
        seenToolCallIds.add(callId);
      }
      const toolName = asNonEmptyString(dataObj.name) ?? "tool";
      const toolSummary = includeDetails
        ? summarizeToolCall(toolName, dataObj.arguments ?? dataObj.input)
        : { name: toolName, summary: toolName };
      const timestamp = parseTimestampToIso(
        rec.time ?? rec.timestamp,
        latestEventAt ?? fallbackUpdatedAt,
      );
      messages.push({
        id: callId ?? `${rawSessionId}-tc-${idx + 1}`,
        role: "assistant",
        content: "",
        timestamp,
        toolCalls: [toolSummary],
      });
      continue;
    }

    // 5. Surface message events:
    //    - DSH `user/message`: `rec.data` is `UserMessage` (`{ id, role: 'user', content, source }`)
    //    - DSH `assistant/message`: `rec.data` is `{ turn, step, message: AssistantMessage, stream, usage }`
    //    - Legacy/flat records: `rec.message`, `rec.payload`, or `rec`
    const sourceObj = isJsonRecord(rec.message)
      ? rec.message
      : dataObj && isJsonRecord(dataObj.message)
        ? dataObj.message
        : (dataObj ?? rec);

    if (isJsonRecord(sourceObj.source)) {
      const msgSourceModel = asNonEmptyString(sourceObj.source.model);
      if (msgSourceModel) {
        model = msgSourceModel;
      }
    }

    const rawRole =
      asNonEmptyString(sourceObj.role) ??
      (recType === "user" || recType === "user_message" || recType === "user/message"
        ? "user"
        : recType === "assistant" ||
            recType === "assistant_message" ||
            recType === "assistant/message"
          ? "assistant"
          : undefined);

    if (rawRole !== "user" && rawRole !== "assistant" && rawRole !== "system") {
      continue;
    }

    if (rawRole === "user" && isSyntheticDshUserInjection(sourceObj)) {
      continue;
    }

    const { text, thinking, hasReasoning } = extractDshTextAndThinking(
      sourceObj,
      includeDetails,
    );
    const toolCalls = extractDshToolCalls(sourceObj, includeDetails, seenToolCallIds);

    const finalContent = text;
    if (!finalContent && !thinking && !hasReasoning && toolCalls.length === 0) {
      continue;
    }

    const timestamp = parseTimestampToIso(
      rec.time ?? rec.timestamp ?? rec.created_at ?? dataObj?.time ?? sourceObj.timestamp,
      latestEventAt ?? fallbackUpdatedAt,
    );
    const thinkingSummary = includeDetails
      ? summarizeThinking(thinking)
      : hasReasoning
        ? "reasoning"
        : undefined;
    const msgId =
      asNonEmptyString(sourceObj.id) ??
      asNonEmptyString(rec.id) ??
      (typeof rec.seq === "number" ? `${rawSessionId}-seq-${rec.seq}` : undefined) ??
      `${rawSessionId}-ev-${idx + 1}`;

    messages.push({
      id: msgId,
      role: rawRole,
      content: finalContent,
      timestamp,
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    });
  }

  // Enrich missing metadata from `~/.dsh/storages/session_projcache` when available
  const cachedProj = projCache?.get(rawSessionId);
  if (cachedProj) {
    if (!explicitTitle && cachedProj.title) {
      explicitTitle = cachedProj.title;
    }
    if (!workspacePath && cachedProj.cwd) {
      workspacePath = cachedProj.cwd;
    }
    if (!latestEventAt && cachedProj.updatedAtIso) {
      latestEventAt = cachedProj.updatedAtIso;
    }
  }

  if (!workspacePath) {
    const parentDir = path.dirname(cleanFilePath);
    const grandParentName = path.basename(path.dirname(parentDir));
    const parentName = path.basename(parentDir);
    workspacePath =
      decodeDshProjectDirFallback(grandParentName) ||
      decodeDshProjectDirFallback(parentName) ||
      "/unknown-workspace";
  }

  return {
    engine: "dsh" as const,
    isSubagent,
    rawSessionId,
    explicitTitle,
    workspacePath,
    sourcePath: cleanFilePath,
    messages,
    fallbackCreatedAt: sessionCreatedAt,
    fallbackUpdatedAt: latestEventAt ?? fallbackUpdatedAt,
    gitBranch,
    model,
  };
}

function buildDshRecordsFromJsonDoc(doc: JsonRecord): JsonRecord[] {
  const rawEvents = Array.isArray(doc.messages)
    ? doc.messages
    : Array.isArray(doc.events)
      ? doc.events
      : [];
  const metaHeader: JsonRecord = {
    type: "session_meta",
    id: doc.id ?? doc.sessionId,
    cwd: doc.cwd ?? doc.workspacePath ?? doc.workdir,
    gitBranch: doc.gitBranch ?? doc.branch,
    model: doc.model,
    title: doc.title,
  };
  const eventRecords: JsonRecord[] = [metaHeader];
  for (const item of rawEvents) {
    if (isJsonRecord(item)) {
      eventRecords.push(item);
    }
  }
  return eventRecords;
}

function sqlCellString(val: SQLOutputValue | undefined): string | undefined {
  if (typeof val === "string" && val.trim().length > 0) {
    return val.trim();
  }
  if (typeof val === "number" || typeof val === "bigint") {
    return String(val);
  }
  return undefined;
}

function extractSessionsFromDshSqlite(
  db: DatabaseSync,
  dbPath: string,
  fallbackIso: string,
  targetRawId?: string,
  projCache?: ReadonlyMap<string, DshProjCacheEntry>,
): DiscoveredSessionDetail[] {
  const tableRows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as SqlRow[];
  const tableNames = new Set(
    tableRows
      .map((r) => sqlCellString(r.name))
      .filter((name): name is string => Boolean(name)),
  );

  const sessionTable = [
    "sessions",
    "session",
    "dsh_sessions",
    "persisted_sessions",
  ].find((t) => tableNames.has(t));
  if (!sessionTable) {
    return [];
  }

  const msgTable = [
    "events",
    "session_events",
    "messages",
    "message",
    "dsh_events",
    "dsh_messages",
  ].find((t) => tableNames.has(t));

  const sRows = db.prepare(`SELECT * FROM "${sessionTable}"`).all() as SqlRow[];
  const filteredSRows = targetRawId
    ? sRows.filter(
        (r) => (sqlCellString(r.id) ?? sqlCellString(r.session_id)) === targetRawId,
      )
    : sRows;

  if (filteredSRows.length === 0) {
    return [];
  }

  const mRows = msgTable
    ? (db.prepare(`SELECT * FROM "${msgTable}"`).all() as SqlRow[])
    : [];

  const msgsBySession = new Map<string, SqlRow[]>();
  for (const m of mRows) {
    const sid = sqlCellString(m.session_id) ?? sqlCellString(m.sessionId);
    if (!sid || (targetRawId && sid !== targetRawId)) {
      continue;
    }
    const list = msgsBySession.get(sid);
    if (list) {
      list.push(m);
    } else {
      msgsBySession.set(sid, [m]);
    }
  }

  const results: DiscoveredSessionDetail[] = [];

  for (const sRow of filteredSRows) {
    const rawSessionId = sqlCellString(sRow.id) ?? sqlCellString(sRow.session_id);
    if (!rawSessionId) {
      continue;
    }

    const rowOrigin = sqlCellString(sRow.origin);
    const rowDepthRaw = sRow.delegation_depth ?? sRow.delegationDepth;
    const rowDepth =
      typeof rowDepthRaw === "number" || typeof rowDepthRaw === "bigint"
        ? Number(rowDepthRaw)
        : 0;
    if (!targetRawId && (rowOrigin === "subagent" || rowDepth > 0)) {
      continue;
    }

    let parsedData: JsonRecord | undefined;
    const rawDataStr =
      sqlCellString(sRow.data) ??
      sqlCellString(sRow.payload) ??
      sqlCellString(sRow.header);
    if (rawDataStr && rawDataStr.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(rawDataStr);
        if (isJsonRecord(parsed)) {
          parsedData = parsed;
        }
      } catch {
        // Ignore invalid JSON column
      }
    }

    if (!targetRawId && parsedData && isSubagentDshHeader(parsedData)) {
      continue;
    }

    const workspacePath =
      sqlCellString(sRow.cwd) ??
      sqlCellString(sRow.workdir) ??
      sqlCellString(sRow.workspace_path) ??
      asNonEmptyString(parsedData?.cwd) ??
      "";
    const explicitTitle =
      sqlCellString(sRow.title) ?? asNonEmptyString(parsedData?.title);
    const gitBranch =
      sqlCellString(sRow.git_branch) ??
      sqlCellString(sRow.branch) ??
      asNonEmptyString(parsedData?.gitBranch);
    const model =
      sqlCellString(sRow.model) ?? asNonEmptyString(parsedData?.model);
    const createdIso = parseTimestampToIso(
      sRow.createdAt ??
        sRow.created_at ??
        sRow.time_created ??
        parsedData?.createdAt,
      fallbackIso,
    );
    const updatedIso = parseTimestampToIso(
      sRow.updatedAt ?? sRow.updated_at ?? sRow.time_updated,
      createdIso,
    );

    const eventRecords: JsonRecord[] = [];
    if (parsedData && Array.isArray(parsedData.messages)) {
      for (const item of parsedData.messages) {
        if (isJsonRecord(item)) {
          eventRecords.push(item);
        }
      }
    }

    const childRows = msgsBySession.get(rawSessionId) ?? [];
    for (const cRow of childRows) {
      const rowType = sqlCellString(cRow.type);
      const rowTime = cRow.time ?? cRow.created_at ?? cRow.timestamp;
      const rowSeq =
        typeof cRow.seq === "number" || typeof cRow.seq === "bigint"
          ? Number(cRow.seq)
          : undefined;
      const cPayloadStr = sqlCellString(cRow.data) ?? sqlCellString(cRow.payload);

      if (cPayloadStr && cPayloadStr.startsWith("{")) {
        try {
          const cObj: unknown = JSON.parse(cPayloadStr);
          if (isJsonRecord(cObj)) {
            // Preserve outer `SessionEvent` envelope (`type`, `seq`, `time`) from `dsh-session-persistence-sqlite`
            if (rowType && cObj.type === undefined) {
              eventRecords.push({
                type: rowType,
                ...(rowSeq !== undefined ? { seq: rowSeq } : {}),
                ...(rowTime !== undefined ? { time: rowTime } : {}),
                data: cObj,
              });
            } else {
              eventRecords.push({
                ...(rowTime !== undefined && cObj.time === undefined && cObj.timestamp === undefined
                  ? { time: rowTime }
                  : {}),
                ...cObj,
              });
            }
            continue;
          }
        } catch {
          // Fall through to flat columns
        }
      }
      eventRecords.push({
        id: sqlCellString(cRow.id),
        role: sqlCellString(cRow.role) ?? rowType,
        content: sqlCellString(cRow.content) ?? sqlCellString(cRow.text),
        reasoning_content:
          sqlCellString(cRow.reasoning_content) ?? sqlCellString(cRow.thinking),
        timestamp: rowTime,
      });
    }

    const header: JsonRecord = {
      type: "session_meta",
      id: rawSessionId,
      cwd: workspacePath || undefined,
      gitBranch,
      model,
      title: explicitTitle,
    };
    const core = extractDshSessionCore(
      [header, ...eventRecords],
      dbPath,
      createdIso,
      updatedIso,
      Boolean(targetRawId),
      projCache,
    );
    if (!targetRawId && core.isSubagent) {
      continue;
    }
    const detail = finalizeDiscoveredSession(core);
    if (detail) {
      results.push(detail);
    }
  }

  return results;
}

function parseDshProjCacheRecord(raw: unknown): DshProjCacheEntry | null {
  if (!isJsonRecord(raw)) {
    return null;
  }
  const rec = isJsonRecord(raw.record) ? raw.record : raw;
  const identity = isJsonRecord(rec.identity) ? rec.identity : undefined;
  const rows = isJsonRecord(rec.rows) ? rec.rows : undefined;
  if (!identity && !rows) {
    return null;
  }

  const titleRow = rows && isJsonRecord(rows.title) ? rows.title : undefined;
  const title = asNonEmptyString(titleRow?.val);
  const cwd = asNonEmptyString(identity?.cwd);
  const createdMs = identity?.createdAt;
  const createdAtIso =
    typeof createdMs === "number" && createdMs > 0
      ? new Date(createdMs).toISOString()
      : undefined;

  let maxUpdatedMs =
    typeof createdMs === "number" && createdMs > 0 ? createdMs : 0;
  const timeCtx =
    rows && isJsonRecord(rows.timeContext) && isJsonRecord(rows.timeContext.val)
      ? rows.timeContext.val
      : undefined;
  const listMeta =
    rows &&
    isJsonRecord(rows.sessionListMetadata) &&
    isJsonRecord(rows.sessionListMetadata.val)
      ? rows.sessionListMetadata.val
      : undefined;

  for (const cand of [timeCtx?.lastMessageTime, listMeta?.lastPromptAt]) {
    if (typeof cand === "number" && Number.isFinite(cand) && cand > maxUpdatedMs) {
      maxUpdatedMs = cand;
    }
  }

  return {
    ...(title ? { title } : {}),
    ...(cwd ? { cwd } : {}),
    ...(createdAtIso ? { createdAtIso } : {}),
    ...(maxUpdatedMs > 0 ? { updatedAtIso: new Date(maxUpdatedMs).toISOString() } : {}),
  };
}

/**
 * Loads best-effort metadata hints (`title`, `cwd`, `lastMessageTime`) from
 * `~/.dsh/storages/session_projcache/sessions/*.json` and legacy `session_projcache.json`.
 */
async function loadDshProjCacheMap(baseRoot: string): Promise<Map<string, DshProjCacheEntry>> {
  const out = new Map<string, DshProjCacheEntry>();
  const legacyFile = path.join(baseRoot, "storages", "session_projcache.json");
  try {
    if (await isRegularFile(toWinLongFsPath(legacyFile))) {
      const rawText = await fsp.readFile(toWinLongFsPath(legacyFile), "utf8");
      const doc: unknown = JSON.parse(rawText);
      if (
        isJsonRecord(doc) &&
        isJsonRecord(doc.tables) &&
        isJsonRecord(doc.tables.sessions)
      ) {
        for (const [sid, val] of Object.entries(doc.tables.sessions)) {
          const parsed = parseDshProjCacheRecord(val);
          if (parsed) {
            out.set(sid, parsed);
          }
        }
      }
    }
  } catch {
    // Ignore malformed legacy projcache
  }

  const perRecordDir = path.join(baseRoot, "storages", "session_projcache", "sessions");
  try {
    const fsDir = toWinLongFsPath(perRecordDir);
    if (await isDirectory(fsDir)) {
      const entries = await fsp.readdir(fsDir, { withFileTypes: true });
      await runWithConcurrency(entries, 16, async (entry) => {
        if (!entry.isFile() || !entry.name.endsWith(".json")) {
          return;
        }
        try {
          const rawText = await fsp.readFile(path.join(fsDir, entry.name), "utf8");
          const parsed = parseDshProjCacheRecord(JSON.parse(rawText));
          if (parsed) {
            const rawKey = entry.name.slice(0, -".json".length);
            out.set(decodeDshSegment(rawKey), parsed);
            out.set(rawKey, parsed);
          }
        } catch {
          // Ignore individual unreadable cache entries
        }
      });
    }
  } catch {
    // Ignore missing projcache directory
  }

  return out;
}

function resolvePatchTargetForBaseRoot(rawTarget: string, baseRoot: string): string {
  const wslInfo = parseWslUncRoot(baseRoot);
  if (wslInfo) {
    const ownerHome =
      path.basename(baseRoot).toLowerCase() === ".dsh"
        ? path.dirname(baseRoot)
        : wslInfo.uncRoot;
    if (rawTarget === "~" || rawTarget.startsWith("~/") || rawTarget.startsWith("~\\")) {
      return expandHomeTilde(rawTarget, ownerHome);
    }
    if (rawTarget.startsWith("/")) {
      return normalizeSessionWorkspacePath(rawTarget, baseRoot);
    }
  }
  return path.resolve(expandHomeTilde(rawTarget));
}

/**
 * Discovers any custom static `root:` / `path:` configured for `dsh-session-persistence-*`
 * inside `<baseRoot>/profiles/<name>/cordis.patch.yml`.
 */
async function discoverCustomPatchRoots(baseRoot: string): Promise<{
  extraSessionDirs: string[];
  extraSqliteFiles: string[];
}> {
  const extraSessionDirs: string[] = [];
  const extraSqliteFiles: string[] = [];
  const profilesDir = path.join(baseRoot, "profiles");
  try {
    if (!(await isDirectory(profilesDir))) {
      return { extraSessionDirs, extraSqliteFiles };
    }
    const profileEntries = await fsp.readdir(profilesDir, { withFileTypes: true });
    for (const pEntry of profileEntries) {
      if (!pEntry.isDirectory()) continue;
      for (const patchName of ["cordis.patch.yml", "cordis.patch.yaml"]) {
        const patchFile = path.join(profilesDir, pEntry.name, patchName);
        if (!(await isRegularFile(patchFile))) continue;
        const text = await fsp.readFile(patchFile, "utf8");
        if (!text.includes("session-persistence")) continue;

        const jsonlBlockMatch =
          /dsh-session-persistence-jsonl['"]?[\s\S]{0,240}?\broot\s*:\s*([^\r\n#]+)/.exec(
            text,
          );
        const rawRoot = jsonlBlockMatch?.[1]?.trim().replace(/^['"]|['"]$/g, "");
        if (rawRoot && !rawRoot.startsWith("!!js") && !rawRoot.startsWith("!js")) {
          extraSessionDirs.push(resolvePatchTargetForBaseRoot(rawRoot, baseRoot));
        }

        const sqliteBlockMatch =
          /dsh-session-persistence-sqlite['"]?[\s\S]{0,240}?\bpath\s*:\s*([^\r\n#]+)/.exec(
            text,
          );
        const rawDb = sqliteBlockMatch?.[1]?.trim().replace(/^['"]|['"]$/g, "");
        if (
          rawDb &&
          rawDb !== ":memory:" &&
          !rawDb.startsWith("!!js") &&
          !rawDb.startsWith("!js")
        ) {
          extraSqliteFiles.push(resolvePatchTargetForBaseRoot(rawDb, baseRoot));
        }
      }
    }
  } catch {
    // Best-effort config inspection
  }
  return { extraSessionDirs, extraSqliteFiles };
}

/**
 * Walks DSH session directories (long-path safe on Windows) and selects only the highest
 * generation artifact (`session.v4.jsonl.zstd` > `session.v3` > ... > `session.jsonl`)
 * per session directory while preserving standalone `.jsonl` / `.zstd` / `.zst` / `.json` logs.
 */
async function collectDshSessionFiles(
  rootDir: string,
  ignoreDshRootInternals: boolean,
  maxDepth = 5,
): Promise<string[]> {
  const standaloneFiles: string[] = [];
  const highestGenByDir = new Map<
    string,
    { version: number; preferScore: number; filePath: string }
  >();

  async function visit(currentCleanDir: string, depth: number): Promise<void> {
    if (depth > maxDepth) {
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(toWinLongFsPath(currentCleanDir), {
        withFileTypes: true,
      });
    } catch {
      return;
    }

    const childTasks: Promise<void>[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (depth >= maxDepth) continue;
        const lowerName = entry.name.toLowerCase();
        if (
          entry.name.startsWith(".") ||
          (ignoreDshRootInternals && depth === 0 && IGNORED_DSH_ROOT_SUBDIRS.has(lowerName)) ||
          lowerName === "node_modules" ||
          lowerName === "subagents" ||
          lowerName === "cache"
        ) {
          continue;
        }
        childTasks.push(visit(path.join(currentCleanDir, entry.name), depth + 1));
      } else if (entry.isFile() && isSupportedDshSessionFileName(entry.name)) {
        const cleanFullPath = path.join(currentCleanDir, entry.name);
        const genMatch = CANONICAL_DSH_GEN_RE.exec(entry.name);
        if (genMatch) {
          const version = genMatch[1] !== undefined ? Number(genMatch[1]) : 0;
          // If both plaintext and compressed exist for the same generation, prefer `.jsonl` for zero-decompress overhead
          const preferScore = entry.name.endsWith(".jsonl") ? 2 : 1;
          const prev = highestGenByDir.get(currentCleanDir);
          if (
            !prev ||
            version > prev.version ||
            (version === prev.version && preferScore > prev.preferScore)
          ) {
            highestGenByDir.set(currentCleanDir, {
              version,
              preferScore,
              filePath: cleanFullPath,
            });
          }
        } else {
          standaloneFiles.push(cleanFullPath);
        }
      }
    }

    if (childTasks.length > 0) {
      await Promise.all(childTasks);
    }
  }

  await visit(stripWinLongFsPrefix(rootDir), 0);

  // Exclude non-canonical sibling files inside canonical per-session directories
  const filteredStandalone = standaloneFiles.filter(
    (fp) => !highestGenByDir.has(path.dirname(fp)),
  );
  return [
    ...Array.from(highestGenByDir.values(), (v) => v.filePath),
    ...filteredStandalone,
  ];
}

async function parseDshCompressedOrJsonFile(
  filePath: string,
  includeDetails: boolean,
  projCache?: ReadonlyMap<string, DshProjCacheEntry>,
): Promise<{
  core: ReturnType<typeof extractDshSessionCore>;
  isPartialSample: boolean;
  sampledRatio: number;
} | null> {
  const fsPath = toWinLongFsPath(filePath);
  const { createdAt, updatedAt } = await safeStatDates(fsPath);
  let textContent: string;
  let isPartialSample = false;
  let sampledRatio = 1;

  if (isZstdPath(filePath)) {
    const compressedBuf = await fsp.readFile(fsPath);
    const decoded = decompressDshZstdBuffer(compressedBuf, !includeDetails);
    textContent = decoded.text;
    isPartialSample = decoded.isPartialSample;
    sampledRatio = decoded.sampledRatio;
  } else {
    textContent = await fsp.readFile(fsPath, "utf8");
  }

  const trimmed = textContent.trim();
  if (!trimmed) {
    return null;
  }

  const lower = filePath.toLowerCase();
  if (
    (lower.endsWith(".json") ||
      lower.endsWith(".json.zst") ||
      lower.endsWith(".json.zstd")) &&
    !trimmed.includes("\n{")
  ) {
    const doc: unknown = JSON.parse(trimmed);
    if (isJsonRecord(doc)) {
      return {
        core: extractDshSessionCore(
          buildDshRecordsFromJsonDoc(doc),
          filePath,
          createdAt,
          updatedAt,
          includeDetails,
          projCache,
        ),
        isPartialSample: false,
        sampledRatio: 1,
      };
    }
  }

  const records = parseJsonlRecords(textContent, true);
  return {
    core: extractDshSessionCore(
      records,
      filePath,
      createdAt,
      updatedAt,
      includeDetails,
      projCache,
    ),
    isPartialSample,
    sampledRatio,
  };
}

function inferDshBaseRootFromSource(cleanSource: string): string | null {
  let cursor = path.dirname(cleanSource);
  for (let depth = 0; depth < 6; depth += 1) {
    const base = path.basename(cursor).toLowerCase();
    if (base === ".dsh" || base === "dsh") {
      return cursor;
    }
    if (base === "sessions") {
      return path.dirname(cursor);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

export async function readDshSessionDetail(
  sourcePath: string,
  rawSessionId: string,
): Promise<DiscoveredSessionDetail | null> {
  const cleanSource = stripWinLongFsPrefix(sourcePath);
  const fsSource = toWinLongFsPath(cleanSource);
  const inferredBaseRoot = inferDshBaseRootFromSource(cleanSource);
  const projCache = inferredBaseRoot
    ? await loadDshProjCacheMap(inferredBaseRoot).catch(() => undefined)
    : undefined;

  if (cleanSource.endsWith(".db") || cleanSource.endsWith(".sqlite")) {
    if (!(await isRegularFile(fsSource))) {
      return null;
    }
    const { updatedAt } = await safeStatDates(fsSource);
    const rows = await withReadOnlySqlite(fsSource, (db) =>
      extractSessionsFromDshSqlite(db, cleanSource, updatedAt, rawSessionId, projCache),
    ).catch(() => []);
    return rows[0] ?? null;
  }

  if (cleanSource.toLowerCase().endsWith(".jsonl")) {
    const bounded = await readJsonlDetailBounded(fsSource);
    if (!bounded || bounded.records.length === 0) {
      return null;
    }
    return finalizeDiscoveredSession(
      extractDshSessionCore(
        bounded.records,
        cleanSource,
        bounded.createdAt,
        bounded.updatedAt,
        true,
        projCache,
      ),
    );
  }

  const parsed = await parseDshCompressedOrJsonFile(cleanSource, true, projCache).catch(
    () => null,
  );
  if (!parsed) {
    return null;
  }
  return finalizeDiscoveredSession(parsed.core);
}

export async function prepareDshScan(
  customRoot: string | undefined,
  fileCache: FileSummaryCache,
  sqliteCache: SqliteSummaryCache,
): Promise<EnginePreparedScan> {
  const primaryRoot = resolveDshStorageRoot(customRoot);

  if (
    (primaryRoot.endsWith(".db") || primaryRoot.endsWith(".sqlite")) &&
    (await isRegularFile(toWinLongFsPath(primaryRoot)))
  ) {
    return {
      engine: "dsh",
      storageRoot: primaryRoot,
      storageDetected: true,
      totalItems: 1,
      runScan: async (onItemDone) => {
        const sig = await computeSqliteSignature(toWinLongFsPath(primaryRoot));
        const cached = sig ? sqliteCache.get(primaryRoot) : undefined;
        if (cached && cached.signature === sig) {
          onItemDone(cached.summaries.length);
          return { summaries: cached.summaries, cacheHits: 1 };
        }
        const { updatedAt } = await safeStatDates(toWinLongFsPath(primaryRoot));
        const details = await withReadOnlySqlite(toWinLongFsPath(primaryRoot), (db) =>
          extractSessionsFromDshSqlite(db, primaryRoot, updatedAt),
        ).catch(() => []);
        const summaries = details.map((d) => toSessionSummary(d));
        if (sig) {
          sqliteCache.set(primaryRoot, { signature: sig, summaries });
        }
        onItemDone(summaries.length);
        return { summaries, cacheHits: 0 };
      },
    };
  }

  const baseRoots = resolveDshStorageRoots(customRoot);
  const existingBaseDirs: string[] = [];
  const existingSqliteFiles: string[] = [];
  const seenSqlite = new Set<string>();
  const sessionDirsToWalk: Array<{ dir: string; ignoreRootInternals: boolean }> = [];
  const seenWalkDirs = new Set<string>();
  let detectedStorageRoot: string | undefined;

  const normKey = (p: string): string =>
    process.platform === "win32" ? p.toLowerCase() : p;

  for (const baseRoot of baseRoots) {
    const sessionsSubdir = path.join(baseRoot, "sessions");
    const hasSessionsSubdir = await isDirectory(toWinLongFsPath(sessionsSubdir));
    const hasBaseDir = await isDirectory(toWinLongFsPath(baseRoot));

    if (hasBaseDir) {
      existingBaseDirs.push(baseRoot);
    }

    const sqliteCandidates = [
      path.join(baseRoot, "data.db"),
      path.join(baseRoot, "sessions.db"),
      path.join(sessionsSubdir, "sessions.db"),
    ];
    const patchExtras = customRoot
      ? { extraSessionDirs: [], extraSqliteFiles: [] }
      : await discoverCustomPatchRoots(baseRoot);

    for (const dbCand of [...sqliteCandidates, ...patchExtras.extraSqliteFiles]) {
      const k = normKey(dbCand);
      if (!seenSqlite.has(k) && (await isRegularFile(toWinLongFsPath(dbCand)))) {
        seenSqlite.add(k);
        existingSqliteFiles.push(dbCand);
        if (!detectedStorageRoot) {
          detectedStorageRoot = dbCand;
        }
      }
    }

    if (hasSessionsSubdir) {
      const k = normKey(sessionsSubdir);
      if (!seenWalkDirs.has(k)) {
        seenWalkDirs.add(k);
        sessionDirsToWalk.push({ dir: sessionsSubdir, ignoreRootInternals: false });
      }
      if (!detectedStorageRoot) {
        detectedStorageRoot = sessionsSubdir;
      }
    } else if (hasBaseDir) {
      const k = normKey(baseRoot);
      if (!seenWalkDirs.has(k)) {
        seenWalkDirs.add(k);
        sessionDirsToWalk.push({ dir: baseRoot, ignoreRootInternals: true });
      }
      if (!detectedStorageRoot) {
        detectedStorageRoot = baseRoot;
      }
    }

    for (const extraDir of patchExtras.extraSessionDirs) {
      const k = normKey(extraDir);
      if (!seenWalkDirs.has(k) && (await isDirectory(toWinLongFsPath(extraDir)))) {
        seenWalkDirs.add(k);
        sessionDirsToWalk.push({ dir: extraDir, ignoreRootInternals: false });
        if (!detectedStorageRoot) {
          detectedStorageRoot = extraDir;
        }
      }
    }
  }

  if (
    existingBaseDirs.length === 0 &&
    existingSqliteFiles.length === 0 &&
    sessionDirsToWalk.length === 0
  ) {
    return {
      engine: "dsh",
      storageRoot: path.join(primaryRoot, "sessions"),
      storageDetected: false,
      totalItems: 0,
      runScan: async () => ({ summaries: [], cacheHits: 0 }),
    };
  }

  const nestedLists = await Promise.all(
    sessionDirsToWalk.map(({ dir, ignoreRootInternals }) =>
      collectDshSessionFiles(dir, ignoreRootInternals, 5),
    ),
  );
  const candidateFiles = Array.from(new Set(nestedLists.flat()));
  const totalItems = candidateFiles.length + existingSqliteFiles.length;

  return {
    engine: "dsh",
    storageRoot: detectedStorageRoot ?? path.join(primaryRoot, "sessions"),
    storageDetected: true,
    totalItems,
    runScan: async (onItemDone) => {
      const sessionMap = new Map<string, DiscoveredSession>();
      let cacheHits = 0;
      const projCache = new Map<string, DshProjCacheEntry>();
      if (existingBaseDirs.length > 0) {
        const maps = await Promise.all(
          existingBaseDirs.map((dir) => loadDshProjCacheMap(dir)),
        );
        for (const m of maps) {
          for (const [k, v] of m) {
            if (!projCache.has(k)) {
              projCache.set(k, v);
            }
          }
        }
      }

      await runWithConcurrency(candidateFiles, 16, async (filePath) => {
        try {
          const fsPath = toWinLongFsPath(filePath);
          if (filePath.toLowerCase().endsWith(".jsonl")) {
            const { summary, fromCache } = await sampleJsonlFileSummary({
              filePath: fsPath,
              cache: fileCache,
              parseSummaryFromRecords: (records, _fp, createdAt, updatedAt) => {
                const core = extractDshSessionCore(
                  records,
                  filePath,
                  createdAt,
                  updatedAt,
                  false,
                  projCache,
                );
                if (core.isSubagent) {
                  return null;
                }
                return finalizeSessionSummary(core);
              },
            });
            if (fromCache) cacheHits += 1;
            const normalizedSummary = summary
              ? { ...summary, sourcePath: stripWinLongFsPrefix(summary.sourcePath) }
              : null;
            if (
              normalizedSummary &&
              !sessionMap.has(normalizedSummary.rawSessionId)
            ) {
              sessionMap.set(normalizedSummary.rawSessionId, normalizedSummary);
              onItemDone(1);
            } else {
              onItemDone(0);
            }
            return;
          }

          const stat = await fsp.stat(fsPath);
          const cached = fileCache.get(filePath);
          let summary: DiscoveredSession | null;
          if (
            cached &&
            cached.mtimeMs === stat.mtimeMs &&
            cached.size === stat.size
          ) {
            summary = cached.summary;
            cacheHits += 1;
          } else {
            const parsed = await parseDshCompressedOrJsonFile(
              filePath,
              false,
              projCache,
            );
            if (!parsed || parsed.core.isSubagent) {
              summary = null;
            } else {
              const rawSummary = finalizeSessionSummary(parsed.core);
              if (
                rawSummary &&
                parsed.isPartialSample &&
                parsed.sampledRatio > 0
              ) {
                summary = {
                  ...rawSummary,
                  messageCount: Math.max(
                    rawSummary.messageCount,
                    Math.round(rawSummary.messageCount / parsed.sampledRatio),
                  ),
                };
              } else {
                summary = rawSummary;
              }
            }
            fileCache.set(filePath, {
              mtimeMs: stat.mtimeMs,
              size: stat.size,
              summary,
            });
          }

          if (summary && !sessionMap.has(summary.rawSessionId)) {
            sessionMap.set(summary.rawSessionId, summary);
            onItemDone(1);
          } else {
            onItemDone(0);
          }
        } catch {
          onItemDone(0);
        }
      });

      for (const dbFilePath of existingSqliteFiles) {
        try {
          const fsDbPath = toWinLongFsPath(dbFilePath);
          const sig = await computeSqliteSignature(fsDbPath);
          const cached = sig ? sqliteCache.get(dbFilePath) : undefined;
          let dbSummaries: DiscoveredSession[];
          if (cached && cached.signature === sig) {
            dbSummaries = cached.summaries;
            cacheHits += 1;
          } else {
            const { updatedAt } = await safeStatDates(fsDbPath);
            const details = await withReadOnlySqlite(fsDbPath, (db) =>
              extractSessionsFromDshSqlite(
                db,
                dbFilePath,
                updatedAt,
                undefined,
                projCache,
              ),
            );
            dbSummaries = details.map((d) => toSessionSummary(d));
            if (sig) {
              sqliteCache.set(dbFilePath, {
                signature: sig,
                summaries: dbSummaries,
              });
            }
          }
          let added = 0;
          for (const s of dbSummaries) {
            if (!sessionMap.has(s.rawSessionId)) {
              sessionMap.set(s.rawSessionId, s);
              added += 1;
            }
          }
          onItemDone(added);
        } catch {
          onItemDone(0);
        }
      }

      return { summaries: Array.from(sessionMap.values()), cacheHits };
    },
  };
}

export async function scanDshSessions(customRoot?: string): Promise<EngineScanResult> {
  const prepared = await prepareDshScan(customRoot, new Map(), new Map());
  if (!prepared.storageDetected) {
    return {
      engine: "dsh",
      storageRoot: prepared.storageRoot,
      storageDetected: false,
      sessions: [],
    };
  }
  const { summaries } = await prepared.runScan(() => undefined);
  const details: DiscoveredSessionDetail[] = [];
  for (const s of summaries) {
    const detail = await readDshSessionDetail(s.sourcePath, s.rawSessionId);
    if (detail) {
      details.push(detail);
    }
  }
  return {
    engine: "dsh",
    storageRoot: prepared.storageRoot,
    storageDetected: true,
    sessions: details,
  };
}
