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

export function resolveCodeBuddyStorageRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim().length > 0) {
    return path.resolve(customRoot);
  }
  const configDir = asNonEmptyString(process.env.CODEBUDDY_CONFIG_DIR);
  if (configDir) {
    return path.join(configDir, "projects");
  }
  return path.join(os.homedir(), ".codebuddy", "projects");
}

function extractCodeBuddyContent(
  rawContent: unknown,
  container: JsonRecord,
  includeDetails: boolean,
): {
  text: string;
  thinking: string;
  toolCalls: DiscoveredToolCallSummary[];
  isOnlyToolResult: boolean;
} {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const toolCalls: DiscoveredToolCallSummary[] = [];

  if (includeDetails) {
    const directThinking =
      asNonEmptyString(container.reasoning_content) ??
      asNonEmptyString(container.thinking);
    if (directThinking) {
      thinkingParts.push(directThinking);
    }
  }

  let toolResultCount = 0;

  if (typeof rawContent === "string") {
    if (rawContent.trim().length > 0) {
      textParts.push(rawContent.trim());
    }
  } else if (Array.isArray(rawContent)) {
    for (const block of rawContent) {
      if (!isJsonRecord(block)) {
        continue;
      }
      const bType = asNonEmptyString(block.type);
      if (bType === "text" || !bType) {
        const txt = asNonEmptyString(block.text) ?? asNonEmptyString(block.content);
        if (txt) {
          textParts.push(txt);
        }
      } else if (bType === "thinking" || bType === "reasoning") {
        if (includeDetails) {
          const th = asNonEmptyString(block.thinking) ?? asNonEmptyString(block.text);
          if (th) {
            thinkingParts.push(th);
          }
        }
      } else if (bType === "tool_use" || bType === "tool_call") {
        const name = asNonEmptyString(block.name) ?? "tool";
        toolCalls.push(
          includeDetails
            ? summarizeToolCall(name, block.input ?? block.arguments)
            : { name, summary: name },
        );
      } else if (bType === "tool_result") {
        toolResultCount += 1;
      }
    }
  }

  const rawToolList =
    (Array.isArray(container.toolCalls) ? container.toolCalls : undefined) ??
    (Array.isArray(container.tool_calls) ? container.tool_calls : undefined);
  if (rawToolList) {
    for (const item of rawToolList) {
      if (!isJsonRecord(item)) {
        continue;
      }
      if (isJsonRecord(item.function)) {
        const fnName = asNonEmptyString(item.function.name) ?? "tool";
        toolCalls.push(
          includeDetails
            ? summarizeToolCall(fnName, item.function.arguments)
            : { name: fnName, summary: fnName },
        );
      } else {
        const name = asNonEmptyString(item.name) ?? "tool";
        toolCalls.push(
          includeDetails
            ? summarizeToolCall(name, item.input ?? item.arguments ?? item.args)
            : { name, summary: name },
        );
      }
    }
  }

  const isOnlyToolResult =
    toolResultCount > 0 && textParts.length === 0 && toolCalls.length === 0;

  return {
    text: textParts.join("\n").trim(),
    thinking: thinkingParts.join("\n").trim(),
    toolCalls,
    isOnlyToolResult,
  };
}

