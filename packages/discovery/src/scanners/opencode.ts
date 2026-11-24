import * as crypto from "node:crypto";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type {
  DiscoveredMessage,
  DiscoveredSessionDetail,
  DiscoveredToolCallSummary,
} from "@sideport/protocol";
import {
  asNonEmptyString,
  type EngineScanResult,
  finalizeDiscoveredSession,
  isDirectory,
  isJsonRecord,
  isRegularFile,
  type JsonRecord,
  parseTimestampToIso,
  safeStatDates,
  summarizeThinking,
  summarizeToolCall,
  walkFiles,
} from "./common.js";

type SqlRow = Record<string, SQLOutputValue>;

interface ProbePaths {
  primaryRoot: string;
  dbCandidates: string[];
  legacySessionDirs: string[];
}

export function resolveOpenCodePaths(customRoot?: string): ProbePaths {
  if (customRoot && customRoot.trim().length > 0) {
    const resolved = path.resolve(customRoot);
    if (resolved.endsWith(".db") || resolved.endsWith(".sqlite")) {
      const parent = path.dirname(resolved);
      return {
        primaryRoot: resolved,
        dbCandidates: [resolved],
        legacySessionDirs: [path.join(parent, "storage", "session")],
      };
    }
    return {
      primaryRoot: resolved,
      dbCandidates: [
        path.join(resolved, "opencode.db"),
        path.join(resolved, "opencode", "opencode.db"),
      ],
      legacySessionDirs: [
        path.join(resolved, "storage", "session"),
        path.join(resolved, "session"),
        path.join(resolved, "opencode", "storage", "session"),
      ],
    };
  }

  const dbCandidates: string[] = [];
  const legacySessionDirs: string[] = [];

  const addBaseDir = (baseDir: string | undefined): void => {
    if (!baseDir) {
      return;
    }
    const opencodeDir = path.join(baseDir, "opencode");
    dbCandidates.push(path.join(opencodeDir, "opencode.db"));
    legacySessionDirs.push(path.join(opencodeDir, "storage", "session"));
  };

  addBaseDir(asNonEmptyString(process.env.XDG_DATA_HOME));
  addBaseDir(path.join(os.homedir(), ".local", "share"));
  addBaseDir(asNonEmptyString(process.env.LOCALAPPDATA));
  addBaseDir(asNonEmptyString(process.env.APPDATA));

  const primaryRoot =
    dbCandidates[0] ?? path.join(os.homedir(), ".local", "share", "opencode", "opencode.db");

  return { primaryRoot, dbCandidates, legacySessionDirs };
}

function sqlValToString(val: SQLOutputValue | undefined): string | undefined {
  if (typeof val === "string") {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof val === "number" || typeof val === "bigint") {
    return String(val);
  }
  return undefined;
}

