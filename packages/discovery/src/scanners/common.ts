import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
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

export interface WslHomeEntry {
  distro: string;
  uncRoot: string;
  posixHome: string;
  uncHome: string;
}

const IGNORED_WSL_DISTROS = new Set([
  "docker-desktop",
  "docker-desktop-data",
  "rancher-desktop",
  "rancher-desktop-data",
  "podman-machine-default",
]);

function parseConfiguredWslRootsEnv(): Array<{ distro: string; uncRoot: string }> {
  const raw = process.env.CYF_WSL_ROOTS?.trim();
  if (!raw) {
    return [];
  }
  const items: Array<{ distro: string; uncRoot: string }> = [];
  for (const token of raw.split(/[;|]/)) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx > 0) {
      const distro = trimmed.slice(0, eqIdx).trim();
      const rootDir = trimmed.slice(eqIdx + 1).trim();
      if (distro && rootDir) {
        items.push({ distro, uncRoot: path.resolve(rootDir) });
      }
    } else {
      const resolved = path.resolve(trimmed);
      items.push({ distro: path.basename(resolved) || "WSL", uncRoot: resolved });
    }
  }
  return items;
}

let cachedWslDiscovery: {
  cacheKey: string;
  expiresAt: number;
  entries: WslHomeEntry[];
} | null = null;

function enumerateHostWslDistroNames(): string[] {
  if (process.platform !== "win32") {
    return [];
  }
  const names: string[] = [];
  const seen = new Set<string>();
  const addName = (raw: string): void => {
    const cleaned = raw.replace(/\0/g, "").replace(/^\uFEFF/, "").trim();
    if (!cleaned) return;
    const lower = cleaned.toLowerCase();
    if (IGNORED_WSL_DISTROS.has(lower) || seen.has(lower)) return;
    seen.add(lower);
    names.push(cleaned);
  };

  // 1. Fast non-blocking Registry lookup (~20ms, never cold-boots stopped WSL VMs)
  try {
    const regOut = execFileSync(
      "reg.exe",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss",
        "/s",
        "/v",
        "DistributionName",
      ],
      { encoding: "utf8", timeout: 1500, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
    );
    for (const match of regOut.matchAll(/DistributionName\s+REG_SZ\s+([^\r\n]+)/gi)) {
      if (match[1]) addName(match[1]);
    }
  } catch {
    // Fall through to wsl.exe -l -q
  }

  // 2. Fallback to `wsl.exe --list --quiet` (UTF-16LE output on Windows)
  if (names.length === 0) {
    try {
      const wslOut = execFileSync("wsl.exe", ["--list", "--quiet"], {
        encoding: "utf16le",
        timeout: 2000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of wslOut.split(/\r?\n/)) {
        addName(line);
      }
    } catch {
      // WSL not installed or unavailable
    }
  }

  return names;
}

function collectHomesUnderWslRoot(distro: string, uncRoot: string): WslHomeEntry[] {
  const found: WslHomeEntry[] = [];
  const seenHomes = new Set<string>();

  const pushHome = (posixHome: string, uncHome: string): void => {
    const key = uncHome.toLowerCase();
    if (seenHomes.has(key)) return;
    seenHomes.add(key);
    found.push({ distro, uncRoot, posixHome, uncHome });
  };

  const homeParent = path.join(uncRoot, "home");
  try {
    const entries = fs.readdirSync(homeParent, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".") || entry.name === "lost+found") continue;
      const userUnc = path.join(homeParent, entry.name);
      try {
        if (fs.statSync(userUnc).isDirectory()) {
          pushHome(`/home/${entry.name}`, userUnc);
        }
      } catch {
        // Skip unreadable home directory
      }
    }
  } catch {
    // `/home` missing or inaccessible
  }

  // Also check `/root` when readable (e.g. root-default Debian/Alpine/Ubuntu WSL distros); gracefully ignore EPERM
  const rootUnc = path.join(uncRoot, "root");
  try {
    if (fs.statSync(rootUnc).isDirectory()) {
      fs.readdirSync(rootUnc);
      pushHome("/root", rootUnc);
    }
  } catch {
    // EPERM when default WSL user is non-root — expected and ignored
  }

  return found;
}

