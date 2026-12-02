import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  AGENT_ENGINE_CATALOG,
  type AgentEngineId,
  type DiscoveredSession,
  type DiscoveredSessionDetail,
  type DiscoveryScanProgress,
  type EngineHealthStatus,
} from "@cyfsh/protocol";
import { getSampleSessionDetails } from "./samples.js";
import { buildSanitizedCapsule, redactSecrets } from "./sanitizer.js";
import { prepareClaudeScan, readClaudeSessionDetail } from "./scanners/claude.js";
import { prepareCodeBuddyScan, readCodeBuddySessionDetail } from "./scanners/codebuddy.js";
import { prepareCodexScan, readCodexSessionDetail } from "./scanners/codex.js";
import {
  buildPosixCandidateBinDirsForHome,
  type CachedFileSummaryEntry,
  decodeEncodedCwd,
  detectCliBinary,
  detectWslCliBinary,
  discoverWslDistroHomes,
  type EnginePreparedScan,
  type FileSummaryCache,
  normalizeSessionWorkspacePath,
  parseWslUncRoot,
  toSessionSummary,
  type WslDetectedBinary,
  type WslHomeEntry,
} from "./scanners/common.js";
import {
  decodeDshSegment,
  prepareDshScan,
  readDshSessionDetail,
} from "./scanners/dsh.js";
import {
  prepareOpenCodeScan,
  readOpenCodeSessionDetail,
  type SqliteSummaryCache,
  type SqliteSummaryCacheEntry,
} from "./scanners/opencode.js";

export const DISCOVERY_VERSION = "0.3.7";

const ORDERED_ENGINES: readonly AgentEngineId[] = [
  "claude-code",
  "codex",
  "opencode",
  "dsh",
  "codebuddy",
];

export interface DiscoveryOptions {
  roots?: Partial<Record<AgentEngineId, string>>;
  includeSamples?: boolean;
  cacheFilePath?: string | false;
}

export interface DiscoveryScanResult {
  engines: EngineHealthStatus[];
  sessions: DiscoveredSession[];
  elapsedMs: number;
  fromCache: boolean;
}

interface PersistedIndexPayload {
  version: 8;
  files: Array<[string, CachedFileSummaryEntry]>;
  sqlite: Array<[string, SqliteSummaryCacheEntry]>;
}

const AUTOMATED_SANDBOX_PATH_PATTERN =
  /(?:[/\\]ce-(?:live-sandbox|cb-repro|codebuddy-sandbox|sandbox-cwd|verify-live)-[^/\\]+|[/\\]repro-live-[^/\\]+|[/\\]cyf-(?:gateway|adapters|discovery)-test-[^/\\]+|[/\\]pytest-of-[^/\\]+)/i;

function matchesSearchQuery(
  session: DiscoveredSession,
  rawQuery: string | undefined,
): boolean {
  if (!rawQuery) {
    return true;
  }
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  const haystacks = [
    session.title,
    session.workspaceName,
    session.workspacePath,
    session.rawSessionId,
    session.engine,
    session.gitBranch ?? "",
    session.model ?? "",
  ];
  return haystacks.some((field) => field.toLowerCase().includes(needle));
}

function sortByUpdatedDesc<T extends DiscoveredSession>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const timeDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    if (!Number.isNaN(timeDiff) && timeDiff !== 0) {
      return timeDiff;
    }
    return a.id.localeCompare(b.id);
  });
}

export class SessionDiscoveryRegistry {
  private readonly roots: Partial<Record<AgentEngineId, string>>;
  private readonly includeSamples: boolean;
  private readonly diskCachePath: string | null;

  private readonly fileCache: FileSummaryCache = new Map();
  private readonly sqliteCache: SqliteSummaryCache = new Map();
  private readonly sessionIndexById = new Map<string, DiscoveredSession>();
  private readonly detailLruCache = new Map<
    string,
    { versionKey: string; detail: DiscoveredSessionDetail }
  >();

  private diskCacheLoaded = false;
  private cachedBinaryStatus = new Map<
    AgentEngineId,
    { binaryInstalled: boolean; binaryPath?: string }
  >();
  private lastOverview: { timestampMs: number; result: DiscoveryScanResult } | null = null;
  private inFlightOverview: Promise<DiscoveryScanResult> | null = null;
  private progressListeners = new Set<(p: DiscoveryScanProgress) => void>();