function extractCodeBuddySessionCore(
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

    const sId =
      asNonEmptyString(rec.sessionId) ??
      asNonEmptyString(rec.session_id);
    if (sId) {
      rawSessionId = sId;
    }

    const lineCwd =
      asNonEmptyString(rec.cwd) ??
      asNonEmptyString(rec.workspacePath) ??
      asNonEmptyString(rec.projectPath) ??
      asNonEmptyString(rec.workdir);
    if (lineCwd && !explicitCwd) {
      explicitCwd = lineCwd;
    }

    const lineBranch =
      asNonEmptyString(rec.gitBranch) ??
      asNonEmptyString(rec.git_branch) ??
      asNonEmptyString(rec.branch);
    if (lineBranch && !gitBranch) {
      gitBranch = lineBranch;
    }

    const recType = asNonEmptyString(rec.type);
    if (recType === "summary" || recType === "session_meta" || recType === "meta") {
      explicitTitle =
        asNonEmptyString(rec.summary) ??
        asNonEmptyString(rec.title) ??
        explicitTitle;
      const metaId = asNonEmptyString(rec.id);
      if (metaId && recType !== "summary") {
        rawSessionId = metaId;
      }
      const metaModel = asNonEmptyString(rec.model);
      if (metaModel) {
        model = metaModel;
      }
      continue;
    }

    const nestedMsg = isJsonRecord(rec.message) ? rec.message : undefined;
    const container = nestedMsg ?? rec;
    const role =
      asNonEmptyString(container.role) ??
      (recType === "user" || recType === "assistant" || recType === "system"
        ? recType
        : undefined);

    if (role !== "user" && role !== "assistant" && role !== "system") {
      continue;
    }

    const msgModel =
      asNonEmptyString(container.model) ?? asNonEmptyString(rec.model);
    if (msgModel) {
      model = msgModel;
    }

    const { text, thinking, toolCalls, isOnlyToolResult } =
      extractCodeBuddyContent(container.content ?? rec.content, container, includeDetails);

    if (isOnlyToolResult) {
      continue;
    }

    let finalContent = text;
    if (!finalContent && toolCalls.length > 0 && role === "assistant") {
      finalContent = `[调用工具: ${toolCalls.map((t) => t.name).join(", ")}]`;
    }
    if (!finalContent) {
      continue;
    }

    const timestamp = parseTimestampToIso(
      rec.timestamp ?? rec.createdAt ?? container.timestamp,
      fallbackUpdatedAt,
    );
    const thinkingSummary = includeDetails ? summarizeThinking(thinking) : undefined;
    const msgId =
      asNonEmptyString(rec.uuid) ??
      asNonEmptyString(container.id) ??
      asNonEmptyString(rec.id) ??
      `${rawSessionId}-cb-${idx + 1}`;

    messages.push({
      id: msgId,
      role,
      content: finalContent,
      timestamp,
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(includeDetails && toolCalls.length > 0 ? { toolCalls } : {}),
    });
  }

  const workspacePath =
    explicitCwd ??
    (parentDirName && parentDirName !== "projects"
      ? decodeEncodedCwd(parentDirName)
      : "/unknown-workspace");

  return {
    engine: "codebuddy" as const,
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

export async function readCodeBuddySessionDetail(
  filePath: string,
): Promise<DiscoveredSessionDetail | null> {
  const bounded = await readJsonlDetailBounded(filePath);
  if (!bounded || bounded.records.length === 0) {
    return null;
  }
  return finalizeDiscoveredSession(
    extractCodeBuddySessionCore(
      bounded.records,
      filePath,
      bounded.createdAt,
      bounded.updatedAt,
      true,
    ),
  );
}

export async function prepareCodeBuddyScan(
  customRoot: string | undefined,
  cache: FileSummaryCache,
): Promise<EnginePreparedScan> {
  const storageRoot = resolveCodeBuddyStorageRoot(customRoot);
  const nestedProjectsDir = path.join(storageRoot, "projects");
  const effectiveDir = (await isDirectory(nestedProjectsDir))
    ? nestedProjectsDir
    : storageRoot;
  const storageDetected = await isDirectory(effectiveDir);

  if (!storageDetected) {
    return {
      engine: "codebuddy",
      storageRoot,
      storageDetected: false,
      totalItems: 0,
      runScan: async () => ({ summaries: [], cacheHits: 0 }),
    };
  }

  const jsonlFiles = await walkFiles(
    effectiveDir,
    (_full, name) => name.endsWith(".jsonl"),
    4,
  );

  return {
    engine: "codebuddy",
    storageRoot,
    storageDetected: true,
    totalItems: jsonlFiles.length,
    runScan: async (onItemDone) => {
      const summaries: DiscoveredSession[] = [];
      let cacheHits = 0;

      await runWithConcurrency(jsonlFiles, 16, async (filePath) => {
        const { summary, fromCache } = await sampleJsonlFileSummary({
          filePath,
          cache,
          parseSummaryFromRecords: (records, fp, createdAt, updatedAt) =>
            finalizeSessionSummary(
              extractCodeBuddySessionCore(records, fp, createdAt, updatedAt, false),
            ),
        });
        if (fromCache) {
          cacheHits += 1;
        }
        if (summary) {
          summaries.push(summary);
          onItemDone(1);
        } else {
          onItemDone(0);
        }
      });

      return { summaries, cacheHits };
    },
  };
}

export async function scanCodeBuddySessions(
  customRoot?: string,
): Promise<EngineScanResult> {
  const prepared = await prepareCodeBuddyScan(customRoot, new Map());
  if (!prepared.storageDetected) {
    return {
      engine: "codebuddy",
      storageRoot: prepared.storageRoot,
      storageDetected: false,
      sessions: [],
    };
  }
  const { summaries } = await prepared.runScan(() => undefined);
  const details: DiscoveredSessionDetail[] = [];
  for (const s of summaries) {
    const detail = await readCodeBuddySessionDetail(s.sourcePath);
    if (detail) {
      details.push(detail);
    }
  }
  return {
    engine: "codebuddy",
    storageRoot: prepared.storageRoot,
    storageDetected: true,
    sessions: details,
  };
}