/**
 * Discovers user home directories inside installed WSL distributions on Windows
 * (or deterministic `CYF_WSL_ROOTS` overrides in tests/custom environments).
 */
export function discoverWslDistroHomes(): WslHomeEntry[] {
  if (process.env.CYF_DISABLE_WSL === "1") {
    return [];
  }
  const envRoots = parseConfiguredWslRootsEnv();
  const isAutomatedTest =
    process.env.VITEST === "true" || process.env.NODE_ENV === "test";
  if (envRoots.length === 0 && (process.platform !== "win32" || isAutomatedTest)) {
    return [];
  }

  const cacheKey = `${process.platform}|${process.env.CYF_WSL_ROOTS ?? ""}`;
  const now = Date.now();
  if (
    cachedWslDiscovery &&
    cachedWslDiscovery.cacheKey === cacheKey &&
    now < cachedWslDiscovery.expiresAt
  ) {
    return cachedWslDiscovery.entries;
  }

  const entries: WslHomeEntry[] = [];
  if (envRoots.length > 0) {
    for (const { distro, uncRoot } of envRoots) {
      try {
        if (fs.statSync(uncRoot).isDirectory()) {
          entries.push(...collectHomesUnderWslRoot(distro, uncRoot));
        }
      } catch {
        // Ignore missing override root
      }
    }
  } else {
    for (const distro of enumerateHostWslDistroNames()) {
      for (const prefix of [`\\\\wsl.localhost\\${distro}`, `\\\\wsl$\\${distro}`]) {
        try {
          if (fs.statSync(prefix).isDirectory()) {
            entries.push(...collectHomesUnderWslRoot(distro, prefix));
            break;
          }
        } catch {
          // Try next UNC prefix
        }
      }
    }
  }

  cachedWslDiscovery = {
    cacheKey,
    expiresAt: now + 30_000,
    entries,
  };
  return entries;
}

export function parseWslUncRoot(
  targetPath: string,
): { distro: string; uncRoot: string; posixSubpath: string } | null {
  if (!targetPath) {
    return null;
  }
  const clean = targetPath
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/, "");

  const uncMatch = /^(?:\\\\|\/\/)(wsl\.localhost|wsl\$)[\\/]([^\\/]+)(?:[\\/](.*))?$/i.exec(
    clean,
  );
  if (uncMatch && uncMatch[1] && uncMatch[2]) {
    const host = uncMatch[1];
    const distro = uncMatch[2];
    const rest = uncMatch[3] ?? "";
    return {
      distro,
      uncRoot: `\\\\${host}\\${distro}`,
      posixSubpath: `/${rest.replace(/\\/g, "/").replace(/^\/+/, "")}`,
    };
  }

  for (const { distro, uncRoot } of parseConfiguredWslRootsEnv()) {
    const normRoot = path.resolve(uncRoot);
    const normTarget = path.resolve(clean);
    const cmpRoot =
      process.platform === "win32" ? normRoot.toLowerCase() : normRoot;
    const cmpTarget =
      process.platform === "win32" ? normTarget.toLowerCase() : normTarget;
    if (cmpTarget === cmpRoot || cmpTarget.startsWith(cmpRoot + path.sep)) {
      const rel = normTarget.slice(normRoot.length).replace(/\\/g, "/");
      return {
        distro,
        uncRoot: normRoot,
        posixSubpath: rel.startsWith("/") ? rel : `/${rel}`,
      };
    }
  }
  return null;
}

/**
 * Normalizes `workspacePath` when a session originates inside WSL:
 * - `/mnt/<drive>/foo/bar` -> `<DRIVE>:/foo/bar`
 * - `/home/<user>/repo`    -> `\\wsl.localhost\<Distro>\home\<user>\repo`
 */