  constructor(options?: DiscoveryOptions) {
    this.roots = options?.roots ? { ...options.roots } : {};
    this.includeSamples = options?.includeSamples !== false;

    const hasCustomRoots =
      Object.keys(this.roots).length > 0 ||
      Boolean(process.env.CYF_HOME_OVERRIDE) ||
      Boolean(process.env.CYF_WSL_ROOTS);
    if (options?.cacheFilePath === false || hasCustomRoots) {
      this.diskCachePath =
        typeof options?.cacheFilePath === "string" ? options.cacheFilePath : null;
    } else {
      this.diskCachePath =
        options?.cacheFilePath ?? path.join(os.homedir(), ".cyf", "discovery-index-v8.json");
    }
  }

  private async ensureDiskCacheLoaded(): Promise<void> {
    if (this.diskCacheLoaded) {
      return;
    }
    this.diskCacheLoaded = true;
    if (!this.diskCachePath) {
      return;
    }
    try {
      const raw = await fsp.readFile(this.diskCachePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        (parsed as { version?: unknown }).version === 8
      ) {
        const payload = parsed as PersistedIndexPayload;
        if (Array.isArray(payload.files)) {
          for (const [k, v] of payload.files) {
            if (typeof k === "string" && v && typeof v.mtimeMs === "number") {
              this.fileCache.set(k, v);
            }
          }
        }
        if (Array.isArray(payload.sqlite)) {
          for (const [k, v] of payload.sqlite) {
            if (typeof k === "string" && v && typeof v.signature === "string") {
              this.sqliteCache.set(k, v);
            }
          }
        }
      }
    } catch {
      // Ignore missing or outdated cache file
    }
  }

  private async persistDiskCache(): Promise<void> {
    if (!this.diskCachePath) {
      return;
    }
    try {
      await fsp.mkdir(path.dirname(this.diskCachePath), { recursive: true });
      const payload: PersistedIndexPayload = {
        version: 8,
        files: Array.from(this.fileCache.entries()).slice(-5000),
        sqlite: Array.from(this.sqliteCache.entries()).slice(-50),
      };
      const tmpPath = `${this.diskCachePath}.${process.pid}.tmp`;
      await fsp.writeFile(tmpPath, JSON.stringify(payload), "utf8");
      await fsp.rename(tmpPath, this.diskCachePath);
    } catch {
      // Best-effort cache write
    }
  }

  private getBinaryInfo(engine: AgentEngineId): {
    binaryInstalled: boolean;
    binaryPath?: string;
  } {
    const existing = this.cachedBinaryStatus.get(engine);
    if (existing) {
      return existing;
    }
    const status = detectCliBinary(AGENT_ENGINE_CATALOG[engine].cliBinary);
    this.cachedBinaryStatus.set(engine, status);
    return status;
  }

  private async prepareSingleEngine(engine: AgentEngineId): Promise<EnginePreparedScan> {
    const customRoot = this.roots[engine];
    switch (engine) {
      case "claude-code":
        return prepareClaudeScan(customRoot, this.fileCache);
      case "codex":
        return prepareCodexScan(customRoot, this.fileCache);
      case "opencode":
        return prepareOpenCodeScan(customRoot, this.fileCache, this.sqliteCache);
      case "dsh":
        return prepareDshScan(customRoot, this.fileCache, this.sqliteCache);
      case "codebuddy":
        return prepareCodeBuddyScan(customRoot, this.fileCache);
    }
  }

  private indexSessions(sessions: readonly DiscoveredSession[]): void {
    for (const s of sessions) {
      this.sessionIndexById.set(s.id, s);
      this.sessionIndexById.set(s.rawSessionId, s);
    }
  }

