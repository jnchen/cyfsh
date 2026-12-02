import * as crypto from "node:crypto";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type {
  DiscoveredMessage,
  DiscoveredSession,
  DiscoveredSessionDetail,
  DiscoveredToolCallSummary,
} from "@cyfsh/protocol";
import {
  asNonEmptyString,
  deriveSessionTitle,
  discoverWslDistroHomes,
  type EnginePreparedScan,
  type EngineScanResult,
  extractWorkspaceName,
  type FileSummaryCache,
  finalizeDiscoveredSession,
  finalizeSessionSummary,
  isDirectory,
  isJsonRecord,
  isPlaceholderSessionTitle,
  isRegularFile,
  type JsonRecord,
  normalizeSessionWorkspacePath,
  parseTimestampToIso,
  runWithConcurrency,
  safeStatDates,
  sanitizeAndFilterUserPrompt,
  summarizeThinking,
  summarizeToolCall,
  walkFiles,
} from "./common.js";

type SqlRow = Record<string, SQLOutputValue>;

export interface SqliteSummaryCacheEntry {
  signature: string;
  summaries: DiscoveredSession[];
}

export type SqliteSummaryCache = Map<string, SqliteSummaryCacheEntry>;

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

  const home = process.env.CYF_HOME_OVERRIDE?.trim() || os.homedir();
  const rawDbCandidates: string[] = [];
  const rawLegacyDirs: string[] = [];

  const addBaseDir = (baseDir: string | undefined): void => {
    if (!baseDir) {
      return;
    }
    const opencodeDir = path.join(baseDir, "opencode");
    rawDbCandidates.push(path.join(opencodeDir, "opencode.db"));
    rawLegacyDirs.push(path.join(opencodeDir, "storage", "session"));
  };

  addBaseDir(asNonEmptyString(process.env.XDG_DATA_HOME));
  addBaseDir(path.join(home, ".local", "share"));
  // macOS native Application Support & XDG/dotfile fallbacks
  addBaseDir(path.join(home, "Library", "Application Support"));
  addBaseDir(asNonEmptyString(process.env.XDG_CONFIG_HOME));
  addBaseDir(path.join(home, ".config"));
  rawDbCandidates.push(path.join(home, ".opencode", "opencode.db"));
  rawLegacyDirs.push(path.join(home, ".opencode", "storage", "session"));
  addBaseDir(asNonEmptyString(process.env.LOCALAPPDATA));
  addBaseDir(asNonEmptyString(process.env.APPDATA));

  // WSL distributions on Windows
  for (const wslHome of discoverWslDistroHomes()) {
    addBaseDir(path.join(wslHome.uncHome, ".local", "share"));
    addBaseDir(path.join(wslHome.uncHome, ".config"));
    rawDbCandidates.push(path.join(wslHome.uncHome, ".opencode", "opencode.db"));
    rawLegacyDirs.push(path.join(wslHome.uncHome, ".opencode", "storage", "session"));
  }

  const dedupPaths = (items: string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const key = process.platform === "win32" ? item.toLowerCase() : item;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  };

  const dbCandidates = dedupPaths(rawDbCandidates);
  const legacySessionDirs = dedupPaths(rawLegacyDirs);

  const primaryRoot =
    dbCandidates[0] ?? path.join(home, ".local", "share", "opencode", "opencode.db");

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

export async function computeSqliteSignature(dbPath: string): Promise<string> {
  try {
    const mainStat = await fsp.stat(dbPath);
    let walPart = "0:0";
    try {
      const walStat = await fsp.stat(`${dbPath}-wal`);
      walPart = `${walStat.mtimeMs}:${walStat.size}`;
    } catch {
      // No WAL sidecar present
    }
    return `${mainStat.mtimeMs}:${mainStat.size}:${walPart}`;
  } catch {
    return "";
  }
}

const LARGE_SQLITE_POOL_THRESHOLD_BYTES = 10 * 1024 * 1024;
const pooledReadOnlyDbs = new Map<
  string,
  { db: DatabaseSync; idleTimer: ReturnType<typeof setTimeout>; tableCols: Map<string, Set<string>> }
>();

