import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type {
  DiscoveredMessage,
  DiscoveredSessionDetail,
  DiscoveredToolCallSummary,
} from "@sideport/protocol";
import {
  asNonEmptyString,
  decodeEncodedCwd,
  type EngineScanResult,
  finalizeDiscoveredSession,
  isDirectory,
  isJsonRecord,
  type JsonRecord,
  parseJsonlRecords,
  parseTimestampToIso,
  safeStatDates,
  summarizeThinking,
  summarizeToolCall,
  walkFiles,
} from "./common.js";

export function resolveClaudeStorageRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim().length > 0) {
    return path.resolve(customRoot);
  }
  const configDir = asNonEmptyString(process.env.CLAUDE_CONFIG_DIR);
  if (configDir) {
    return path.join(configDir, "projects");
  }
  return path.join(os.homedir(), ".claude", "projects");
}

function extractClaudeBlocks(content: unknown): {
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
      const thought = asNonEmptyString(item.thinking) ?? asNonEmptyString(item.text);
      if (thought) {
        thinkingParts.push(thought);
      }
    } else if (blockType === "tool_use") {
      const name = asNonEmptyString(item.name) ?? "tool";
      toolCalls.push(summarizeToolCall(name, item.input));
    } else if (blockType === "tool_result") {
      toolResultCount += 1;
    }
  }

  const hasOnlyToolResult =
    toolResultCount > 0 && textParts.length === 0 && toolCalls.length === 0;
  return { textParts, thinkingParts, toolCalls, hasOnlyToolResult };
}

function parseClaudeSessionRecords(
  records: JsonRecord[],
  filePath: string,
  fallbackCreatedAt: string,
  fallbackUpdatedAt: string,
): DiscoveredSessionDetail | null {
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

    if (rec.isMeta === true) {
      continue;
    }

    const nestedMsg = isJsonRecord(rec.message) ? rec.message : undefined;
    const roleRaw =
      asNonEmptyString(nestedMsg?.role) ??
      (recordType === "user" || recordType === "assistant" || recordType === "system"
        ? recordType
        : asNonEmptyString(rec.role));

    if (roleRaw !== "user" && roleRaw !== "assistant" && roleRaw !== "system") {
      continue;
    }

    const msgModel = asNonEmptyString(nestedMsg?.model) ?? asNonEmptyString(rec.model);
    if (msgModel) {
      model = msgModel;
    }

    const rawContent = nestedMsg ? nestedMsg.content : rec.content;
    const { textParts, thinkingParts, toolCalls, hasOnlyToolResult } =
      extractClaudeBlocks(rawContent);

    if (hasOnlyToolResult) {
      continue;
    }

    const directThinking =
      asNonEmptyString(rec.thinking) ?? asNonEmptyString(nestedMsg?.thinking);
    if (directThinking) {
      thinkingParts.push(directThinking);
    }

    let contentText = textParts.join("\n").trim();
    if (!contentText && toolCalls.length > 0 && roleRaw === "assistant") {
      contentText = `[调用工具: ${toolCalls.map((t) => t.name).join(", ")}]`;
    }
    if (!contentText) {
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
    const thinkingSummary = summarizeThinking(thinkingParts.join("\n"));

    messages.push({
      id: msgId,
      role: roleRaw,
      content: contentText,
      timestamp,
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    });
  }

  const workspacePath =
    explicitCwd ??
    (parentDirName && parentDirName !== "projects"
      ? decodeEncodedCwd(parentDirName)
      : "/unknown-workspace");

  return finalizeDiscoveredSession({
    engine: "claude-code",
    rawSessionId,
    explicitTitle,
    workspacePath,
    sourcePath: filePath,
    messages,
    fallbackCreatedAt,
    fallbackUpdatedAt,
    gitBranch,
    model,
  });
}

export async function scanClaudeSessions(customRoot?: string): Promise<EngineScanResult> {
  const storageRoot = resolveClaudeStorageRoot(customRoot);
  const nestedProjectsDir = path.join(storageRoot, "projects");
  const effectiveDir = (await isDirectory(nestedProjectsDir))
    ? nestedProjectsDir
    : storageRoot;
  const storageDetected = await isDirectory(effectiveDir);

  if (!storageDetected) {
    return {
      engine: "claude-code",
      storageRoot,
      storageDetected: false,
      sessions: [],
    };
  }

  const jsonlFiles = await walkFiles(
    effectiveDir,
    (_full, name) => name.endsWith(".jsonl") && !name.startsWith("agent-"),
    4,
  );

  const sessions: DiscoveredSessionDetail[] = [];
  for (const filePath of jsonlFiles) {
    try {
      const raw = await fsp.readFile(filePath, "utf8");
      const records = parseJsonlRecords(raw);
      if (records.length === 0) {
        continue;
      }
      const { createdAt, updatedAt } = await safeStatDates(filePath);
      const parsed = parseClaudeSessionRecords(records, filePath, createdAt, updatedAt);
      if (parsed) {
        sessions.push(parsed);
      }
    } catch {
      // Skip unreadable session files gracefully
    }
  }

  return {
    engine: "claude-code",
    storageRoot,
    storageDetected: true,
    sessions,
  };
}