function parseJsonColumn(val: SQLOutputValue | undefined): JsonRecord | undefined {
  if (typeof val !== "string" || !val.trim().startsWith("{")) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(val);
    return isJsonRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function withReadOnlySqlite<T>(
  dbPath: string,
  reader: (db: DatabaseSync) => T,
): Promise<T> {
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1500 });
    try {
      return reader(db);
    } finally {
      db.close();
    }
  } catch {
    // Fallback: copy read-only snapshot to os.tmpdir() if WAL/file lock is held by active daemon
    const snapDir = path.join(
      os.tmpdir(),
      `sideport-sqlite-snap-${crypto.randomUUID()}`,
    );
    await fsp.mkdir(snapDir, { recursive: true });
    const snapDbPath = path.join(snapDir, path.basename(dbPath));
    try {
      await fsp.copyFile(dbPath, snapDbPath);
      for (const suffix of ["-wal", "-shm"]) {
        const sidecar = `${dbPath}${suffix}`;
        if (await isRegularFile(sidecar)) {
          await fsp.copyFile(sidecar, `${snapDbPath}${suffix}`);
        }
      }
      const snapDb = new DatabaseSync(snapDbPath, { readOnly: true, timeout: 1500 });
      try {
        return reader(snapDb);
      } finally {
        snapDb.close();
      }
    } finally {
      await fsp.rm(snapDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

function queryTableRows(db: DatabaseSync, tableName: string): SqlRow[] {
  const tableCheck = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as SqlRow | undefined;
  if (!tableCheck) {
    return [];
  }
  return db.prepare(`SELECT * FROM "${tableName}"`).all() as SqlRow[];
}

interface ParsedProjectInfo {
  worktree: string;
  gitBranch?: string;
}

function extractSessionsFromOpenCodeDb(
  db: DatabaseSync,
  dbPath: string,
  fallbackIso: string,
): DiscoveredSessionDetail[] {
  const projectRows = queryTableRows(db, "project");
  const sessionRows = queryTableRows(db, "session");
  const messageRows = queryTableRows(db, "message");
  const partRows = queryTableRows(db, "part");

  if (sessionRows.length === 0) {
    return [];
  }

  const projectsById = new Map<string, ParsedProjectInfo>();
  for (const pRow of projectRows) {
    const pId = sqlValToString(pRow.id);
    if (!pId) {
      continue;
    }
    const pData = parseJsonColumn(pRow.data);
    const worktree =
      sqlValToString(pRow.worktree) ??
      sqlValToString(pRow.directory) ??
      sqlValToString(pRow.cwd) ??
      sqlValToString(pRow.path) ??
      asNonEmptyString(pData?.worktree) ??
      asNonEmptyString(pData?.directory) ??
      "";
    const gitBranch =
      sqlValToString(pRow.git_branch) ??
      sqlValToString(pRow.branch) ??
      asNonEmptyString(pData?.branch);
    projectsById.set(pId, {
      worktree,
      ...(gitBranch ? { gitBranch } : {}),
    });
  }

  // Group parts by message_id
  const partsByMessageId = new Map<string, SqlRow[]>();
  for (const partRow of partRows) {
    const pData = parseJsonColumn(partRow.data);
    const msgId =
      sqlValToString(partRow.message_id) ??
      sqlValToString(partRow.messageID) ??
      asNonEmptyString(pData?.messageID) ??
      asNonEmptyString(pData?.message_id);
    if (!msgId) {
      continue;
    }
    const bucket = partsByMessageId.get(msgId);
    if (bucket) {
      bucket.push(partRow);
    } else {
      partsByMessageId.set(msgId, [partRow]);
    }
  }

  // Group messages by session_id
  const messagesBySessionId = new Map<string, SqlRow[]>();
  for (const msgRow of messageRows) {
    const mData = parseJsonColumn(msgRow.data);
    const sId =
      sqlValToString(msgRow.session_id) ??
      sqlValToString(msgRow.sessionID) ??
      asNonEmptyString(mData?.sessionID) ??
      asNonEmptyString(mData?.session_id);
    if (!sId) {
      continue;
    }
    const bucket = messagesBySessionId.get(sId);
    if (bucket) {
      bucket.push(msgRow);
    } else {
      messagesBySessionId.set(sId, [msgRow]);
    }
  }

  const results: DiscoveredSessionDetail[] = [];

  for (const sRow of sessionRows) {
    const rawSessionId = sqlValToString(sRow.id);
    if (!rawSessionId) {
      continue;
    }
    const sData = parseJsonColumn(sRow.data);
    const projectId =
      sqlValToString(sRow.project_id) ??
      sqlValToString(sRow.projectID) ??
      asNonEmptyString(sData?.projectID) ??
      asNonEmptyString(sData?.project_id);
    const projectInfo = projectId ? projectsById.get(projectId) : undefined;

    const workspacePath =
      sqlValToString(sRow.directory) ??
      sqlValToString(sRow.cwd) ??
      sqlValToString(sRow.workspace_path) ??
      asNonEmptyString(sData?.directory) ??
      asNonEmptyString(sData?.cwd) ??
      projectInfo?.worktree ??
      "/unknown-workspace";

    const explicitTitle =
      sqlValToString(sRow.title) ?? asNonEmptyString(sData?.title);

    const gitBranch =
      sqlValToString(sRow.git_branch) ??
      sqlValToString(sRow.branch) ??
      asNonEmptyString(sData?.gitBranch) ??
      projectInfo?.gitBranch;

    let sessionModel =
      sqlValToString(sRow.model) ?? asNonEmptyString(sData?.modelID);

    const sTimeObj = isJsonRecord(sData?.time) ? sData.time : undefined;
    const sessionCreatedIso = parseTimestampToIso(
      sRow.time_created ?? sRow.created_at ?? sTimeObj?.created,
      fallbackIso,
    );
    const sessionUpdatedIso = parseTimestampToIso(
      sRow.time_updated ?? sRow.updated_at ?? sTimeObj?.updated,
      sessionCreatedIso,
    );

    const sMsgRows = messagesBySessionId.get(rawSessionId) ?? [];
    sMsgRows.sort((a, b) => {
      const aTime = Number(a.time_created ?? a.created_at ?? 0);
      const bTime = Number(b.time_created ?? b.created_at ?? 0);
      if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
        return aTime - bTime;
      }
      return 0;
    });

    const parsedMessages: DiscoveredMessage[] = [];

    for (let mIdx = 0; mIdx < sMsgRows.length; mIdx += 1) {
      const mRow = sMsgRows[mIdx];
      if (!mRow) {
        continue;
      }
      const msgId = sqlValToString(mRow.id) ?? `${rawSessionId}-msg-${mIdx + 1}`;
      const mData = parseJsonColumn(mRow.data);
      const roleStr =
        sqlValToString(mRow.role) ?? asNonEmptyString(mData?.role);
      if (roleStr !== "user" && roleStr !== "assistant" && roleStr !== "system") {
        continue;
      }

      const rowModel =
        sqlValToString(mRow.model) ??
        asNonEmptyString(mData?.modelID) ??
        (isJsonRecord(mData?.model)
          ? asNonEmptyString(mData.model.modelID)
          : undefined);
      if (rowModel) {
        sessionModel = rowModel;
      }

      const mTimeObj = isJsonRecord(mData?.time) ? mData.time : undefined;
      const msgTimestamp = parseTimestampToIso(
        mRow.time_created ?? mRow.created_at ?? mTimeObj?.created,
        sessionUpdatedIso,
      );

      const textChunks: string[] = [];
      const thinkingChunks: string[] = [];
      const toolCalls: DiscoveredToolCallSummary[] = [];

      const directMsgContent =
        sqlValToString(mRow.content) ?? asNonEmptyString(mData?.content);
      if (directMsgContent) {
        textChunks.push(directMsgContent);
      }
      const directThinking =
        sqlValToString(mRow.thinking) ?? asNonEmptyString(mData?.thinking);
      if (directThinking) {
        thinkingChunks.push(directThinking);
      }

      const msgParts = partsByMessageId.get(msgId) ?? [];
      msgParts.sort((a, b) => {
        const aTime = Number(a.time_created ?? a.created_at ?? a.sort_order ?? 0);
        const bTime = Number(b.time_created ?? b.created_at ?? b.sort_order ?? 0);
        if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
          return aTime - bTime;
        }
        return 0;
      });

      for (const partRow of msgParts) {
        const pData = parseJsonColumn(partRow.data);
        const partType =
          sqlValToString(partRow.type) ?? asNonEmptyString(pData?.type) ?? "text";

        if (partType === "text") {
          const txt =
            sqlValToString(partRow.text) ??
            sqlValToString(partRow.content) ??
            asNonEmptyString(pData?.text) ??
            asNonEmptyString(pData?.content);
          if (txt && !textChunks.includes(txt)) {
            textChunks.push(txt);
          }
        } else if (partType === "reasoning" || partType === "thinking") {
          const thought =
            sqlValToString(partRow.text) ??
            sqlValToString(partRow.content) ??
            asNonEmptyString(pData?.text) ??
            asNonEmptyString(pData?.thinking);
          if (thought) {
            thinkingChunks.push(thought);
          }
        } else if (
          partType === "tool" ||
          partType === "tool_use" ||
          partType === "tool-invocation" ||
          partType === "tool_call"
        ) {
          const toolName =
            sqlValToString(partRow.tool_name) ??
            sqlValToString(partRow.name) ??
            asNonEmptyString(pData?.tool) ??
            asNonEmptyString(pData?.name) ??
            "tool";
          const stateRec = isJsonRecord(pData?.state) ? pData.state : undefined;
          const toolInput =
            partRow.tool_input ??
            partRow.input ??
            stateRec?.input ??
            pData?.input ??
            pData?.args;
          toolCalls.push(summarizeToolCall(toolName, toolInput));
        }
      }

      let finalContent = textChunks.join("\n").trim();
      if (!finalContent && toolCalls.length > 0 && roleStr === "assistant") {
        finalContent = `[调用工具: ${toolCalls.map((t) => t.name).join(", ")}]`;
      }
      if (!finalContent) {
        continue;
      }

      const thinkingSummary = summarizeThinking(thinkingChunks.join("\n"));
      parsedMessages.push({
        id: msgId,
        role: roleStr,
        content: finalContent,
        timestamp: msgTimestamp,
        ...(thinkingSummary ? { thinkingSummary } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      });
    }

    const finalized = finalizeDiscoveredSession({
      engine: "opencode",
      rawSessionId,
      explicitTitle,
      workspacePath,
      sourcePath: dbPath,
      messages: parsedMessages,
      fallbackCreatedAt: sessionCreatedIso,
      fallbackUpdatedAt: sessionUpdatedIso,
      gitBranch,
      model: sessionModel,
    });
    if (finalized) {
      results.push(finalized);
    }
  }

  return results;
}

async function scanLegacyOpenCodeJsonDir(
  sessionDir: string,
): Promise<DiscoveredSessionDetail[]> {
  const storageRoot = path.dirname(sessionDir);
  const messageRoot = path.join(storageRoot, "message");
  const partRoot = path.join(storageRoot, "part");

  const sessionFiles = await walkFiles(
    sessionDir,
    (_full, name) => name.endsWith(".json"),
    4,
  );

  const discovered: DiscoveredSessionDetail[] = [];

  for (const sFile of sessionFiles) {
    try {
      const raw = await fsp.readFile(sFile, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (!isJsonRecord(parsed)) {
        continue;
      }
      const rawSessionId =
        asNonEmptyString(parsed.id) ?? path.basename(sFile, ".json");
      const workspacePath =
        asNonEmptyString(parsed.directory) ??
        asNonEmptyString(parsed.cwd) ??
        asNonEmptyString(parsed.worktree) ??
        "/unknown-workspace";
      const explicitTitle = asNonEmptyString(parsed.title);
      const gitBranch = asNonEmptyString(parsed.gitBranch) ?? asNonEmptyString(parsed.branch);
      let model = asNonEmptyString(parsed.model) ?? asNonEmptyString(parsed.modelID);
      const { createdAt, updatedAt } = await safeStatDates(sFile);

      const messages: DiscoveredMessage[] = [];

      // Case 1: Inline messages array in session JSON
      if (Array.isArray(parsed.messages)) {
        for (let idx = 0; idx < parsed.messages.length; idx += 1) {
          const item = parsed.messages[idx];
          if (!isJsonRecord(item)) {
            continue;
          }
          const role = asNonEmptyString(item.role);
          const content = asNonEmptyString(item.content) ?? asNonEmptyString(item.text);
          if ((role === "user" || role === "assistant") && content) {
            const ts = parseTimestampToIso(item.timestamp ?? item.createdAt, updatedAt);
            const thinkingSummary = summarizeThinking(asNonEmptyString(item.thinking) ?? "");
            messages.push({
              id: asNonEmptyString(item.id) ?? `${rawSessionId}-legacy-${idx + 1}`,
              role,
              content,
              timestamp: ts,
              ...(thinkingSummary ? { thinkingSummary } : {}),
            });
          }
        }
      }

      // Case 2: Split storage/message/<sessionId>/*.json + storage/part/<messageId>/*.json
      const perSessionMsgDir = path.join(messageRoot, rawSessionId);
      if (messages.length === 0 && (await isDirectory(perSessionMsgDir))) {
        const msgFiles = await walkFiles(
          perSessionMsgDir,
          (_f, name) => name.endsWith(".json"),
          2,
        );
        msgFiles.sort();
        for (let idx = 0; idx < msgFiles.length; idx += 1) {
          const mf = msgFiles[idx];
          if (!mf) {
            continue;
          }
          const mRaw = await fsp.readFile(mf, "utf8");
          const mObj: unknown = JSON.parse(mRaw);
          if (!isJsonRecord(mObj)) {
            continue;
          }
          const msgId = asNonEmptyString(mObj.id) ?? path.basename(mf, ".json");
          const role = asNonEmptyString(mObj.role);
          if (role !== "user" && role !== "assistant") {
            continue;
          }
          const mModel = asNonEmptyString(mObj.modelID) ?? asNonEmptyString(mObj.model);
          if (mModel) {
            model = mModel;
          }
          const timeObj = isJsonRecord(mObj.time) ? mObj.time : undefined;
          const ts = parseTimestampToIso(timeObj?.created ?? mObj.createdAt, updatedAt);

          const textChunks: string[] = [];
          const directContent = asNonEmptyString(mObj.content);
          if (directContent) {
            textChunks.push(directContent);
          }

          const perMsgPartDir = path.join(partRoot, msgId);
          if (await isDirectory(perMsgPartDir)) {
            const partFiles = await walkFiles(
              perMsgPartDir,
              (_f, name) => name.endsWith(".json"),
              2,
            );
            partFiles.sort();
            for (const pf of partFiles) {
              const pRaw = await fsp.readFile(pf, "utf8");
              const pObj: unknown = JSON.parse(pRaw);
              if (isJsonRecord(pObj)) {
                const txt = asNonEmptyString(pObj.text) ?? asNonEmptyString(pObj.content);
                if (txt) {
                  textChunks.push(txt);
                }
              }
            }
          }

          const joined = textChunks.join("\n").trim();
          if (joined) {
            messages.push({
              id: msgId,
              role,
              content: joined,
              timestamp: ts,
            });
          }
        }
      }

      const finalized = finalizeDiscoveredSession({
        engine: "opencode",
        rawSessionId,
        explicitTitle,
        workspacePath,
        sourcePath: sFile,
        messages,
        fallbackCreatedAt: createdAt,
        fallbackUpdatedAt: updatedAt,
        gitBranch,
        model,
      });
      if (finalized) {
        discovered.push(finalized);
      }
    } catch {
      // Skip malformed legacy JSON files
    }
  }

  return discovered;
}

export async function scanOpenCodeSessions(customRoot?: string): Promise<EngineScanResult> {
  const { primaryRoot, dbCandidates, legacySessionDirs } =
    resolveOpenCodePaths(customRoot);

  let detectedRoot = primaryRoot;
  let storageDetected = false;
  const sessionMap = new Map<string, DiscoveredSessionDetail>();

  for (const candidateDb of dbCandidates) {
    if (await isRegularFile(candidateDb)) {
      if (!storageDetected) {
        detectedRoot = candidateDb;
        storageDetected = true;
      }
      try {
        const { updatedAt } = await safeStatDates(candidateDb);
        const dbSessions = await withReadOnlySqlite(candidateDb, (db) =>
          extractSessionsFromOpenCodeDb(db, candidateDb, updatedAt),
        );
        for (const s of dbSessions) {
          if (!sessionMap.has(s.rawSessionId)) {
            sessionMap.set(s.rawSessionId, s);
          }
        }
      } catch {
        // Ignore corrupted or unreadable SQLite file
      }
      if (!customRoot) {
        // Stop probing lower-priority default OS locations once primary active DB is found
        break;
      }
    }
  }

  for (const legacyDir of legacySessionDirs) {
    if (await isDirectory(legacyDir)) {
      if (!storageDetected) {
        detectedRoot = legacyDir;
        storageDetected = true;
      }
      const legacySessions = await scanLegacyOpenCodeJsonDir(legacyDir);
      for (const s of legacySessions) {
        if (!sessionMap.has(s.rawSessionId)) {
          sessionMap.set(s.rawSessionId, s);
        }
      }
    }
  }

  return {
    engine: "opencode",
    storageRoot: detectedRoot,
    storageDetected,
    sessions: Array.from(sessionMap.values()),
  };
}
