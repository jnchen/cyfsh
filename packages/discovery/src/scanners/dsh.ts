import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { decompress } from "fzstd";
import type {
  DiscoveredMessage,
  DiscoveredSession,
  DiscoveredSessionDetail,
  DiscoveredToolCallSummary,
} from "@cyfsh/protocol";
import {
  asNonEmptyString,
  type EnginePreparedScan,
  type EngineScanResult,
  type FileSummaryCache,
  finalizeDiscoveredSession,
  finalizeSessionSummary,
  isDirectory,
  isJsonRecord,
  isRegularFile,
  type JsonRecord,
  parseJsonlRecords,
  parseTimestampToIso,
  readJsonlDetailBounded,
  runWithConcurrency,
  safeStatDates,
  sampleJsonlFileSummary,
  summarizeThinking,
  summarizeToolCall,
  toSessionSummary,
  walkFiles,
} from "./common.js";
import {
  computeSqliteSignature,
  type SqliteSummaryCache,
  withReadOnlySqlite,
} from "./opencode.js";

type SqlRow = Record<string, SQLOutputValue>;

export function resolveDshStorageRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim().length > 0) {
    return path.resolve(customRoot);
  }
  const dshHome = asNonEmptyString(process.env.DSH_HOME);
  if (dshHome) {
    return path.resolve(dshHome);
  }
  return path.join(os.homedir(), ".dsh");
}

function stripDshSessionExtensions(fileName: string): string {
  if (fileName.endsWith(".jsonl.zst")) {
    return fileName.slice(0, -".jsonl.zst".length);
  }
  if (fileName.endsWith(".json.zst")) {
    return fileName.slice(0, -".json.zst".length);
  }
  if (fileName.endsWith(".zst")) {
    return fileName.slice(0, -".zst".length);
  }
  if (fileName.endsWith(".jsonl")) {
    return fileName.slice(0, -".jsonl".length);
  }
  if (fileName.endsWith(".json")) {
    return fileName.slice(0, -".json".length);
  }
  return fileName;
}

