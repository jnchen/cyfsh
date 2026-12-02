import * as os from "node:os";
import * as path from "node:path";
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
  type JsonRecord,
  parseTimestampToIso,
  readJsonlDetailBounded,
  runWithConcurrency,
  sampleJsonlFileSummary,
  summarizeThinking,
  summarizeToolCall,
  walkFiles,
} from "./common.js";

function effectiveHomeDir(): string {
  return process.env.CYF_HOME_OVERRIDE?.trim() || os.homedir();
}

export function resolveClaudeStorageRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim().length > 0) {
    return path.resolve(customRoot);
  }
  const configDir = asNonEmptyString(process.env.CLAUDE_CONFIG_DIR);
  if (configDir) {
    return path.join(configDir, "projects");
  }
  return path.join(effectiveHomeDir(), ".claude", "projects");
}

export function resolveClaudeStorageRoots(customRoot?: string): string[] {
  if (customRoot && customRoot.trim().length > 0) {
    return [path.resolve(customRoot)];
  }
  const home = effectiveHomeDir();
  const candidates: string[] = [];
  const configDir = asNonEmptyString(process.env.CLAUDE_CONFIG_DIR);
  if (configDir) {
    candidates.push(path.join(configDir, "projects"));
  }
  candidates.push(path.join(home, ".claude", "projects"));
  const xdgConfig = asNonEmptyString(process.env.XDG_CONFIG_HOME);
  if (xdgConfig) {
    candidates.push(path.join(xdgConfig, "claude", "projects"));
  }
  candidates.push(path.join(home, ".config", "claude", "projects"));

  for (const wslHome of discoverWslDistroHomes()) {
    candidates.push(
      path.join(wslHome.uncHome, ".claude", "projects"),
      path.join(wslHome.uncHome, ".config", "claude", "projects"),
    );
  }

  return Array.from(new Set(candidates));
}

function extractClaudeBlocks(
  content: unknown,
  includeDetails: boolean,
): {
  textParts: string[];
  thinkingParts: string[];
  toolCalls: DiscoveredToolCallSummary[];
  hasOnlyToolResult: boolean;
} {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const toolCalls: DiscoveredToolCallSummary[] = [];

  if (typeof content === "string") {
    if (content.trim().length > 0) {
      textParts.push(content.trim());
    }
    return { textParts, thinkingParts, toolCalls, hasOnlyToolResult: false };
  }

  if (!Array.isArray(content)) {
    return { textParts, thinkingParts, toolCalls, hasOnlyToolResult: false };
  }

  let toolResultCount = 0;
  for (const item of content) {
    if (!isJsonRecord(item)) {
      continue;
    }
    const blockType = asNonEmptyString(item.type);
    if (blockType === "text") {
      const txt = asNonEmptyString(item.text);
      if (txt) {
        textParts.push(txt);
      }
    } else if (blockType === "thinking" || blockType === "redacted_thinking") {
      if (includeDetails) {
        const thought = asNonEmptyString(item.thinking) ?? asNonEmptyString(item.text);
        if (thought) {
          thinkingParts.push(thought);
        }
      }
    } else if (blockType === "tool_use") {
      const name = asNonEmptyString(item.name) ?? "tool";
      toolCalls.push(
        includeDetails ? summarizeToolCall(name, item.input) : { name, summary: name },
      );
    } else if (blockType === "tool_result") {
      toolResultCount += 1;
    }
  }

  const hasOnlyToolResult =
    toolResultCount > 0 && textParts.length === 0 && toolCalls.length === 0;
  return { textParts, thinkingParts, toolCalls, hasOnlyToolResult };
}