function getPooledTableColumns(db: DatabaseSync, dbPath: string, tableName: string): Set<string> {
  const pooled = pooledReadOnlyDbs.get(dbPath);
  const cached = pooled?.tableCols.get(tableName);
  if (cached) {
    return cached;
  }
  const tableCheck = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as SqlRow | undefined;
  const colsSet = new Set<string>();
  if (tableCheck) {
    const cols = db.prepare(`PRAGMA table_info("${tableName}")`).all() as SqlRow[];
    for (const c of cols) {
      const n = sqlValToString(c.name);
      if (n) colsSet.add(n);
    }
  }
  pooled?.tableCols.set(tableName, colsSet);
  return colsSet;
}

async function runWithTempSqliteSnapshot<T>(
  dbPath: string,
  stat: { size: number } | null,
  originalError: unknown,
  reader: (db: DatabaseSync) => T,
): Promise<T> {
  // Never copy multi-hundred-MB databases into tmpdir
  if (!stat || stat.size > 128 * 1024 * 1024) {
    throw originalError;
  }
  const snapDir = path.join(
    os.tmpdir(),
    `cyf-sqlite-snap-${crypto.randomUUID()}`,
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
    const snapDb = new DatabaseSync(snapDbPath, { readOnly: true, timeout: 2000 });
    try {
      return reader(snapDb);
    } finally {
      snapDb.close();
    }
  } finally {
    await fsp.rm(snapDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function withReadOnlySqlite<T>(
  dbPath: string,
  reader: (db: DatabaseSync) => T,
): Promise<T> {
  const stat = await fsp.stat(dbPath).catch(() => null);
  const resolvedKey = path.resolve(dbPath);
  const isUncOrNetworkPath =
    dbPath.startsWith("\\\\") || dbPath.startsWith("//");

  // Pool multi-ten-MB / multi-GB local SQLite handles for 15s to avoid re-mapping giant -shm WAL indexes on every click,
  // while skipping handle pooling on WSL 9P / UNC shares (where WAL -shm byte-range locks fail on first query) and small (<10MB) DBs.
  if (!isUncOrNetworkPath && stat && stat.size >= LARGE_SQLITE_POOL_THRESHOLD_BYTES) {
    const existing = pooledReadOnlyDbs.get(resolvedKey);
    if (existing) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = setTimeout(() => {
        pooledReadOnlyDbs.delete(resolvedKey);
        try {
          existing.db.close();
        } catch {
          // Ignore
        }
      }, 15_000);
      existing.idleTimer.unref?.();
      try {
        return reader(existing.db);
      } catch (poolReadErr) {
        clearTimeout(existing.idleTimer);
        pooledReadOnlyDbs.delete(resolvedKey);
        try {
          existing.db.close();
        } catch {
          // Ignore
        }
        return runWithTempSqliteSnapshot(dbPath, stat, poolReadErr, reader);
      }
    }

    try {
      const pooledDb = new DatabaseSync(resolvedKey, { readOnly: true, timeout: 2000 });
      const idleTimer = setTimeout(() => {
        pooledReadOnlyDbs.delete(resolvedKey);
        try {
          pooledDb.close();
        } catch {
          // Ignore
        }
      }, 15_000);
      idleTimer.unref?.();
      pooledReadOnlyDbs.set(resolvedKey, {
        db: pooledDb,
        idleTimer,
        tableCols: new Map(),
      });
      try {
        return reader(pooledDb);
      } catch (firstReadErr) {
        clearTimeout(idleTimer);
        pooledReadOnlyDbs.delete(resolvedKey);
        try {
          pooledDb.close();
        } catch {
          // Ignore
        }
        throw firstReadErr;
      }
    } catch (poolErr) {
      return runWithTempSqliteSnapshot(dbPath, stat, poolErr, reader);
    }
  }

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2000 });
    return reader(db);
  } catch (directErr) {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore
      }
      db = undefined;
    }
    return runWithTempSqliteSnapshot(dbPath, stat, directErr, reader);
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore
      }
    }
  }
}

function getTableColumns(db: DatabaseSync, tableName: string, dbPath?: string): Set<string> {
  if (dbPath) {
    return getPooledTableColumns(db, path.resolve(dbPath), tableName);
  }
  const tableCheck = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as SqlRow | undefined;
  if (!tableCheck) {
    return new Set();
  }
  const cols = db.prepare(`PRAGMA table_info("${tableName}")`).all() as SqlRow[];
  return new Set(
    cols
      .map((c) => sqlValToString(c.name))
      .filter((n): n is string => Boolean(n)),
  );
}