export function normalizeSessionWorkspacePath(
  rawWorkspacePath: string,
  sourceFilePath?: string,
): string {
  const trimmed = rawWorkspacePath.trim();
  if (!trimmed || trimmed === "/unknown-workspace") {
    return "/unknown-workspace";
  }
  const wslInfo = sourceFilePath ? parseWslUncRoot(sourceFilePath) : null;
  if (!wslInfo) {
    return trimmed;
  }

  const normUnc = wslInfo.uncRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const normTrimmed = trimmed.replace(/\\/g, "/");
  if (
    normTrimmed === normUnc ||
    normTrimmed.startsWith(`${normUnc}/`) ||
    (process.platform === "win32" &&
      (normTrimmed.toLowerCase() === normUnc.toLowerCase() ||
        normTrimmed.toLowerCase().startsWith(`${normUnc.toLowerCase()}/`)))
  ) {
    return trimmed;
  }

  const mntMatch = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(trimmed);
  if (mntMatch && mntMatch[1]) {
    const drive = mntMatch[1].toUpperCase();
    const rest = (mntMatch[2] ?? "").replace(/\/+$/, "");
    return rest ? `${drive}:/${rest}` : `${drive}:/`;
  }

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    const parts = trimmed.split("/").filter(Boolean);
    return parts.length > 0 ? path.join(wslInfo.uncRoot, ...parts) : wslInfo.uncRoot;
  }

  return trimmed;
}

function resolveDashSegmentsOnDisk(
  rootPrefix: string,
  rawRest: string,
  preserveNativeSlashes = false,
): string | null {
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
    if (!fs.existsSync(current)) {
      return null;
    }
    return preserveNativeSlashes ? current : current.replace(/\\/g, "/");
  } catch {
    return null;
  }
}

/**
 * Decodes mangled workspace folder names used by Claude Code (`-Users-alice-app`, `-home-alice-app`)
 * and CodeBuddy (`C--Codes-app`, `c-Codes-ai-app`, or `%2FUsers%2Falice%2Fapp`) when JSONL lines omit `cwd`.
 */