function extractClaudeSessionCore(
  records: JsonRecord[],
  filePath: string,
  fallbackCreatedAt: string,
  fallbackUpdatedAt: string,
  includeDetails: boolean,
) {
  const fileSessionId = path.basename(filePath, ".jsonl");
  const parentDirName = path.basename(path.dirname(filePath));

  let rawSessionId = fileSessionId;
  let explicitCwd: string | undefined;
  let gitBranch: string | undefined;
  let model: string | undefined;
  let explicitTitle: string | undefined;

  const messages: DiscoveredMessage[] = [];

  for (let idx = 0; idx < records.length; idx += 1) {
    const rec = records[idx];
    if (!rec) {
      continue;
    }

    const lineSessionId = asNonEmptyString(rec.sessionId) ?? asNonEmptyString(rec.session_id);
    if (lineSessionId) {
      rawSessionId = lineSessionId;
    }

    const lineCwd = asNonEmptyString(rec.cwd) ?? asNonEmptyString(rec.workspacePath);
    if (lineCwd && !explicitCwd) {
      explicitCwd = lineCwd;
    }

    const lineBranch = asNonEmptyString(rec.gitBranch) ?? asNonEmptyString(rec.branch);
    if (lineBranch && !gitBranch) {
      gitBranch = lineBranch;
    }

    const recordType = asNonEmptyString(rec.type);
    if (recordType === "summary") {
      const summaryText = asNonEmptyString(rec.summary) ?? asNonEmptyString(rec.title);
      if (summaryText) {
        explicitTitle = summaryText;
      }
      continue;
    }

    if (
      rec.isMeta === true ||
      rec.isSidechain === true ||
      rec.isCompactSummary === true
    ) {
      continue;
    }

    const nestedMsg = isJsonRecord(rec.message) ? rec.message : undefined;
    const roleRaw =
      asNonEmptyString(nestedMsg?.role) ??
      (recordType === "user" || recordType === "assistant"
        ? recordType
        : asNonEmptyString(rec.role));

    if (roleRaw !== "user" && roleRaw !== "assistant") {
      continue;
    }

    const msgModel = asNonEmptyString(nestedMsg?.model) ?? asNonEmptyString(rec.model);
    if (msgModel) {
      model = msgModel;
    }

    const rawContent = nestedMsg ? nestedMsg.content : rec.content;
    if (
      roleRaw === "user" &&
      Array.isArray(rawContent) &&
      rawContent.some((item) => isJsonRecord(item) && item.type === "tool_result")
    ) {
      continue;
    }

    const { textParts, thinkingParts, toolCalls, hasOnlyToolResult } =
      extractClaudeBlocks(rawContent, includeDetails);

    if (hasOnlyToolResult) {
      continue;
    }

    if (includeDetails) {
      const directThinking =
        asNonEmptyString(rec.thinking) ?? asNonEmptyString(nestedMsg?.thinking);
      if (directThinking) {
        thinkingParts.push(directThinking);
      }
    }

    const contentText = textParts.join("\n").trim();
    if (!contentText && thinkingParts.length === 0 && toolCalls.length === 0) {
      continue;
    }

    const timestamp = parseTimestampToIso(
      rec.timestamp ?? rec.createdAt ?? nestedMsg?.timestamp,
      fallbackUpdatedAt,
    );
    const msgId =
      asNonEmptyString(rec.uuid) ??
      asNonEmptyString(nestedMsg?.id) ??
      asNonEmptyString(rec.id) ??
      `${rawSessionId}-msg-${idx + 1}`;
    const thinkingSummary = includeDetails
      ? summarizeThinking(thinkingParts.join("\n"))
      : undefined;

    messages.push({
      id: msgId,
      role: roleRaw,
      content: contentText,
      timestamp,
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(includeDetails && toolCalls.length > 0 ? { toolCalls } : {}),
    });
  }

  const workspacePath =
    explicitCwd ??
    (parentDirName && parentDirName !== "projects"
      ? decodeEncodedCwd(parentDirName, filePath)
      : "/unknown-workspace");

  return {
    engine: "claude-code" as const,
    rawSessionId,
    explicitTitle,
    workspacePath,
    sourcePath: filePath,
    messages,
    fallbackCreatedAt,
    fallbackUpdatedAt,
    gitBranch,
    model,
  };
}