function selectProjectedColumns(
  db: DatabaseSync,
  tableName: string,
  desiredColumns: readonly string[],
  whereClause = "",
  params: readonly SQLOutputValue[] = [],
): SqlRow[] {
  const existing = getTableColumns(db, tableName);
  if (existing.size === 0) {
    return [];
  }
  const selected = desiredColumns.filter((c) => existing.has(c));
  if (selected.length === 0) {
    return [];
  }
  const colExpr = selected.map((c) => `"${c}"`).join(", ");
  const sql = `SELECT ${colExpr} FROM "${tableName}"${whereClause ? ` ${whereClause}` : ""}`;
  return db.prepare(sql).all(...params) as SqlRow[];
}

interface ParsedProjectInfo {
  worktree: string;
  gitBranch?: string;
}

const LIGHTWEIGHT_PROJECT_COLS = [
  "id",
  "worktree",
  "directory",
  "cwd",
  "path",
  "git_branch",
  "branch",
  "data",
] as const;

// Explicitly excludes megabyte-sized `summary_diffs` & `revert` columns!
const LIGHTWEIGHT_SESSION_COLS = [
  "id",
  "project_id",
  "projectID",
  "directory",
  "cwd",
  "workspace_path",
  "title",
  "git_branch",
  "branch",
  "model",
  "time_created",
  "created_at",
  "time_updated",
  "updated_at",
  "data",
] as const;

function parseProjectsMap(db: DatabaseSync): Map<string, ParsedProjectInfo> {
  const projectRows = selectProjectedColumns(db, "project", LIGHTWEIGHT_PROJECT_COLS);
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
  return projectsById;
}

/**
 * Fast summary query over `opencode.db` (~5-15ms even on 2.3GB databases).
 * Projects only lightweight columns (skipping `summary_diffs` and avoiding full `part` table scans).
 */