function extractDshToolCalls(
  rec: JsonRecord,
  includeDetails: boolean,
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
            ? summarizeToolCall(name, item.input ?? item.arguments ?? item.args ?? item.summary)
            : { name, summary: name },
        );
      }
    }
  }

  if (Array.isArray(rec.content)) {
    for (const block of rec.content) {
      if (isJsonRecord(block) && asNonEmptyString(block.type) === "tool_use") {
        const name = asNonEmptyString(block.name) ?? "tool";
        calls.push(
          includeDetails ? summarizeToolCall(name, block.input) : { name, summary: name },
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
} {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];

  if (includeDetails) {
    const directReasoning =
      asNonEmptyString(rec.reasoning_content) ??
      asNonEmptyString(rec.reasoningContent) ??
      asNonEmptyString(rec.thinking);
    if (directReasoning) {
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
      if (bType === "text" || !bType) {
        const t = asNonEmptyString(block.text) ?? asNonEmptyString(block.content);
        if (t) {
          textParts.push(t);
        }
      } else if (includeDetails && (bType === "thinking" || bType === "reasoning")) {
        const th = asNonEmptyString(block.thinking) ?? asNonEmptyString(block.text);
        if (th) {
          thinkingParts.push(th);
        }
      }
    }
  } else {
    const fallbackText = asNonEmptyString(rec.text) ?? asNonEmptyString(rec.message);
    if (fallbackText) {
      textParts.push(fallbackText);
    }
  }

  return {
    text: textParts.join("\n").trim(),
    thinking: thinkingParts.join("\n").trim(),
  };
}

function extractDshSessionCore(
  records: JsonRecord[],
  filePath: string,
  fallbackCreatedAt: string,
  fallbackUpdatedAt: string,
  includeDetails: boolean,
) {
  let rawSessionId = stripDshSessionExtensions(path.basename(filePath));
  let workspacePath = "";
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

    const recType = asNonEmptyString(rec.type);
    if (
      recType === "session_meta" ||
      recType === "session_start" ||
      recType === "meta" ||
      recType === "init"
    ) {
      const metaId = asNonEmptyString(rec.id) ?? asNonEmptyString(rec.sessionId);
      if (metaId) {
        rawSessionId = metaId;
      }
      const metaTitle = asNonEmptyString(rec.title) ?? asNonEmptyString(rec.topic);
      if (metaTitle) {
        explicitTitle = metaTitle;
      }
      if (isJsonRecord(rec.payload)) {
        const p = rec.payload;
        rawSessionId = asNonEmptyString(p.id) ?? asNonEmptyString(p.sessionId) ?? rawSessionId;
        workspacePath =
          workspacePath ||
          asNonEmptyString(p.cwd) ||
          asNonEmptyString(p.workdir) ||
          "";
        gitBranch =
          gitBranch ??
          asNonEmptyString(p.gitBranch) ??
          (isJsonRecord(p.git) ? asNonEmptyString(p.git.branch) : undefined);
        model = model ?? asNonEmptyString(p.model);
        explicitTitle = explicitTitle ?? asNonEmptyString(p.title);
      }
      continue;
    }

    const sourceObj = isJsonRecord(rec.message)
      ? rec.message
      : isJsonRecord(rec.payload)
        ? rec.payload
        : rec;

    const rawRole =
      asNonEmptyString(sourceObj.role) ??
      (recType === "user" || recType === "user_message"
        ? "user"
        : recType === "assistant" || recType === "assistant_message"
          ? "assistant"
          : undefined);

    if (rawRole !== "user" && rawRole !== "assistant" && rawRole !== "system") {
      continue;
    }

    const { text, thinking } = extractDshTextAndThinking(sourceObj, includeDetails);
    const toolCalls = extractDshToolCalls(sourceObj, includeDetails);

    let finalContent = text;
    if (!finalContent && toolCalls.length > 0 && rawRole === "assistant") {
      finalContent = `[调用工具: ${toolCalls.map((t) => t.name).join(", ")}]`;
    }
    if (!finalContent) {
      continue;
    }

    const timestamp = parseTimestampToIso(
      rec.timestamp ?? rec.created_at ?? sourceObj.timestamp,
      fallbackUpdatedAt,
    );
    const thinkingSummary = includeDetails ? summarizeThinking(thinking) : undefined;
    const msgId =
      asNonEmptyString(rec.id) ??
      asNonEmptyString(sourceObj.id) ??
      `${rawSessionId}-ev-${idx + 1}`;

    messages.push({
      id: msgId,
      role: rawRole,
      content: finalContent,
      timestamp,
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(includeDetails && toolCalls.length > 0 ? { toolCalls } : {}),
    });
  }

  return {
    engine: "dsh" as const,
    rawSessionId,
    explicitTitle,
    workspacePath: workspacePath || "/unknown-workspace",
    sourcePath: filePath,
    messages,
    fallbackCreatedAt,
    fallbackUpdatedAt,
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
): DiscoveredSessionDetail[] {
  const tableRows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as SqlRow[];
  const tableNames = new Set(
    tableRows
      .map((r) => sqlCellString(r.name))
      .filter((name): name is string => Boolean(name)),
  );

  const sessionTable = ["sessions", "session", "dsh_sessions"].find((t) =>
    tableNames.has(t),
  );
  if (!sessionTable) {
    return [];
  }

  const msgTable = ["messages", "message", "events", "dsh_events", "dsh_messages"].find(
    (t) => tableNames.has(t),
  );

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

    let parsedData: JsonRecord | undefined;
    const rawDataStr = sqlCellString(sRow.data) ?? sqlCellString(sRow.payload);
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

    const workspacePath =
      sqlCellString(sRow.cwd) ??
      sqlCellString(sRow.workdir) ??
      sqlCellString(sRow.workspace_path) ??
      asNonEmptyString(parsedData?.cwd) ??
      "/unknown-workspace";
    const explicitTitle =
      sqlCellString(sRow.title) ?? asNonEmptyString(parsedData?.title);
    const gitBranch =
      sqlCellString(sRow.git_branch) ??
      sqlCellString(sRow.branch) ??
      asNonEmptyString(parsedData?.gitBranch);
    const model =
      sqlCellString(sRow.model) ?? asNonEmptyString(parsedData?.model);
    const createdIso = parseTimestampToIso(
      sRow.created_at ?? sRow.time_created,
      fallbackIso,
    );
    const updatedIso = parseTimestampToIso(
      sRow.updated_at ?? sRow.time_updated,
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
      const cPayloadStr = sqlCellString(cRow.data) ?? sqlCellString(cRow.payload);
      if (cPayloadStr && cPayloadStr.startsWith("{")) {
        try {
          const cObj: unknown = JSON.parse(cPayloadStr);
          if (isJsonRecord(cObj)) {
            eventRecords.push(cObj);
            continue;
          }
        } catch {
          // Fall through to flat columns
        }
      }
      eventRecords.push({
        id: sqlCellString(cRow.id),
        role: sqlCellString(cRow.role) ?? sqlCellString(cRow.type),
        content: sqlCellString(cRow.content) ?? sqlCellString(cRow.text),
        reasoning_content:
          sqlCellString(cRow.reasoning_content) ?? sqlCellString(cRow.thinking),
        timestamp: cRow.created_at ?? cRow.timestamp,
      });
    }

    const header: JsonRecord = {
      type: "session_meta",
      id: rawSessionId,
      cwd: workspacePath,
      gitBranch,
      model,
      title: explicitTitle,
    };
    const detail = finalizeDiscoveredSession(
      extractDshSessionCore(
        [header, ...eventRecords],
        dbPath,
        createdIso,
        updatedIso,
        Boolean(targetRawId),
      ),
    );
    if (detail) {
      results.push(detail);
    }
  }

  return results;
}

async function parseDshNonPlainFile(
  filePath: string,
  includeDetails: boolean,
): Promise<DiscoveredSessionDetail | null> {
  const { createdAt, updatedAt } = await safeStatDates(filePath);
  const textDecoder = new TextDecoder("utf-8");
  let textContent: string;
  if (filePath.endsWith(".zst")) {
    const compressedBuf = await fsp.readFile(filePath);
    const decompressed = decompress(new Uint8Array(compressedBuf));
    textContent = textDecoder.decode(decompressed);
  } else {
    textContent = await fsp.readFile(filePath, "utf8");
  }

  const trimmed = textContent.trim();
  if (!trimmed) {
    return null;
  }

  if (
    (filePath.endsWith(".json") || filePath.endsWith(".json.zst")) &&
    !trimmed.includes("\n{")
  ) {
    const doc: unknown = JSON.parse(trimmed);
    if (isJsonRecord(doc)) {
      return finalizeDiscoveredSession(
        extractDshSessionCore(
          buildDshRecordsFromJsonDoc(doc),
          filePath,
          createdAt,
          updatedAt,
          includeDetails,
        ),
      );
    }
  }

  const records = parseJsonlRecords(textContent);
  return finalizeDiscoveredSession(
    extractDshSessionCore(records, filePath, createdAt, updatedAt, includeDetails),
  );
}

export async function readDshSessionDetail(
  sourcePath: string,
  rawSessionId: string,
): Promise<DiscoveredSessionDetail | null> {
  if (sourcePath.endsWith(".db") || sourcePath.endsWith(".sqlite")) {
    if (!(await isRegularFile(sourcePath))) {
      return null;
    }
    const { updatedAt } = await safeStatDates(sourcePath);
    const rows = await withReadOnlySqlite(sourcePath, (db) =>
      extractSessionsFromDshSqlite(db, sourcePath, updatedAt, rawSessionId),
    ).catch(() => []);
    return rows[0] ?? null;
  }

  if (sourcePath.endsWith(".jsonl")) {
    const bounded = await readJsonlDetailBounded(sourcePath);
    if (!bounded || bounded.records.length === 0) {
      return null;
    }
    return finalizeDiscoveredSession(
      extractDshSessionCore(
        bounded.records,
        sourcePath,
        bounded.createdAt,
        bounded.updatedAt,
        true,
      ),
    );
  }

  return parseDshNonPlainFile(sourcePath, true).catch(() => null);
}

export async function prepareDshScan(
  customRoot: string | undefined,
  fileCache: FileSummaryCache,
  sqliteCache: SqliteSummaryCache,
): Promise<EnginePreparedScan> {
  const baseRoot = resolveDshStorageRoot(customRoot);

  if (
    (baseRoot.endsWith(".db") || baseRoot.endsWith(".sqlite")) &&
    (await isRegularFile(baseRoot))
  ) {
    return {
      engine: "dsh",
      storageRoot: baseRoot,
      storageDetected: true,
      totalItems: 1,
      runScan: async (onItemDone) => {
        const sig = await computeSqliteSignature(baseRoot);
        const cached = sig ? sqliteCache.get(baseRoot) : undefined;
        if (cached && cached.signature === sig) {
          onItemDone(cached.summaries.length);
          return { summaries: cached.summaries, cacheHits: 1 };
        }
        const { updatedAt } = await safeStatDates(baseRoot);
        const details = await withReadOnlySqlite(baseRoot, (db) =>
          extractSessionsFromDshSqlite(db, baseRoot, updatedAt),
        ).catch(() => []);
        const summaries = details.map((d) => toSessionSummary(d));
        if (sig) {
          sqliteCache.set(baseRoot, { signature: sig, summaries });
        }
        onItemDone(summaries.length);
        return { summaries, cacheHits: 0 };
      },
    };
  }

  const sessionsSubdir = path.join(baseRoot, "sessions");
  const hasSessionsSubdir = await isDirectory(sessionsSubdir);
  const hasBaseDir = await isDirectory(baseRoot);
  const dataDbPath = path.join(baseRoot, "data.db");
  const hasDataDb = await isRegularFile(dataDbPath);

  if (!hasBaseDir && !hasSessionsSubdir && !hasDataDb) {
    return {
      engine: "dsh",
      storageRoot: sessionsSubdir,
      storageDetected: false,
      totalItems: 0,
      runScan: async () => ({ summaries: [], cacheHits: 0 }),
    };
  }

  const scanDir = hasSessionsSubdir ? sessionsSubdir : baseRoot;
  const candidateFiles = (await isDirectory(scanDir))
    ? await walkFiles(
        scanDir,
        (_full, name) =>
          name.endsWith(".jsonl") ||
          name.endsWith(".jsonl.zst") ||
          name.endsWith(".zst") ||
          name.endsWith(".json"),
        4,
      )
    : [];

  const totalItems = candidateFiles.length + (hasDataDb ? 1 : 0);

  return {
    engine: "dsh",
    storageRoot: hasSessionsSubdir ? sessionsSubdir : baseRoot,
    storageDetected: true,
    totalItems,
    runScan: async (onItemDone) => {
      const sessionMap = new Map<string, DiscoveredSession>();
      let cacheHits = 0;

      await runWithConcurrency(candidateFiles, 16, async (filePath) => {
        try {
          if (filePath.endsWith(".jsonl")) {
            const { summary, fromCache } = await sampleJsonlFileSummary({
              filePath,
              cache: fileCache,
              parseSummaryFromRecords: (records, fp, createdAt, updatedAt) =>
                finalizeSessionSummary(
                  extractDshSessionCore(records, fp, createdAt, updatedAt, false),
                ),
            });
            if (fromCache) cacheHits += 1;
            if (summary && !sessionMap.has(summary.rawSessionId)) {
              sessionMap.set(summary.rawSessionId, summary);
              onItemDone(1);
            } else {
              onItemDone(0);
            }
            return;
          }

          const stat = await fsp.stat(filePath);
          const cached = fileCache.get(filePath);
          let summary: DiscoveredSession | null;
          if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            summary = cached.summary;
            cacheHits += 1;
          } else {
            const detail = await parseDshNonPlainFile(filePath, false);
            summary = detail ? toSessionSummary(detail) : null;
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

      if (hasDataDb) {
        try {
          const sig = await computeSqliteSignature(dataDbPath);
          const cached = sig ? sqliteCache.get(dataDbPath) : undefined;
          let dbSummaries: DiscoveredSession[];
          if (cached && cached.signature === sig) {
            dbSummaries = cached.summaries;
            cacheHits += 1;
          } else {
            const { updatedAt } = await safeStatDates(dataDbPath);
            const details = await withReadOnlySqlite(dataDbPath, (db) =>
              extractSessionsFromDshSqlite(db, dataDbPath, updatedAt),
            );
            dbSummaries = details.map((d) => toSessionSummary(d));
            if (sig) {
              sqliteCache.set(dataDbPath, { signature: sig, summaries: dbSummaries });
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