export function decodeEncodedCwd(
  encodedDirName: string,
  sourceFilePath?: string,
): string {
  const trimmed = encodedDirName.trim();
  if (!trimmed) {
    return "";
  }
  if (/%2f|%5c|%3a/i.test(trimmed)) {
    try {
      return normalizeSessionWorkspacePath(decodeURIComponent(trimmed), sourceFilePath);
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
    const wslInfo = sourceFilePath ? parseWslUncRoot(sourceFilePath) : null;
    if (wslInfo) {
      const wslResolved = resolveDashSegmentsOnDisk(wslInfo.uncRoot, rest, true);
      if (wslResolved) {
        return normalizeSessionWorkspacePath(
          wslResolved.startsWith(wslInfo.uncRoot)
            ? `/${wslResolved.slice(wslInfo.uncRoot.length).replace(/\\/g, "/").replace(/^\/+/, "")}`
            : wslResolved,
          sourceFilePath,
        );
      }
      return normalizeSessionWorkspacePath(`/${rest.replace(/-/g, "/")}`, sourceFilePath);
    }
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
  const normalizedWorkspace = normalizeSessionWorkspacePath(
    params.workspacePath.trim().length > 0 ? params.workspacePath.trim() : "/unknown-workspace",
    params.sourcePath,
  );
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

const CLI_BINARY_ENV_OVERRIDES: Readonly<Record<string, readonly string[]>> = {
  claude: ["CE_CLAUDE_CLI_PATH", "CE_CLAUDE_BIN", "CLAUDE_BIN"],
  codex: ["CE_CODEX_BIN", "CODEX_BIN"],
  opencode: ["CE_OPENCODE_BIN", "OPENCODE_BIN"],
  dsh: ["CE_DSH_BIN", "DSH_BIN"],
  codebuddy: ["CE_CODEBUDDY_BIN", "CODEBUDDY_BIN"],
};

function listSortedSubdirsDesc(parentDir: string): string[] {
  if (!parentDir) return [];
  try {
    return fs
      .readdirSync(parentDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" }));
  } catch {
    return [];
  }
}

export function buildPosixCandidateBinDirsForHome(
  home: string,
  binaryName: string,
  opts?: {
    nvmDir?: string;
    fnmDir?: string;
    pnpmHome?: string;
    rootPrefix?: string;
  },
): string[] {
  const rootPrefix = opts?.rootPrefix ?? "";
  const sysPath = (...segs: string[]): string =>
    rootPrefix ? path.join(rootPrefix, ...segs) : `/${segs.join("/")}`;

  const dirs: string[] = [
    path.join(home, ".local", "bin"),
  ];

  if (binaryName === "claude") {
    dirs.push(
      path.join(home, ".claude", "local"),
      path.join(home, ".claude", "local", "node_modules", ".bin"),
      path.join(home, ".claude", "bin"),
    );
  } else if (binaryName === "dsh") {
    dirs.push(path.join(home, ".dsh", "bin"));
    if (!rootPrefix) {
      dirs.push(
        "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin",
        "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/bin",
        path.join(home, "Applications", "DeepSeek Harness.app", "Contents", "Resources", "runtime", "cli", "bin"),
        path.join(home, "Applications", "DeepSeek Harness.app", "Contents", "Resources", "runtime", "bin"),
      );
    }
  } else if (binaryName === "codex") {
    dirs.push(path.join(home, ".codex", "bin"));
    if (!rootPrefix) {
      dirs.push(
        "/Applications/Codex.app/Contents/Resources/bin",
        path.join(home, "Applications", "Codex.app", "Contents", "Resources", "bin"),
      );
    }
  } else if (binaryName === "opencode") {
    dirs.push(path.join(home, ".opencode", "bin"));
    if (!rootPrefix) {
      dirs.push(
        "/Applications/OpenCode.app/Contents/Resources/bin",
        "/Applications/OpenCode.app/Contents/MacOS",
        path.join(home, "Applications", "OpenCode.app", "Contents", "Resources", "bin"),
      );
    }
  } else if (binaryName === "codebuddy") {
    dirs.push(
      path.join(home, ".codebuddy", "bin"),
      path.join(home, ".workbuddy", "bin"),
    );
    if (!rootPrefix) {
      dirs.push(
        "/Applications/CodeBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin",
        "/Applications/CodeBuddy CN.app/Contents/Resources/app.asar.unpacked/cli/bin",
        "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin",
        path.join(home, "Applications", "CodeBuddy.app", "Contents", "Resources", "app.asar.unpacked", "cli", "bin"),
        path.join(home, "Applications", "WorkBuddy.app", "Contents", "Resources", "app.asar.unpacked", "cli", "bin"),
      );
    }
  }

  // Package & runtime version managers (non-interactive daemon PATH safe)
  if (opts?.pnpmHome) {
    dirs.push(opts.pnpmHome);
  }
  dirs.push(
    path.join(home, "Library", "pnpm"),
    path.join(home, ".local", "share", "pnpm"),
    path.join(home, ".bun", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".npm-packages", "bin"),
    path.join(home, ".cargo", "bin"),
    path.join(home, ".local", "share", "mise", "shims"),
    path.join(home, ".asdf", "shims"),
    path.join(home, ".nodenv", "shims"),
    path.join(home, ".n", "bin"),
    path.join(home, "bin"),
  );

  // nvm (`$NVM_DIR/versions/node/*/bin` & `~/.nvm/versions/node/*/bin`)
  const nvmBases = Array.from(
    new Set(
      [
        opts?.nvmDir ? path.join(opts.nvmDir, "versions", "node") : "",
        path.join(home, ".nvm", "versions", "node"),
      ].filter(Boolean),
    ),
  );
  for (const nvmBase of nvmBases) {
    for (const ver of listSortedSubdirsDesc(nvmBase)) {
      dirs.push(path.join(nvmBase, ver, "bin"));
    }
  }

  // fnm (Linux XDG, macOS Application Support, & ~/.fnm)
  const fnmBases = Array.from(
    new Set(
      [
        opts?.fnmDir ? path.join(opts.fnmDir, "node-versions") : "",
        path.join(home, ".local", "share", "fnm", "node-versions"),
        path.join(home, "Library", "Application Support", "fnm", "node-versions"),
        path.join(home, ".fnm", "node-versions"),
      ].filter(Boolean),
    ),
  );
  for (const fnmBase of fnmBases) {
    for (const ver of listSortedSubdirsDesc(fnmBase)) {
      dirs.push(path.join(fnmBase, ver, "installation", "bin"));
    }
  }

  // mise & asdf direct node installs (when shims are not regenerated)
  const miseNodeBase = path.join(home, ".local", "share", "mise", "installs", "node");
  for (const ver of listSortedSubdirsDesc(miseNodeBase)) {
    dirs.push(path.join(miseNodeBase, ver, "bin"));
  }
  const asdfNodeBase = path.join(home, ".asdf", "installs", "nodejs");
  for (const ver of listSortedSubdirsDesc(asdfNodeBase)) {
    dirs.push(path.join(asdfNodeBase, ver, "bin"));
  }

  // Homebrew (Apple Silicon + Intel + Linuxbrew) & system locations
  if (!rootPrefix) {
    dirs.push("/opt/homebrew/bin");
  }
  dirs.push(
    sysPath("usr", "local", "bin"),
    sysPath("home", "linuxbrew", ".linuxbrew", "bin"),
    sysPath("snap", "bin"),
    sysPath("usr", "bin"),
    sysPath("bin"),
  );

  return dirs;
}

function extraCliInstallDirs(binaryName: string): string[] {
  const home = process.env.CYF_HOME_OVERRIDE?.trim() || os.homedir();
  if (process.platform !== "win32") {
    return buildPosixCandidateBinDirsForHome(home, binaryName, {
      ...(process.env.NVM_DIR ? { nvmDir: process.env.NVM_DIR } : {}),
      ...(process.env.FNM_DIR ? { fnmDir: process.env.FNM_DIR } : {}),
      ...(process.env.PNPM_HOME ? { pnpmHome: process.env.PNPM_HOME } : {}),
    });
  }

  const dirs: string[] = [path.join(home, ".local", "bin")];
  const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
  const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
  const progFiles = process.env.ProgramFiles;
  const programData = process.env.ProgramData;

  if (process.env.PNPM_HOME) {
    dirs.push(process.env.PNPM_HOME);
  }
  dirs.push(
    path.join(appData, "npm"),
    path.join(appData, "pnpm"),
    path.join(localAppData, "pnpm"),
    path.join(localAppData, "Volta", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".bun", "bin"),
    path.join(home, "scoop", "shims"),
    path.join(home, ".cargo", "bin"),
  );

  if (process.env.NVM_SYMLINK) {
    dirs.push(process.env.NVM_SYMLINK);
  }
  const sysDrive = process.env.SystemDrive ?? "C:";
  dirs.push(path.join(`${sysDrive}\\`, "nvm4w", "nodejs"));
  if (progFiles) {
    dirs.push(path.join(progFiles, "nodejs"));
  }

  // nvm-windows & fnm on Windows
  const winNvmRoots = Array.from(
    new Set(
      [
        process.env.NVM_HOME ?? "",
        path.join(appData, "nvm"),
        path.join(localAppData, "nvm"),
        programData ? path.join(programData, "nvm") : "",
      ].filter(Boolean),
    ),
  );
  for (const nvmRoot of winNvmRoots) {
    for (const ver of listSortedSubdirsDesc(nvmRoot)) {
      dirs.push(path.join(nvmRoot, ver));
    }
  }
  const winFnmRoots = Array.from(
    new Set(
      [
        process.env.FNM_DIR ? path.join(process.env.FNM_DIR, "node-versions") : "",
        path.join(appData, "fnm", "node-versions"),
        path.join(localAppData, "fnm", "node-versions"),
        path.join(home, ".fnm", "node-versions"),
      ].filter(Boolean),
    ),
  );
  for (const fnmRoot of winFnmRoots) {
    for (const ver of listSortedSubdirsDesc(fnmRoot)) {
      dirs.push(path.join(fnmRoot, ver, "installation"));
    }
  }

  if (binaryName === "claude") {
    dirs.push(path.join(home, ".claude", "local"), path.join(home, ".claude", "bin"));
  } else if (binaryName === "dsh") {
    dirs.push(
      path.join(localAppData, "Programs", "DeepSeek Harness", "resources", "runtime", "cli", "bin"),
      path.join(localAppData, "Programs", "DeepSeek Harness", "resources", "runtime", "bin"),
      ...(progFiles
        ? [
            path.join(progFiles, "DeepSeek Harness", "resources", "runtime", "cli", "bin"),
            path.join(progFiles, "DeepSeek Harness", "resources", "runtime", "bin"),
          ]
        : []),
      path.join(home, ".dsh", "bin"),
    );
  } else if (binaryName === "codex") {
    dirs.push(
      path.join(localAppData, "Programs", "OpenAI", "Codex", "bin"),
      path.join(home, ".codex", "bin"),
    );
  } else if (binaryName === "opencode") {
    dirs.push(path.join(home, ".opencode", "bin"));
  } else if (binaryName === "codebuddy") {
    dirs.push(
      path.join(localAppData, "codebuddy", "bin"),
      path.join(localAppData, "Programs", "CodeBuddy", "resources", "app.asar.unpacked", "cli", "bin"),
      path.join(localAppData, "Programs", "WorkBuddy", "resources", "app.asar.unpacked", "cli", "bin"),
      path.join(home, ".codebuddy", "bin"),
      path.join(home, ".workbuddy", "bin"),
    );
  }

  return dirs;
}

function isWslFileOrSymlinkValid(uncCandidate: string, uncRoot: string): boolean {
  try {
    if (fs.statSync(uncCandidate).isFile()) {
      return true;
    }
  } catch {
    // Absolute Linux symlinks over Windows 9P (`\\wsl.localhost\...`) fail statSync because Windows
    // resolves `/target` against `C:\target` instead of `uncRoot\target`; inspect via lstatSync + readlinkSync.
    try {
      const lstat = fs.lstatSync(uncCandidate);
      if (lstat.isSymbolicLink()) {
        const target = fs.readlinkSync(uncCandidate);
        if (target.startsWith("/")) {
          const mapped = path.join(uncRoot, ...target.split("/").filter(Boolean));
          return fs.statSync(mapped).isFile();
        }
        const relMapped = path.resolve(path.dirname(uncCandidate), target);
        return fs.statSync(relMapped).isFile();
      }
    } catch {
      return false;
    }
  }
  return false;
}

export interface WslDetectedBinary {
  distro: string;
  posixPath: string;
  uncPath: string;
  formatted: string;
}

export function detectWslCliBinary(
  binaryName: string,
  preferredDistro?: string,
): WslDetectedBinary | null {
  if (!/^[a-zA-Z0-9_.-]+$/.test(binaryName)) {
    return null;
  }
  const wslHomes = discoverWslDistroHomes();
  if (wslHomes.length === 0) {
    return null;
  }

  const orderedHomes = preferredDistro
    ? [
        ...wslHomes.filter((h) => h.distro.toLowerCase() === preferredDistro.toLowerCase()),
        ...wslHomes.filter((h) => h.distro.toLowerCase() !== preferredDistro.toLowerCase()),
      ]
    : wslHomes;

  for (const wslHome of orderedHomes) {
    const candidateDirs = buildPosixCandidateBinDirsForHome(
      wslHome.uncHome,
      binaryName,
      { rootPrefix: wslHome.uncRoot },
    );
    for (const dir of candidateDirs) {
      const uncCandidate = path.join(dir, binaryName);
      if (isWslFileOrSymlinkValid(uncCandidate, wslHome.uncRoot)) {
        const rel = uncCandidate
          .slice(wslHome.uncRoot.length)
          .replace(/\\/g, "/")
          .replace(/^\/+/, "");
        const posixPath = `/${rel}`;
        return {
          distro: wslHome.distro,
          posixPath,
          uncPath: uncCandidate,
          formatted: `wsl:${wslHome.distro}:${posixPath}`,
        };
      }
    }
  }
  return null;
}

const posixLoginShellProbeCache = new Map<
  string,
  { expiresAt: number; binaryPath: string | null }
>();

function probePosixLoginShellBinary(binaryName: string): string | null {
  if (
    process.platform === "win32" ||
    !/^[a-zA-Z0-9_.-]+$/.test(binaryName) ||
    ((process.env.VITEST === "true" || process.env.NODE_ENV === "test") &&
      process.env.CYF_ENABLE_LOGIN_SHELL_PROBE !== "1")
  ) {
    return null;
  }
  const now = Date.now();
  const cached = posixLoginShellProbeCache.get(binaryName);
  if (cached && now < cached.expiresAt) {
    return cached.binaryPath;
  }

  const shells: string[] = [];
  const envShell = process.env.SHELL?.trim();
  if (envShell && /^(?:zsh|bash|sh)$/i.test(path.basename(envShell)) && fs.existsSync(envShell)) {
    shells.push(envShell);
  }
  for (const fallback of ["/bin/zsh", "/bin/bash", "/usr/bin/zsh", "/usr/bin/bash"]) {
    if (!shells.includes(fallback) && fs.existsSync(fallback)) {
      shells.push(fallback);
    }
  }

  let found: string | null = null;
  for (const shBin of shells) {
    try {
      const out = execFileSync(shBin, ["-lc", `command -v ${binaryName}`], {
        encoding: "utf8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const lines = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const last = lines[lines.length - 1];
      if (last && path.isAbsolute(last) && fs.statSync(last).isFile()) {
        found = last;
        break;
      }
    } catch {
      // Try next login shell
    }
  }

  posixLoginShellProbeCache.set(binaryName, {
    expiresAt: now + 30_000,
    binaryPath: found,
  });
  return found;
}

/**
 * Pure filesystem PATH + version managers + official Desktop bundles + WSL cross-subsystem probe.
 */
export function detectCliBinary(binaryName: string): {
  binaryInstalled: boolean;
  binaryPath?: string;
} {
  for (const envKey of CLI_BINARY_ENV_OVERRIDES[binaryName] ?? []) {
    const explicit = process.env[envKey]?.trim();
    if (explicit) {
      if (explicit.toLowerCase().startsWith("wsl:")) {
        return { binaryInstalled: true, binaryPath: explicit };
      }
      try {
        if (fs.statSync(explicit).isFile()) {
          return { binaryInstalled: true, binaryPath: explicit };
        }
      } catch {
        // Fall through to PATH scan
      }
    }
  }

  const rawPath = process.env.PATH ?? process.env.Path ?? "";
  const pathDirs = [
    ...rawPath.split(path.delimiter).filter(Boolean),
    ...extraCliInstallDirs(binaryName),
  ];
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

  if (process.platform !== "win32") {
    const shellHit = probePosixLoginShellBinary(binaryName);
    if (shellHit) {
      return { binaryInstalled: true, binaryPath: shellHit };
    }
    return { binaryInstalled: false };
  }

  const wslHit = detectWslCliBinary(binaryName);
  if (wslHit) {
    return { binaryInstalled: true, binaryPath: wslHit.formatted };
  }
  return { binaryInstalled: false };
}