function extractSessionSummariesFromOpenCodeDb(
  db: DatabaseSync,
  dbPath: string,
  fallbackIso: string,
): DiscoveredSession[] {
  const sessionRows = selectProjectedColumns(db, "session", LIGHTWEIGHT_SESSION_COLS);
  if (sessionRows.length === 0) {
    return [];
  }

  const projectsById = parseProjectsMap(db);
  const msgCols = getTableColumns(db, "message");
  const partCols = getTableColumns(db, "part");

  // Fast SQL message count per session without reading `part` blobs
  const msgCounts = new Map<string, number>();
  if (msgCols.has("session_id")) {
    const countRows = db
      .prepare('SELECT "session_id" AS sid, COUNT(*) AS cnt FROM "message" GROUP BY "session_id"')
      .all() as SqlRow[];
    for (const r of countRows) {
      const sid = sqlValToString(r.sid);
      const cnt = Number(r.cnt ?? 0);
      if (sid && cnt > 0) {
        msgCounts.set(sid, cnt);
      }
    }
  } else if (msgCols.has("sessionID")) {
    const countRows = db
      .prepare('SELECT "sessionID" AS sid, COUNT(*) AS cnt FROM "message" GROUP BY "sessionID"')
      .all() as SqlRow[];
    for (const r of countRows) {
      const sid = sqlValToString(r.sid);
      const cnt = Number(r.cnt ?? 0);
      if (sid && cnt > 0) {
        msgCounts.set(sid, cnt);
      }
    }
  } else if (msgCols.has("data")) {
    const allMsgs = db.prepare('SELECT "data" FROM "message"').all() as SqlRow[];
    for (const m of allMsgs) {
      const d = parseJsonColumn(m.data);
      const sid = asNonEmptyString(d?.sessionID) ?? asNonEmptyString(d?.session_id);
      if (sid) {
        msgCounts.set(sid, (msgCounts.get(sid) ?? 0) + 1);
      }
    }
  }

  const summaries: DiscoveredSession[] = [];
  const samplePartsStmt =
    partCols.has("session_id") && partCols.has("data")
      ? db.prepare('SELECT substr("data", 1, 4096) AS data FROM "part" WHERE "session_id" = ? LIMIT 6')
      : null;

  for (const sRow of sessionRows) {
    const rawSessionId = sqlValToString(sRow.id);
    if (!rawSessionId) {
      continue;
    }
    const msgCount = msgCounts.get(rawSessionId) ?? 0;
    if (msgCount === 0) {
      continue;
    }

    const sData = parseJsonColumn(sRow.data);
    const projectId =
      sqlValToString(sRow.project_id) ??
      sqlValToString(sRow.projectID) ??
      asNonEmptyString(sData?.projectID) ??
      asNonEmptyString(sData?.project_id);
    const projectInfo = projectId ? projectsById.get(projectId) : undefined;

    const rawWorkspace =
      sqlValToString(sRow.directory) ??
      sqlValToString(sRow.cwd) ??
      sqlValToString(sRow.workspace_path) ??
      asNonEmptyString(sData?.directory) ??
      asNonEmptyString(sData?.cwd) ??
      projectInfo?.worktree ??
      "/unknown-workspace";
    const workspacePath = normalizeSessionWorkspacePath(
      rawWorkspace.trim() || "/unknown-workspace",
      dbPath,
    );
    const workspaceName = extractWorkspaceName(workspacePath);

    let explicitTitle =
      sqlValToString(sRow.title) ?? asNonEmptyString(sData?.title);

    if (explicitTitle && isPlaceholderSessionTitle(explicitTitle)) {
      explicitTitle = undefined;
    }

    // Touch `part` with LIMIT 6 (4KB prefix only) when session has no real explicit title
    if (!explicitTitle && samplePartsStmt) {
      const sampleParts = samplePartsStmt.all(rawSessionId) as SqlRow[];
      for (const sp of sampleParts) {
        const pd = parseJsonColumn(sp.data);
        if ((pd?.type === "text" || !pd?.type) && typeof pd?.text === "string" && pd.text.trim()) {
          const cleaned = sanitizeAndFilterUserPrompt(pd.text);
          if (cleaned) {
            explicitTitle = cleaned;
            break;
          }
        }
      }
    }

    if (explicitTitle && /^\[CE_BTW_SIDE_QUERY\]/i.test(explicitTitle.trim())) {
      continue;
    }

    const gitBranch =
      sqlValToString(sRow.git_branch) ??
      sqlValToString(sRow.branch) ??
      asNonEmptyString(sData?.gitBranch) ??
      projectInfo?.gitBranch;

    const model =
      sqlValToString(sRow.model) ?? asNonEmptyString(sData?.modelID);

    const sTimeObj = isJsonRecord(sData?.time) ? sData.time : undefined;
    const createdAt = parseTimestampToIso(
      sRow.time_created ?? sRow.created_at ?? sTimeObj?.created,
      fallbackIso,
    );
    const updatedAt = parseTimestampToIso(
      sRow.time_updated ?? sRow.updated_at ?? sTimeObj?.updated,
      createdAt,
    );

    const title = deriveSessionTitle(explicitTitle, [], workspaceName, rawSessionId);

    summaries.push({
      id: `opencode:${rawSessionId}`,
      rawSessionId,
      engine: "opencode",
      title,
      workspacePath,
      workspaceName,
      sourcePath: dbPath,
      messageCount: msgCount,
      createdAt,
      updatedAt,
      ...(gitBranch ? { gitBranch } : {}),
      ...(model ? { model } : {}),
    });
  }

  return summaries;
}

