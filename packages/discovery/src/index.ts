import {
  AGENT_ENGINE_CATALOG,
  type AgentEngineId,
  type DiscoveredSession,
  type DiscoveredSessionDetail,
  type EngineHealthStatus,
} from "@sideport/protocol";
import { getSampleSessionDetails } from "./samples.js";
import { buildSanitizedCapsule, redactSecrets } from "./sanitizer.js";
import { scanClaudeSessions } from "./scanners/claude.js";
import { scanCodeBuddySessions } from "./scanners/codebuddy.js";
import { scanCodexSessions } from "./scanners/codex.js";
import {
  decodeEncodedCwd,
  detectCliBinary,
  type EngineScanResult,
  toSessionSummary,
} from "./scanners/common.js";
import { scanDshSessions } from "./scanners/dsh.js";
import { scanOpenCodeSessions } from "./scanners/opencode.js";

export const DISCOVERY_VERSION = "0.1.0";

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
}

function matchesSearchQuery(
  session: DiscoveredSessionDetail,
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

function sortByUpdatedDesc(
  items: DiscoveredSessionDetail[],
): DiscoveredSessionDetail[] {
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

  constructor(options?: DiscoveryOptions) {
    this.roots = options?.roots ? { ...options.roots } : {};
    this.includeSamples = options?.includeSamples !== false;
  }

  private async scanAllNative(
    targetEngine?: AgentEngineId,
  ): Promise<EngineScanResult[]> {
    const enginesToScan = targetEngine ? [targetEngine] : ORDERED_ENGINES;
    return Promise.all(
      enginesToScan.map((engine) => this.scanSingleEngine(engine)),
    );
  }

  private async scanSingleEngine(engine: AgentEngineId): Promise<EngineScanResult> {
    const customRoot = this.roots[engine];
    switch (engine) {
      case "claude-code":
        return scanClaudeSessions(customRoot);
      case "codex":
        return scanCodexSessions(customRoot);
      case "opencode":
        return scanOpenCodeSessions(customRoot);
      case "dsh":
        return scanDshSessions(customRoot);
      case "codebuddy":
        return scanCodeBuddySessions(customRoot);
    }
  }

  async getEngineHealth(): Promise<EngineHealthStatus[]> {
    const scanResults = await this.scanAllNative();
    const byEngine = new Map<AgentEngineId, EngineScanResult>();
    for (const res of scanResults) {
      byEngine.set(res.engine, res);
    }

    return ORDERED_ENGINES.map((engine) => {
      const descriptor = AGENT_ENGINE_CATALOG[engine];
      const binaryStatus = detectCliBinary(descriptor.cliBinary);
      const scanRes = byEngine.get(engine);

      return {
        engine,
        displayName: descriptor.displayName,
        binaryInstalled: binaryStatus.binaryInstalled,
        ...(binaryStatus.binaryPath ? { binaryPath: binaryStatus.binaryPath } : {}),
        storageDetected: scanRes?.storageDetected ?? false,
        storageRoot: scanRes?.storageRoot ?? descriptor.defaultStorageHint,
        discoveredSessionCount: scanRes?.sessions.length ?? 0,
      };
    });
  }

  async listSessions(filter?: {
    engine?: AgentEngineId;
    query?: string;
  }): Promise<DiscoveredSession[]> {
    const scanResults = await this.scanAllNative(filter?.engine);
    const nativeSessions = sortByUpdatedDesc(
      scanResults.flatMap((res) => res.sessions),
    );

    const sampleSessions = this.includeSamples
      ? sortByUpdatedDesc(
          getSampleSessionDetails().filter((s) =>
            filter?.engine ? s.engine === filter.engine : true,
          ),
        )
      : [];

    const combined = [...nativeSessions, ...sampleSessions].filter((session) =>
      matchesSearchQuery(session, filter?.query),
    );

    return combined.map((detail) => toSessionSummary(detail));
  }

  async getSessionDetail(
    sessionId: string,
  ): Promise<DiscoveredSessionDetail | null> {
    const trimmedId = sessionId.trim();
    if (!trimmedId) {
      return null;
    }

    const scanResults = await this.scanAllNative();
    for (const res of scanResults) {
      const match = res.sessions.find(
        (s) => s.id === trimmedId || s.rawSessionId === trimmedId,
      );
      if (match) {
        return match;
      }
    }

    if (this.includeSamples) {
      const sampleMatch = getSampleSessionDetails().find(
        (s) => s.id === trimmedId || s.rawSessionId === trimmedId,
      );
      if (sampleMatch) {
        return sampleMatch;
      }
    }

    return null;
  }
}

export function createDiscoveryRegistry(
  options?: DiscoveryOptions,
): SessionDiscoveryRegistry {
  return new SessionDiscoveryRegistry(options);
}

export { buildSanitizedCapsule, decodeEncodedCwd, redactSecrets };
