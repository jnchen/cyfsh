import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AgentEngineIdSchema,
  AuditEventTypeSchema,
  ContextModeSchema,
  MergeResolutionSchema,
  PermissionTierSchema,
  ShareAudienceSchema,
  ShareStatusSchema,
  type AuditEvent,
  type AuditEventType,
  type GuestSeedMessage,
  type GuestTurnMessage,
  type MergeResolution,
  type PendingPermissionRequest,
  type ShareRecord,
  type ShareStatus,
} from "@cyfsh/protocol";
import { sha256Hex } from "./crypto-auth.js";

export const GENESIS_AUDIT_PREV_HASH = "0".repeat(64);

/**
 * Computes the deterministic SHA-256 hash chain link for an AuditEvent:
 * `SHA-256(prevHash + "|" + seq + "|" + eventType + "|" + detailJson)`
 */
export function computeAuditEventHash(
  prevHash: string,
  seq: number,
  eventType: AuditEventType,
  detailJson: string,
): string {
  return sha256Hex(`${prevHash}|${seq}|${eventType}|${detailJson}`);
}

export interface StoredShareInternal {
  record: ShareRecord;
  rawSessionId: string;
  secretHash: string;
  passcodeHash?: string;
  publicBriefSummary?: string;
  approvedCapsule: string;
  seedMessages: GuestSeedMessage[];
  runtimeSeedMessages: GuestSeedMessage[];
  suggestedPrompts: string[];
  ownerWhispers: string[];
  draftDiffPreview?: string;
}

export interface InsertShareInput {
  record: ShareRecord;
  rawSessionId: string;
  secretHash: string;
  passcodeHash?: string;
  publicBriefSummary?: string;
  approvedCapsule: string;
  seedMessages: GuestSeedMessage[];
  runtimeSeedMessages: GuestSeedMessage[];
  suggestedPrompts: string[];
}

export interface AppendAuditEventInput {
  shareId: string;
  eventType: AuditEventType;
  actor: "OWNER" | "GUEST" | "AGENT" | "GUARD";
  actorLabel: string;
  summary: string;
  detail: Record<string, unknown>;
  createdAt?: string;
}

function readString(row: Record<string, unknown>, key: string): string {
  const val = row[key];
  return typeof val === "string" ? val : String(val ?? "");
}