function parseSingleSessionFromOpenCodeDb(
  db: DatabaseSync,
  dbPath: string,
  targetRawSessionId: string,
  fallbackIso: string,
): DiscoveredSessionDetail | null {
  const sRows = selectProjectedColumns(
    db,
    "session",
    LIGHTWEIGHT_SESSION_COLS,
    'WHERE "id" = ?',
    [targetRawSessionId],
  );
  const sRow = sRows[0];
  if (!sRow) {
    return null;
  }

  const sData = parseJsonColumn(sRow.data);
  const projectId =
    sqlValToString(sRow.project_id) ??
    sqlValToString(sRow.projectID) ??
    asNonEmptyString(sData?.projectID) ??
    asNonEmptyString(sData?.project_id);

  let projectInfo: ParsedProjectInfo | undefined;
  if (projectId) {
    const pRows = selectProjectedColumns(
      db,
      "project",
      LIGHTWEIGHT_PROJECT_COLS,
      'WHERE "id" = ?',
      [projectId],
    );
    const pRow = pRows[0];
    if (pRow) {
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
      projectInfo = { worktree, ...(gitBranch ? { gitBranch } : {}) };
    }
  }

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

  const msgCols = getTableColumns(db, "message", dbPath);
  let sMsgRows: SqlRow[] = [];
  if (msgCols.has("session_id")) {
    sMsgRows = db
      .prepare('SELECT * FROM "message" WHERE "session_id" = ?')
      .all(targetRawSessionId) as SqlRow[];
  } else if (msgCols.has("sessionID")) {
    sMsgRows = db
      .prepare('SELECT * FROM "message" WHERE "sessionID" = ?')
      .all(targetRawSessionId) as SqlRow[];
  } else if (msgCols.size > 0) {
    const allMsgs = db.prepare('SELECT * FROM "message"').all() as SqlRow[];
    sMsgRows = allMsgs.filter((m) => {
      const md = parseJsonColumn(m.data);
      return (asNonEmptyString(md?.sessionID) ?? asNonEmptyString(md?.session_id)) === targetRawSessionId;
    });
  }

  sMsgRows.sort((a, b) => {
    const aTime = Number(a.time_created ?? a.created_at ?? 0);
    const bTime = Number(b.time_created ?? b.created_at ?? 0);
    if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
      return aTime - bTime;
    }
    return 0;
  });

  const partCols = getTableColumns(db, "part", dbPath);
  let partRows: SqlRow[] = [];
  if (partCols.has("session_id") && partCols.has("data")) {
    // C-native SQLite json_extract projection: completely avoids reading megabyte-sized `$.state.output`
    // overflow pages or running JS `JSON.parse()` thousands of times on multi-GB `opencode.db` files!
    const msgIdCol = partCols.has("message_id")
      ? 'COALESCE("message_id", json_extract("data", \'$.messageID\'), json_extract("data", \'$.message_id\'))'
      : 'COALESCE(json_extract("data", \'$.messageID\'), json_extract("data", \'$.message_id\'))';
    const timeCol = partCols.has("time_created")
      ? '"time_created"'
      : partCols.has("created_at")
        ? '"created_at"'
        : "0";
    const typeExpr = partCols.has("type")
      ? 'COALESCE("type", json_extract("data", \'$.type\'))'
      : 'json_extract("data", \'$.type\')';
    const textExpr = partCols.has("text")
      ? 'COALESCE("text", json_extract("data", \'$.text\'), json_extract("data", \'$.content\'), json_extract("data", \'$.thinking\'))'
      : 'COALESCE(json_extract("data", \'$.text\'), json_extract("data", \'$.content\'), json_extract("data", \'$.thinking\'))';
    const toolNameExpr = partCols.has("tool_name")
      ? 'COALESCE("tool_name", json_extract("data", \'$.tool\'), json_extract("data", \'$.name\'))'
      : 'COALESCE(json_extract("data", \'$.tool\'), json_extract("data", \'$.name\'))';
    const toolInputExpr =
      'substr(COALESCE(json_extract("data", \'$.state.input\'), json_extract("data", \'$.input\'), json_extract("data", \'$.args\')), 1, 1024)';

    partRows = db
      .prepare(
        `SELECT
          ${msgIdCol} AS "message_id",
          ${timeCol} AS "time_created",
          ${typeExpr} AS "type",
          CASE WHEN ${typeExpr} IN ('text', 'reasoning', 'thinking') THEN substr(${textExpr}, 1, 65536) ELSE NULL END AS "text",
          CASE WHEN ${typeExpr} LIKE 'tool%' THEN ${toolNameExpr} ELSE NULL END AS "tool_name",
          CASE WHEN ${typeExpr} LIKE 'tool%' THEN ${toolInputExpr} ELSE NULL END AS "tool_input"
        FROM "part"
        WHERE "session_id" = ?
          AND COALESCE(${typeExpr}, 'text') IN ('text', 'reasoning', 'thinking', 'tool', 'tool_use', 'tool-invocation', 'tool_call')`,
      )
      .all(targetRawSessionId) as SqlRow[];
  } else if (partCols.has("session_id")) {
    partRows = db
      .prepare('SELECT * FROM "part" WHERE "session_id" = ?')
      .all(targetRawSessionId) as SqlRow[];
  } else if (partCols.has("message_id") && sMsgRows.length > 0) {
    const msgIds = sMsgRows
      .map((m) => sqlValToString(m.id))
      .filter((id): id is string => Boolean(id));
    if (msgIds.length > 0) {
      const placeholders = msgIds.map(() => "?").join(", ");
      partRows = db
        .prepare(`SELECT * FROM "part" WHERE "message_id" IN (${placeholders})`)
        .all(...msgIds) as SqlRow[];
    }
  }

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

  const parsedMessages: DiscoveredMessage[] = [];

  for (let mIdx = 0; mIdx < sMsgRows.length; mIdx += 1) {
    const mRow = sMsgRows[mIdx];
    if (!mRow) {
      continue;
    }
    const msgId = sqlValToString(mRow.id) ?? `${targetRawSessionId}-msg-${mIdx + 1}`;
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

    const finalContent = textChunks.join("\n").trim();
    if (!finalContent && thinkingChunks.length === 0 && toolCalls.length === 0) {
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

  return finalizeDiscoveredSession({
    engine: "opencode",
    rawSessionId: targetRawSessionId,
    explicitTitle,
    workspacePath,
    sourcePath: dbPath,
    messages: parsedMessages,
    fallbackCreatedAt: sessionCreatedIso,
    fallbackUpdatedAt: sessionUpdatedIso,
    gitBranch,
    model: sessionModel,
  });
}

async function parseLegacyOpenCodeJsonFile(
  sFile: string,
  sessionDir: string,
  includeDetails: boolean,
): Promise<{ summary: DiscoveredSession | null; detail: DiscoveredSessionDetail | null }> {
  const storageRoot = path.dirname(sessionDir);
  const messageRoot = path.join(storageRoot, "message");
  const partRoot = path.join(storageRoot, "part");

  const raw = await fsp.readFile(sFile, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!isJsonRecord(parsed)) {
    return { summary: null, detail: null };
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
        const thinkingSummary = includeDetails
          ? summarizeThinking(asNonEmptyString(item.thinking) ?? "")
          : undefined;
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

  const perSessionMsgDir = path.join(messageRoot, rawSessionId);
  if (messages.length === 0 && (await isDirectory(perSessionMsgDir))) {
    const msgFiles = await walkFiles(
      perSessionMsgDir,
      (_f, name) => name.endsWith(".json"),
      2,
    );
    if (!includeDetails && explicitTitle && msgFiles.length > 0) {
      const summary = finalizeSessionSummary({
        engine: "opencode",
        rawSessionId,
        explicitTitle,
        workspacePath,
        sourcePath: sFile,
        messages: [],
        estimatedMessageCount: msgFiles.length,
        fallbackCreatedAt: createdAt,
        fallbackUpdatedAt: updatedAt,
        gitBranch,
        model,
      });
      return { summary, detail: null };
    }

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

  const baseParams = {
    engine: "opencode" as const,
    rawSessionId,
    explicitTitle,
    workspacePath,
    sourcePath: sFile,
    messages,
    fallbackCreatedAt: createdAt,
    fallbackUpdatedAt: updatedAt,
    gitBranch,
    model,
  };

  if (includeDetails) {
    const detail = finalizeDiscoveredSession(baseParams);
    return { summary: detail, detail };
  }
  return { summary: finalizeSessionSummary(baseParams), detail: null };
}

export async function readOpenCodeSessionDetail(
  sourcePath: string,
  rawSessionId: string,
): Promise<DiscoveredSessionDetail | null> {
  if (sourcePath.endsWith(".json")) {
    let sessionDir = path.dirname(sourcePath);
    if (path.basename(path.dirname(sessionDir)) === "session") {
      sessionDir = path.dirname(sessionDir);
    }
    const { detail } = await parseLegacyOpenCodeJsonFile(sourcePath, sessionDir, true).catch(
      () => ({ detail: null }),
    );
    return detail;
  }

  if (!(await isRegularFile(sourcePath))) {
    return null;
  }
  const { updatedAt } = await safeStatDates(sourcePath);
  return withReadOnlySqlite(sourcePath, (db) =>
    parseSingleSessionFromOpenCodeDb(db, sourcePath, rawSessionId, updatedAt),
  ).catch(() => null);
}

export async function prepareOpenCodeScan(
  customRoot: string | undefined,
  fileCache: FileSummaryCache,
  sqliteCache: SqliteSummaryCache,
): Promise<EnginePreparedScan> {
  const { primaryRoot, dbCandidates, legacySessionDirs } =
    resolveOpenCodePaths(customRoot);

  const activeDbs: string[] = [];
  let detectedRoot = primaryRoot;
  let storageDetected = false;

  for (const candidateDb of dbCandidates) {
    if (await isRegularFile(candidateDb)) {
      if (!storageDetected) {
        detectedRoot = candidateDb;
        storageDetected = true;
      }
      activeDbs.push(candidateDb);
    }
  }

  const legacyTasks: Array<{ sessionDir: string; filePath: string }> = [];
  for (const legacyDir of legacySessionDirs) {
    if (await isDirectory(legacyDir)) {
      if (!storageDetected) {
        detectedRoot = legacyDir;
        storageDetected = true;
      }
      const files = await walkFiles(legacyDir, (_full, name) => name.endsWith(".json"), 4);
      for (const fp of files) {
        legacyTasks.push({ sessionDir: legacyDir, filePath: fp });
      }
    }
  }

  const totalItems = activeDbs.length + legacyTasks.length;

  if (!storageDetected) {
    return {
      engine: "opencode",
      storageRoot: detectedRoot,
      storageDetected: false,
      totalItems: 0,
      runScan: async () => ({ summaries: [], cacheHits: 0 }),
    };
  }

  return {
    engine: "opencode",
    storageRoot: detectedRoot,
    storageDetected: true,
    totalItems,
    runScan: async (onItemDone) => {
      const sessionMap = new Map<string, DiscoveredSession>();
      let cacheHits = 0;

      for (const dbPath of activeDbs) {
        try {
          const sig = await computeSqliteSignature(dbPath);
          const cached = sig ? sqliteCache.get(dbPath) : undefined;
          let dbSummaries: DiscoveredSession[];

          if (cached && cached.signature === sig) {
            dbSummaries = cached.summaries;
            cacheHits += 1;
          } else {
            const { updatedAt } = await safeStatDates(dbPath);
            dbSummaries = await withReadOnlySqlite(dbPath, (db) =>
              extractSessionSummariesFromOpenCodeDb(db, dbPath, updatedAt),
            );
            if (sig) {
              sqliteCache.set(dbPath, { signature: sig, summaries: dbSummaries });
            }
          }

          let newlyAdded = 0;
          for (const s of dbSummaries) {
            if (!sessionMap.has(s.rawSessionId)) {
              sessionMap.set(s.rawSessionId, s);
              newlyAdded += 1;
            }
          }
          onItemDone(newlyAdded);
        } catch {
          onItemDone(0);
        }
      }

      await runWithConcurrency(legacyTasks, 16, async ({ sessionDir, filePath }) => {
        try {
          const stat = await fsp.stat(filePath);
          const cached = fileCache.get(filePath);
          let summary: DiscoveredSession | null;
          if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            summary = cached.summary;
            cacheHits += 1;
          } else {
            const res = await parseLegacyOpenCodeJsonFile(filePath, sessionDir, false);
            summary = res.summary;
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

      return { summaries: Array.from(sessionMap.values()), cacheHits };
    },
  };
}

export async function scanOpenCodeSessions(customRoot?: string): Promise<EngineScanResult> {
  const prepared = await prepareOpenCodeScan(customRoot, new Map(), new Map());
  if (!prepared.storageDetected) {
    return {
      engine: "opencode",
      storageRoot: prepared.storageRoot,
      storageDetected: false,
      sessions: [],
    };
  }
  const { summaries } = await prepared.runScan(() => undefined);
  const details: DiscoveredSessionDetail[] = [];
  for (const s of summaries) {
    const detail = await readOpenCodeSessionDetail(s.sourcePath, s.rawSessionId);
    if (detail) {
      details.push(detail);
    }
  }
  return {
    engine: "opencode",
    storageRoot: prepared.storageRoot,
    storageDetected: true,
    sessions: details,
  };
}