export async function readClaudeSessionDetail(
  filePath: string,
): Promise<DiscoveredSessionDetail | null> {
  const bounded = await readJsonlDetailBounded(filePath);
  if (!bounded || bounded.records.length === 0) {
    return null;
  }
  return finalizeDiscoveredSession(
    extractClaudeSessionCore(
      bounded.records,
      filePath,
      bounded.createdAt,
      bounded.updatedAt,
      true,
    ),
  );
}

export async function prepareClaudeScan(
  customRoot: string | undefined,
  cache: FileSummaryCache,
): Promise<EnginePreparedScan> {
  const primaryRoot = resolveClaudeStorageRoot(customRoot);
  const candidateRoots = resolveClaudeStorageRoots(customRoot);

  const activeDirs: string[] = [];
  const seenDirs = new Set<string>();
  for (const root of candidateRoots) {
    const nestedProjectsDir = path.join(root, "projects");
    const effectiveDir = (await isDirectory(nestedProjectsDir))
      ? nestedProjectsDir
      : root;
    const key = process.platform === "win32" ? effectiveDir.toLowerCase() : effectiveDir;
    if (!seenDirs.has(key) && (await isDirectory(effectiveDir))) {
      seenDirs.add(key);
      activeDirs.push(effectiveDir);
    }
  }

  const detectedRoot = activeDirs[0] ?? primaryRoot;
  if (activeDirs.length === 0) {
    return {
      engine: "claude-code",
      storageRoot: detectedRoot,
      storageDetected: false,
      totalItems: 0,
      runScan: async () => ({ summaries: [], cacheHits: 0 }),
    };
  }

  const perDirLists = await Promise.all(
    activeDirs.map((dir) =>
      walkFiles(
        dir,
        (_full, name) => name.endsWith(".jsonl") && !name.startsWith("agent-"),
        2,
      ),
    ),
  );
  const jsonlFiles = Array.from(new Set(perDirLists.flat()));

  return {
    engine: "claude-code",
    storageRoot: detectedRoot,
    storageDetected: true,
    totalItems: jsonlFiles.length,
    runScan: async (onItemDone) => {
      const byId = new Map<string, DiscoveredSession>();
      let cacheHits = 0;

      await runWithConcurrency(jsonlFiles, 16, async (filePath) => {
        const { summary, fromCache } = await sampleJsonlFileSummary({
          filePath,
          cache,
          parseSummaryFromRecords: (records, fp, createdAt, updatedAt) =>
            finalizeSessionSummary(
              extractClaudeSessionCore(records, fp, createdAt, updatedAt, false),
            ),
        });
        if (fromCache) {
          cacheHits += 1;
        }
        if (summary) {
          const existing = byId.get(summary.id);
          if (!existing || Date.parse(summary.updatedAt) > Date.parse(existing.updatedAt)) {
            byId.set(summary.id, summary);
          }
          onItemDone(1);
        } else {
          onItemDone(0);
        }
      });

      return { summaries: Array.from(byId.values()), cacheHits };
    },
  };
}

export async function scanClaudeSessions(customRoot?: string): Promise<EngineScanResult> {
  const prepared = await prepareClaudeScan(customRoot, new Map());
  if (!prepared.storageDetected) {
    return {
      engine: "claude-code",
      storageRoot: prepared.storageRoot,
      storageDetected: false,
      sessions: [],
    };
  }
  const { summaries } = await prepared.runScan(() => undefined);
  const details: DiscoveredSessionDetail[] = [];
  for (const s of summaries) {
    const detail = await readClaudeSessionDetail(s.sourcePath);
    if (detail) {
      details.push(detail);
    }
  }
  return {
    engine: "claude-code",
    storageRoot: prepared.storageRoot,
    storageDetected: true,
    sessions: details,
  };
}