function readOptionalString(
  row: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = row[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

function readNumber(row: Record<string, unknown>, key: string): number {
  const val = row[key];
  if (typeof val === "number") {
    return val;
  }
  if (typeof val === "bigint") {
    return Number(val);
  }
  return Number(val ?? 0);
}

function readBoolean(row: Record<string, unknown>, key: string): boolean {
  return readNumber(row, key) !== 0;
}

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/**
 * Zero-native-dependency SQLite Audit & State Ledger built on Node 22+ `node:sqlite`.
 */
export class AuditLedger {
  private readonly db: DatabaseSync;

  constructor(dbPath = ":memory:") {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initializeSchema();
  }

  private initializeSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS shares (
        share_id TEXT PRIMARY KEY,
        discovered_session_id TEXT NOT NULL,
        raw_session_id TEXT NOT NULL,
        engine TEXT NOT NULL,
        workspace_name TEXT NOT NULL,
        workspace_path TEXT NOT NULL,
        topic TEXT NOT NULL,
        host_display_name TEXT NOT NULL,
        audience TEXT NOT NULL DEFAULT 'TEAMMATE',
        context_mode TEXT NOT NULL,
        permission_tier TEXT NOT NULL,
        hide_tool_payloads INTEGER NOT NULL,
        require_passcode INTEGER NOT NULL,
        owner_approval_on_grey_zone INTEGER NOT NULL,
        status TEXT NOT NULL,
        max_turns INTEGER NOT NULL,
        used_turns INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        merge_resolution TEXT,
        secret_hash TEXT NOT NULL,
        passcode_hash TEXT,
        public_brief_summary TEXT,
        approved_capsule TEXT NOT NULL,
        seed_messages_json TEXT NOT NULL,
        runtime_seed_messages_json TEXT NOT NULL,
        suggested_prompts_json TEXT NOT NULL,
        owner_whispers_json TEXT NOT NULL,
        draft_diff_preview TEXT
      );

      CREATE TABLE IF NOT EXISTS guest_messages (
        seq_id INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        share_id TEXT NOT NULL,
        role TEXT NOT NULL,
        guest_name TEXT,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        blocked_by_guard INTEGER NOT NULL DEFAULT 0,
        runtime_source TEXT,
        executed_tools_json TEXT,
        FOREIGN KEY (share_id) REFERENCES shares(share_id)
      );

      CREATE INDEX IF NOT EXISTS idx_guest_messages_share
        ON guest_messages(share_id, seq_id);

      CREATE TABLE IF NOT EXISTS pending_approvals (
        request_id TEXT PRIMARY KEY,
        share_id TEXT NOT NULL,
        guest_name TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        command_or_path TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        FOREIGN KEY (share_id) REFERENCES shares(share_id)
      );

      CREATE INDEX IF NOT EXISTS idx_pending_approvals_share
        ON pending_approvals(share_id, created_at);

      CREATE TABLE IF NOT EXISTS audit_events (
        share_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_id TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        actor_label TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail_json TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        event_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (share_id, seq),
        FOREIGN KEY (share_id) REFERENCES shares(share_id)
      );
    `);

    const cols = this.db
      .prepare(`PRAGMA table_info(guest_messages)`)
      .all() as Record<string, unknown>[];
    if (!cols.some((c) => readString(c, "name") === "runtime_source")) {
      this.db.exec(`ALTER TABLE guest_messages ADD COLUMN runtime_source TEXT`);
    }
    if (!cols.some((c) => readString(c, "name") === "executed_tools_json")) {
      this.db.exec(`ALTER TABLE guest_messages ADD COLUMN executed_tools_json TEXT`);
    }
    const shareCols = this.db
      .prepare(`PRAGMA table_info(shares)`)
      .all() as Record<string, unknown>[];
    if (!shareCols.some((c) => readString(c, "name") === "audience")) {
      this.db.exec(`ALTER TABLE shares ADD COLUMN audience TEXT NOT NULL DEFAULT 'TEAMMATE'`);
    }
  }

  /**
   * Exposed for deterministic tamper-detection tests and diagnostics.
   */
  getRawDatabase(): DatabaseSync {
    return this.db;
  }

  close(): void {
    this.db.close();
  }

  insertShare(input: InsertShareInput): void {
    const { record } = input;
    const stmt = this.db.prepare(`
      INSERT INTO shares (
        share_id, discovered_session_id, raw_session_id, engine,
        workspace_name, workspace_path, topic, host_display_name, audience,
        context_mode, permission_tier, hide_tool_payloads, require_passcode,
        owner_approval_on_grey_zone, status, max_turns, used_turns,
        created_at, expires_at, revoked_at, merge_resolution,
        secret_hash, passcode_hash, public_brief_summary, approved_capsule,
        seed_messages_json, runtime_seed_messages_json, suggested_prompts_json,
        owner_whispers_json, draft_diff_preview
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `);

    stmt.run(
      record.shareId,
      record.discoveredSessionId,
      input.rawSessionId,
      record.engine,
      record.workspaceName,
      record.workspacePath,
      record.topic,
      record.hostDisplayName,
      record.audience ?? "TEAMMATE",
      record.contextMode,
      record.permissionTier,
      record.hideToolPayloads ? 1 : 0,
      record.requirePasscode ? 1 : 0,
      record.ownerApprovalOnGreyZone ? 1 : 0,
      record.status,
      record.maxTurns,
      record.usedTurns,
      record.createdAt,
      record.expiresAt,
      record.revokedAt ?? null,
      record.mergeResolution ?? null,
      input.secretHash,
      input.passcodeHash ?? null,
      input.publicBriefSummary ?? null,
      input.approvedCapsule,
      JSON.stringify(input.seedMessages),
      JSON.stringify(input.runtimeSeedMessages),
      JSON.stringify(input.suggestedPrompts),
      JSON.stringify([]),
      null,
    );
  }

  private mapShareRow(row: Record<string, unknown>): StoredShareInternal {
    const engine = AgentEngineIdSchema.parse(readString(row, "engine"));
    const contextMode = ContextModeSchema.parse(readString(row, "context_mode"));
    const permissionTier = PermissionTierSchema.parse(
      readString(row, "permission_tier"),
    );
    const status = ShareStatusSchema.parse(readString(row, "status"));
    const rawMerge = readOptionalString(row, "merge_resolution");
    const mergeResolution = rawMerge
      ? MergeResolutionSchema.parse(rawMerge)
      : undefined;

    const rawAudience = readOptionalString(row, "audience");
    const parsedAudience = rawAudience
      ? ShareAudienceSchema.safeParse(rawAudience)
      : null;
    const audience = parsedAudience?.success ? parsedAudience.data : "TEAMMATE";

    const record: ShareRecord = {
      shareId: readString(row, "share_id"),
      discoveredSessionId: readString(row, "discovered_session_id"),
      engine,
      workspaceName: readString(row, "workspace_name"),
      workspacePath: readString(row, "workspace_path"),
      topic: readString(row, "topic"),
      hostDisplayName: readString(row, "host_display_name"),
      audience,
      contextMode,
      permissionTier,
      hideToolPayloads: readBoolean(row, "hide_tool_payloads"),
      requirePasscode: readBoolean(row, "require_passcode"),
      ownerApprovalOnGreyZone: readBoolean(row, "owner_approval_on_grey_zone"),
      status,
      maxTurns: readNumber(row, "max_turns"),
      usedTurns: readNumber(row, "used_turns"),
      createdAt: readString(row, "created_at"),
      expiresAt: readString(row, "expires_at"),
      revokedAt: readOptionalString(row, "revoked_at"),
      mergeResolution,
    };

    return {
      record,
      rawSessionId: readString(row, "raw_session_id"),
      secretHash: readString(row, "secret_hash"),
      passcodeHash: readOptionalString(row, "passcode_hash"),
      publicBriefSummary: readOptionalString(row, "public_brief_summary"),
      approvedCapsule: readString(row, "approved_capsule"),
      seedMessages: parseJsonArray<GuestSeedMessage>(
        readString(row, "seed_messages_json"),
      ),
      runtimeSeedMessages: parseJsonArray<GuestSeedMessage>(
        readString(row, "runtime_seed_messages_json"),
      ),
      suggestedPrompts: parseJsonArray<string>(
        readString(row, "suggested_prompts_json"),
      ),
      ownerWhispers: parseJsonArray<string>(
        readString(row, "owner_whispers_json"),
      ),
      draftDiffPreview: readOptionalString(row, "draft_diff_preview"),
    };
  }

  getShareInternal(shareId: string): StoredShareInternal | null {
    const stmt = this.db.prepare(`SELECT * FROM shares WHERE share_id = ?`);
    const row = stmt.get(shareId) as Record<string, unknown> | undefined;
    if (!row) {
      return null;
    }
    return this.mapShareRow(row);
  }

  getShareRecord(shareId: string): ShareRecord | null {
    return this.getShareInternal(shareId)?.record ?? null;
  }

  listShares(): ShareRecord[] {
    const stmt = this.db.prepare(
      `SELECT * FROM shares ORDER BY created_at DESC`,
    );
    const rows = stmt.all() as Record<string, unknown>[];
    return rows.map((r) => this.mapShareRow(r).record);
  }

  updateShareStatus(
    shareId: string,
    status: ShareStatus,
    extra?: {
      revokedAt?: string;
      mergeResolution?: MergeResolution;
    },
  ): ShareRecord | null {
    const current = this.getShareInternal(shareId);
    if (!current) {
      return null;
    }
    const revokedAt = extra?.revokedAt ?? current.record.revokedAt ?? null;
    const mergeResolution =
      extra?.mergeResolution ?? current.record.mergeResolution ?? null;

    this.db
      .prepare(
        `UPDATE shares SET status = ?, revoked_at = ?, merge_resolution = ? WHERE share_id = ?`,
      )
      .run(status, revokedAt, mergeResolution, shareId);

    return this.getShareRecord(shareId);
  }

  incrementUsedTurns(shareId: string): number {
    this.db
      .prepare(`UPDATE shares SET used_turns = used_turns + 1 WHERE share_id = ?`)
      .run(shareId);
    const updated = this.getShareRecord(shareId);
    return updated?.usedTurns ?? 0;
  }

  appendOwnerWhisper(shareId: string, whisper: string): string[] {
    const current = this.getShareInternal(shareId);
    if (!current) {
      return [];
    }
    const nextWhispers = [...current.ownerWhispers, whisper];
    this.db
      .prepare(`UPDATE shares SET owner_whispers_json = ? WHERE share_id = ?`)
      .run(JSON.stringify(nextWhispers), shareId);
    return nextWhispers;
  }

  updateDraftDiffPreview(shareId: string, diffPreview: string): void {
    this.db
      .prepare(`UPDATE shares SET draft_diff_preview = ? WHERE share_id = ?`)
      .run(diffPreview, shareId);
  }

  insertGuestMessage(shareId: string, message: GuestTurnMessage): GuestTurnMessage {
    this.db
      .prepare(
        `INSERT INTO guest_messages (id, share_id, role, guest_name, content, created_at, blocked_by_guard, runtime_source, executed_tools_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        shareId,
        message.role,
        message.guestName ?? null,
        message.content,
        message.createdAt,
        message.blockedByGuard ? 1 : 0,
        message.runtimeSource ?? null,
        message.executedTools && message.executedTools.length > 0
          ? JSON.stringify(message.executedTools)
          : null,
      );
    return message;
  }

  listGuestMessages(shareId: string): GuestTurnMessage[] {
    const rows = this.db
      .prepare(`SELECT * FROM guest_messages WHERE share_id = ? ORDER BY seq_id ASC`)
      .all(shareId) as Record<string, unknown>[];

    return rows.map((row) => {
      const roleRaw = readString(row, "role");
      const role: GuestTurnMessage["role"] =
        roleRaw === "guest" || roleRaw === "assistant" || roleRaw === "system_notice"
          ? roleRaw
          : "assistant";
      const blocked = readBoolean(row, "blocked_by_guard");
      const guestName = readOptionalString(row, "guest_name");
      const runtimeSourceRaw = readOptionalString(row, "runtime_source");
      const runtimeSource: GuestTurnMessage["runtimeSource"] =
        runtimeSourceRaw === "live-cli" || runtimeSourceRaw === "sandbox"
          ? runtimeSourceRaw
          : undefined;
      const executedToolsRaw = readOptionalString(row, "executed_tools_json");
      const executedTools = executedToolsRaw
        ? parseJsonArray<string>(executedToolsRaw).filter((item) => typeof item === "string")
        : [];

      return {
        id: readString(row, "id"),
        role,
        ...(guestName ? { guestName } : {}),
        content: readString(row, "content"),
        createdAt: readString(row, "created_at"),
        ...(blocked ? { blockedByGuard: true } : {}),
        ...(runtimeSource ? { runtimeSource } : {}),
        ...(executedTools.length > 0 ? { executedTools } : {}),
      };
    });
  }

  insertPendingApproval(
    approval: PendingPermissionRequest,
  ): PendingPermissionRequest {
    this.db
      .prepare(
        `INSERT INTO pending_approvals (
          request_id, share_id, guest_name, tool_name, command_or_path, reason, status, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        approval.requestId,
        approval.shareId,
        approval.guestName,
        approval.toolName,
        approval.commandOrPath,
        approval.reason,
        approval.status,
        approval.createdAt,
        approval.resolvedAt ?? null,
      );
    return approval;
  }

  getPendingApproval(
    shareId: string,
    requestId: string,
  ): PendingPermissionRequest | null {
    const row = this.db
      .prepare(
        `SELECT * FROM pending_approvals WHERE share_id = ? AND request_id = ?`,
      )
      .get(shareId, requestId) as Record<string, unknown> | undefined;
    if (!row) {
      return null;
    }
    return this.mapApprovalRow(row);
  }

  listApprovals(shareId: string): PendingPermissionRequest[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM pending_approvals WHERE share_id = ? ORDER BY created_at ASC`,
      )
      .all(shareId) as Record<string, unknown>[];
    return rows.map((r) => this.mapApprovalRow(r));
  }

  resolvePendingApproval(
    shareId: string,
    requestId: string,
    status: "APPROVED" | "REJECTED" | "EXPIRED",
    resolvedAt: string,
  ): PendingPermissionRequest | null {
    this.db
      .prepare(
        `UPDATE pending_approvals SET status = ?, resolved_at = ? WHERE share_id = ? AND request_id = ?`,
      )
      .run(status, resolvedAt, shareId, requestId);
    return this.getPendingApproval(shareId, requestId);
  }

  expireAllPendingApprovals(shareId: string, resolvedAt: string): void {
    this.db
      .prepare(
        `UPDATE pending_approvals SET status = 'EXPIRED', resolved_at = ? WHERE share_id = ? AND status = 'PENDING'`,
      )
      .run(resolvedAt, shareId);
  }

  private mapApprovalRow(row: Record<string, unknown>): PendingPermissionRequest {
    const rawStatus = readString(row, "status");
    const status: PendingPermissionRequest["status"] =
      rawStatus === "PENDING" ||
      rawStatus === "APPROVED" ||
      rawStatus === "REJECTED" ||
      rawStatus === "EXPIRED"
        ? rawStatus
        : "PENDING";

    return {
      requestId: readString(row, "request_id"),
      shareId: readString(row, "share_id"),
      guestName: readString(row, "guest_name"),
      toolName: readString(row, "tool_name"),
      commandOrPath: readString(row, "command_or_path"),
      reason: readString(row, "reason"),
      status,
      createdAt: readString(row, "created_at"),
      resolvedAt: readOptionalString(row, "resolved_at"),
    };
  }

  appendAuditEvent(input: AppendAuditEventInput): AuditEvent {
    const lastRow = this.db
      .prepare(
        `SELECT seq, event_hash FROM audit_events WHERE share_id = ? ORDER BY seq DESC LIMIT 1`,
      )
      .get(input.shareId) as Record<string, unknown> | undefined;

    const seq = lastRow ? readNumber(lastRow, "seq") + 1 : 1;
    const prevHash = lastRow
      ? readString(lastRow, "event_hash")
      : GENESIS_AUDIT_PREV_HASH;
    const detailJson = JSON.stringify(input.detail);
    const eventHash = computeAuditEventHash(
      prevHash,
      seq,
      input.eventType,
      detailJson,
    );
    const eventId = `evt_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const createdAt = input.createdAt ?? new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO audit_events (
          share_id, seq, event_id, event_type, actor, actor_label,
          summary, detail_json, prev_hash, event_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.shareId,
        seq,
        eventId,
        input.eventType,
        input.actor,
        input.actorLabel,
        input.summary,
        detailJson,
        prevHash,
        eventHash,
        createdAt,
      );

    return {
      seq,
      eventId,
      shareId: input.shareId,
      eventType: input.eventType,
      actor: input.actor,
      actorLabel: input.actorLabel,
      summary: input.summary,
      detailJson,
      prevHash,
      eventHash,
      createdAt,
    };
  }

  listAuditEvents(shareId: string): AuditEvent[] {
    const rows = this.db
      .prepare(`SELECT * FROM audit_events WHERE share_id = ? ORDER BY seq ASC`)
      .all(shareId) as Record<string, unknown>[];

    return rows.map((row) => {
      const actorRaw = readString(row, "actor");
      const actor: AuditEvent["actor"] =
        actorRaw === "OWNER" ||
        actorRaw === "GUEST" ||
        actorRaw === "AGENT" ||
        actorRaw === "GUARD"
          ? actorRaw
          : "GUARD";

      return {
        seq: readNumber(row, "seq"),
        eventId: readString(row, "event_id"),
        shareId: readString(row, "share_id"),
        eventType: AuditEventTypeSchema.parse(readString(row, "event_type")),
        actor,
        actorLabel: readString(row, "actor_label"),
        summary: readString(row, "summary"),
        detailJson: readString(row, "detail_json"),
        prevHash: readString(row, "prev_hash"),
        eventHash: readString(row, "event_hash"),
        createdAt: readString(row, "created_at"),
      };
    });
  }

  /**
   * Verifies the cryptographic SHA-256 hash chain across all audit events of a share.
   * Detects any row modification, insertion, deletion, or reordering.
   */
  verifyAuditChain(shareId: string): boolean {
    const rows = this.db
      .prepare(
        `SELECT seq, event_type, detail_json, prev_hash, event_hash
         FROM audit_events WHERE share_id = ? ORDER BY seq ASC`,
      )
      .all(shareId) as Record<string, unknown>[];

    let expectedPrevHash = GENESIS_AUDIT_PREV_HASH;
    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx];
      if (!row) {
        return false;
      }
      const seq = readNumber(row, "seq");
      if (seq !== idx + 1) {
        return false;
      }
      const eventTypeParsed = AuditEventTypeSchema.safeParse(
        readString(row, "event_type"),
      );
      if (!eventTypeParsed.success) {
        return false;
      }
      const prevHash = readString(row, "prev_hash");
      if (prevHash !== expectedPrevHash) {
        return false;
      }
      const detailJson = readString(row, "detail_json");
      const actualHash = readString(row, "event_hash");
      const recomputed = computeAuditEventHash(
        prevHash,
        seq,
        eventTypeParsed.data,
        detailJson,
      );
      if (actualHash !== recomputed) {
        return false;
      }
      expectedPrevHash = actualHash;
    }

    return true;
  }

  deleteShare(shareId: string): boolean {
    const existing = this.getShareRecord(shareId);
    if (!existing) {
      return false;
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`DELETE FROM audit_events WHERE share_id = ?`).run(shareId);
      this.db.prepare(`DELETE FROM pending_approvals WHERE share_id = ?`).run(shareId);
      this.db.prepare(`DELETE FROM guest_messages WHERE share_id = ?`).run(shareId);
      this.db.prepare(`DELETE FROM shares WHERE share_id = ?`).run(shareId);
      this.db.exec("COMMIT");
      return true;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  }

  deleteClosedShares(): number {
    const closedRows = this.db
      .prepare(
        `SELECT share_id FROM shares WHERE status IN ('REVOKED', 'MERGED', 'ARCHIVED')`,
      )
      .all() as Record<string, unknown>[];
    if (closedRows.length === 0) {
      return 0;
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of closedRows) {
        const sid = readString(row, "share_id");
        this.db.prepare(`DELETE FROM audit_events WHERE share_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM pending_approvals WHERE share_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM guest_messages WHERE share_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM shares WHERE share_id = ?`).run(sid);
      }
      this.db.exec("COMMIT");
      return closedRows.length;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  }
}