  async scanOverview(options?: {
    refresh?: boolean;
    targetEngine?: AgentEngineId;
    onProgress?: (progress: DiscoveryScanProgress) => void;
  }): Promise<DiscoveryScanResult> {
    const refresh = options?.refresh === true;
    const targetEngine = options?.targetEngine;

    if (options?.onProgress) {
      this.progressListeners.add(options.onProgress);
    }

    const emitProgress = (p: DiscoveryScanProgress): void => {
      for (const listener of this.progressListeners) {
        try {
          listener(p);
        } catch {
          // Ignore observer errors
        }
      }
    };

    try {
      // Short-TTL snapshot reuse so parallel `/engines` + `/sessions` calls never double-scan
      if (
        !refresh &&
        !targetEngine &&
        this.lastOverview &&
        Date.now() - this.lastOverview.timestampMs < 3500
      ) {
        const cached = { ...this.lastOverview.result, fromCache: true };
        emitProgress({
          phase: "completed",
          scannedItems: cached.sessions.length,
          totalItems: cached.sessions.length,
          discoveredSessions: cached.sessions.length,
          percent: 100,
          elapsedMs: 0,
          fromCache: true,
          engines: cached.engines,
          sessions: cached.sessions,
        });
        return cached;
      }

      if (!targetEngine && this.inFlightOverview) {
        return await this.inFlightOverview;
      }

      const executeScan = async (): Promise<DiscoveryScanResult> => {
        const startMs = performance.now();
        await this.ensureDiskCacheLoaded();

        if (refresh) {
          this.cachedBinaryStatus.clear();
        }

        const enginesToScan = targetEngine ? [targetEngine] : ORDERED_ENGINES;

        emitProgress({
          phase: "discovering_files",
          currentEngine: enginesToScan[0],
          scannedItems: 0,
          totalItems: 0,
          discoveredSessions: 0,
          percent: 3,
          elapsedMs: Math.round(performance.now() - startMs),
        });

        // Pass 1: fast directory walk across engines in parallel (~40ms) to compute exact totalItems
        const preparedList = await Promise.all(
          enginesToScan.map((engine) => this.prepareSingleEngine(engine)),
        );
        const totalItems = preparedList.reduce((acc, p) => acc + p.totalItems, 0);

        let scannedItems = 0;
        let discoveredCount = 0;
        let totalCacheHits = 0;
        let lastEmitTime = 0;

        emitProgress({
          phase: "scanning_sessions",
          currentEngine: enginesToScan[0],
          scannedItems: 0,
          totalItems,
          discoveredSessions: 0,
          percent: totalItems === 0 ? 95 : 5,
          elapsedMs: Math.round(performance.now() - startMs),
        });

        const summariesByEngine = new Map<AgentEngineId, DiscoveredSession[]>();
        const preparedByEngine = new Map<AgentEngineId, EnginePreparedScan>();
        for (const prep of preparedList) {
          preparedByEngine.set(prep.engine, prep);
        }

        // Scan all 5 engines concurrently in parallel (overlapping NTFS + SQLite I/O)
        await Promise.all(
          preparedList.map(async (prep) => {
            if (!prep.storageDetected || prep.totalItems === 0) {
              summariesByEngine.set(prep.engine, []);
              return;
            }

            const { summaries, cacheHits } = await prep.runScan((added) => {
              scannedItems += 1;
              discoveredCount += added;
              const now = performance.now();
              if (now - lastEmitTime >= 40 || scannedItems === totalItems) {
                lastEmitTime = now;
                emitProgress({
                  phase: "scanning_sessions",
                  currentEngine: prep.engine,
                  scannedItems,
                  totalItems,
                  discoveredSessions: discoveredCount,
                  percent:
                    totalItems > 0
                      ? Math.min(99, Math.max(5, Math.round((scannedItems / totalItems) * 100)))
                      : 95,
                  elapsedMs: Math.round(now - startMs),
                });
              }
            });

            totalCacheHits += cacheHits;
            summariesByEngine.set(prep.engine, summaries);
            this.indexSessions(summaries);
          }),
        );

        const hasCustomRoots =
      Object.keys(this.roots).length > 0 ||
      Boolean(process.env.CYF_HOME_OVERRIDE) ||
      Boolean(process.env.CYF_WSL_ROOTS);
        const rawNativeFlat = Array.from(summariesByEngine.values()).flat();
        const filteredNative = hasCustomRoots
          ? rawNativeFlat
          : rawNativeFlat.filter(
              (s) => !AUTOMATED_SANDBOX_PATH_PATTERN.test(s.workspacePath),
            );
        const nativeSummaries = sortByUpdatedDesc(filteredNative);

        // Only inject demo sample sessions when the machine genuinely has zero native sessions
        const sampleSessions =
          this.includeSamples && nativeSummaries.length === 0
            ? sortByUpdatedDesc(
                getSampleSessionDetails()
                  .filter((s) => (targetEngine ? s.engine === targetEngine : true))
                  .map((s) => toSessionSummary(s)),
              )
            : [];

        const allSessions = [...nativeSummaries, ...sampleSessions];

        const enginesHealth: EngineHealthStatus[] = ORDERED_ENGINES.map((engine) => {
          const descriptor = AGENT_ENGINE_CATALOG[engine];
          const binaryStatus = this.getBinaryInfo(engine);
          const prep = preparedByEngine.get(engine);
          const engineNativeCount = summariesByEngine.get(engine)?.length ?? 0;

          return {
            engine,
            displayName: descriptor.displayName,
            binaryInstalled: binaryStatus.binaryInstalled,
            ...(binaryStatus.binaryPath ? { binaryPath: binaryStatus.binaryPath } : {}),
            storageDetected: prep?.storageDetected ?? false,
            storageRoot: prep?.storageRoot ?? descriptor.defaultStorageHint,
            discoveredSessionCount: engineNativeCount,
          };
        });

        const elapsedMs = Math.max(1, Math.round(performance.now() - startMs));
        const allFromCache = totalItems > 0 && totalCacheHits === totalItems;

        if (!targetEngine) {
          await this.persistDiskCache();
        }

        const finalResult: DiscoveryScanResult = {
          engines: enginesHealth,
          sessions: allSessions,
          elapsedMs,
          fromCache: allFromCache,
        };

        if (!targetEngine) {
          this.lastOverview = { timestampMs: Date.now(), result: finalResult };
        }

        emitProgress({
          phase: "completed",
          scannedItems: totalItems,
          totalItems,
          discoveredSessions: allSessions.length,
          percent: 100,
          elapsedMs,
          fromCache: allFromCache,
          engines: enginesHealth,
          sessions: allSessions,
        });

        return finalResult;
      };

      if (!targetEngine) {
        this.inFlightOverview = executeScan();
        try {
          return await this.inFlightOverview;
        } finally {
          this.inFlightOverview = null;
        }
      }

      return await executeScan();
    } finally {
      if (options?.onProgress) {
        this.progressListeners.delete(options.onProgress);
      }
    }
  }

  async getEngineHealth(): Promise<EngineHealthStatus[]> {
    const res = await this.scanOverview();
    return res.engines;
  }

  async listSessions(filter?: {
    engine?: AgentEngineId;
    query?: string;
    refresh?: boolean;
  }): Promise<DiscoveredSession[]> {
    const res = await this.scanOverview({
      refresh: filter?.refresh,
      ...(filter?.engine ? { targetEngine: filter.engine } : {}),
    });
    return res.sessions.filter((session) => {
      if (filter?.engine && session.engine !== filter.engine) {
        return false;
      }
      return matchesSearchQuery(session, filter?.query);
    });
  }

  async getSessionDetail(
    sessionId: string,
  ): Promise<DiscoveredSessionDetail | null> {
    const trimmedId = sessionId.trim();
    if (!trimmedId) {
      return null;
    }

    if (this.includeSamples) {
      const sampleMatch = getSampleSessionDetails().find(
        (s) => s.id === trimmedId || s.rawSessionId === trimmedId,
      );
      if (sampleMatch) {
        return sampleMatch;
      }
    }

    let indexed = this.sessionIndexById.get(trimmedId);
    if (!indexed) {
      await this.scanOverview();
      indexed = this.sessionIndexById.get(trimmedId);
    }
    if (!indexed) {
      return null;
    }

    const versionKey = `${indexed.updatedAt}:${indexed.messageCount}`;
    const cachedDetail = this.detailLruCache.get(indexed.id);
    if (cachedDetail && cachedDetail.versionKey === versionKey) {
      // Refresh LRU position
      this.detailLruCache.delete(indexed.id);
      this.detailLruCache.set(indexed.id, cachedDetail);
      return cachedDetail.detail;
    }

    let loadedDetail: DiscoveredSessionDetail | null = null;
    switch (indexed.engine) {
      case "claude-code":
        loadedDetail = await readClaudeSessionDetail(indexed.sourcePath);
        break;
      case "codex":
        loadedDetail = await readCodexSessionDetail(indexed.sourcePath);
        break;
      case "opencode":
        loadedDetail = await readOpenCodeSessionDetail(
          indexed.sourcePath,
          indexed.rawSessionId,
        );
        break;
      case "dsh":
        loadedDetail = await readDshSessionDetail(
          indexed.sourcePath,
          indexed.rawSessionId,
        );
        break;
      case "codebuddy":
        loadedDetail = await readCodeBuddySessionDetail(indexed.sourcePath);
        break;
    }

    if (loadedDetail) {
      if (this.detailLruCache.size >= 256) {
        const oldestKey = this.detailLruCache.keys().next().value;
        if (oldestKey !== undefined) {
          this.detailLruCache.delete(oldestKey);
        }
      }
      this.detailLruCache.set(indexed.id, { versionKey, detail: loadedDetail });
    }
    return loadedDetail;
  }
}

export function createDiscoveryRegistry(
  options?: DiscoveryOptions,
): SessionDiscoveryRegistry {
  return new SessionDiscoveryRegistry(options);
}

export {
  buildPosixCandidateBinDirsForHome,
  buildSanitizedCapsule,
  decodeDshSegment,
  decodeEncodedCwd,
  detectCliBinary,
  detectWslCliBinary,
  discoverWslDistroHomes,
  normalizeSessionWorkspacePath,
  parseWslUncRoot,
  redactSecrets,
  type WslDetectedBinary,
  type WslHomeEntry,
};
