import { z } from "zod";

/**
 * First-wave native Coding Agent engines supported out-of-the-box by CYF.
 */
export const AgentEngineIdSchema = z.enum([
  "claude-code",
  "codex",
  "opencode",
  "dsh",
  "codebuddy",
]);
export type AgentEngineId = z.infer<typeof AgentEngineIdSchema>;

export interface AgentEngineDescriptor {
  id: AgentEngineId;
  displayName: string;
  vendor: string;
  cliBinary: string;
  defaultStorageHint: string;
  protocolKind: "stream-json-sdk" | "json-rpc-app-server" | "http-sse-acp" | "cordis-acp-sdk" | "headless-serve-jsonl";
}

export const AGENT_ENGINE_CATALOG: Record<AgentEngineId, AgentEngineDescriptor> = {
  "claude-code": {
    id: "claude-code",
    displayName: "Claude Code",
    vendor: "Anthropic",
    cliBinary: "claude",
    defaultStorageHint: "~/.claude/projects/<encoded-cwd>/<session>.jsonl",
    protocolKind: "stream-json-sdk",
  },
  codex: {
    id: "codex",
    displayName: "Codex CLI",
    vendor: "OpenAI",
    cliBinary: "codex",
    defaultStorageHint: "~/.codex/sessions/YYYY/MM/DD/*.jsonl",
    protocolKind: "json-rpc-app-server",
  },
  opencode: {
    id: "opencode",
    displayName: "OpenCode",
    vendor: "SST / OpenCode",
    cliBinary: "opencode",
    defaultStorageHint: "~/.local/share/opencode/opencode.db (SQLite)",
    protocolKind: "http-sse-acp",
  },
  dsh: {
    id: "dsh",
    displayName: "Dsh (DeepSeek Harness)",
    vendor: "DeepSeek AI",
    cliBinary: "dsh",
    defaultStorageHint: "~/.dsh/sessions/ (JSONL / Zstd & Cordis SQLite)",
    protocolKind: "cordis-acp-sdk",
  },
  codebuddy: {
    id: "codebuddy",
    displayName: "CodeBuddy Code",
    vendor: "Tencent Cloud",
    cliBinary: "codebuddy",
    defaultStorageHint: "~/.codebuddy/projects/<mangled-cwd>/<session>.jsonl",
    protocolKind: "headless-serve-jsonl",
  },
};

export interface EngineHealthStatus {
  engine: AgentEngineId;
  displayName: string;
  binaryInstalled: boolean;
  binaryPath?: string;
  storageDetected: boolean;
  storageRoot: string;
  discoveredSessionCount: number;
}

/**
 * CYF Canonical Conversation Protocol (IR) & Local Native Session Models
 * Every engine adapter normalizes heterogeneous disk storage (Claude JSONL, Codex Rollout,
 * OpenCode SQLite, Dsh Cordis/Zstd, CodeBuddy JSONL) into this unified turn schema.
 */
export const CYF_PROTOCOL_VERSION = "0.3.8";

export interface DiscoveredToolCallSummary {
  name: string;
  summary: string;
  isSensitive?: boolean;
}

export type CanonicalMessageBlock =
  | {
      type: "markdown";
      text: string;
    }
  | {
      type: "thinking";
      summary: string;
    }
  | {
      type: "tool_use";
      name: string;
      summary: string;
      isSensitive?: boolean;
    }
  | {
      type: "file_change";
      path: string;
      summary?: string;
    };

export interface DiscoveredMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: string;
  thinkingSummary?: string;
  toolCalls?: DiscoveredToolCallSummary[];
  blocks?: CanonicalMessageBlock[];
}

export interface DiscoveredSession {
  id: string;
  rawSessionId: string;
  engine: AgentEngineId;
  title: string;
  workspacePath: string;
  workspaceName: string;
  sourcePath: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
  gitBranch?: string;
  model?: string;
  isSample?: boolean;
}

export interface DiscoveredSessionDetail extends DiscoveredSession {
  messages: DiscoveredMessage[];
  suggestedCapsule: string;
}

export interface DiscoveryScanProgress {
  phase: "discovering_files" | "scanning_sessions" | "completed";
  currentEngine?: AgentEngineId;
  scannedItems: number;
  totalItems: number;
  discoveredSessions: number;
  percent: number;
  elapsedMs: number;
  fromCache?: boolean;
  engines?: EngineHealthStatus[];
  sessions?: DiscoveredSession[];
}

/**
 * Dual-Layer Context Slicing & Permission Governance
 * Strictly decouples Guest UI View History (H_view) from Agent Runtime Injected Context (C_runtime).
 */
export const ContextModeSchema = z.enum([
  "MODE_A_BLIND_CAPSULE",
  "MODE_B_CHERRY_PICK",
  "MODE_C_FULL_FORK",
  "MODE_D_CLEAN_INTERVIEW",
]);
export type ContextMode = z.infer<typeof ContextModeSchema>;

export const PermissionTierSchema = z.enum([
  "TIER_1_DISCUSS_AND_DRAFT",
  "TIER_2_WORKTREE_SANDBOX",
  "TIER_3_SELF_OWNER",
]);
export type PermissionTier = z.infer<typeof PermissionTierSchema>;

export const ShareAudienceSchema = z.enum([
  "TEAMMATE",
  "SELF_REMOTE",
]);
export type ShareAudience = z.infer<typeof ShareAudienceSchema>;

export const ShareStatusSchema = z.enum([
  "ACTIVE",
  "PAUSED",
  "AWAITING_APPROVAL",
  "REVOKED",
  "MERGED",
  "ARCHIVED",
]);
export type ShareStatus = z.infer<typeof ShareStatusSchema>;

export const MergeResolutionSchema = z.enum([
  "SUMMARY_INJECTED",
  "PATCH_AND_SUMMARY",
  "ARCHIVED_ONLY",
]);
export type MergeResolution = z.infer<typeof MergeResolutionSchema>;

export const CreateShareRequestSchema = z.object({
  discoveredSessionId: z.string().min(1),
  topic: z.string().min(2).max(160),
  hostDisplayName: z.string().min(1).max(64),
  audience: ShareAudienceSchema.default("TEAMMATE"),
  contextMode: ContextModeSchema,
  selectedMessageIds: z.array(z.string()).default([]),
  approvedCapsule: z.string().max(12000).default(""),
  hideToolPayloads: z.boolean().default(true),
  permissionTier: PermissionTierSchema.default("TIER_1_DISCUSS_AND_DRAFT"),
  passcode: z.string().max(32).optional(),
  maxTurns: z.number().int().min(1).max(500).default(20),
  ttlMinutes: z.number().int().min(5).max(10080).default(120),
  ownerApprovalOnGreyZone: z.boolean().default(true),
  startCloudflareTunnel: z.boolean().default(false),
});
export type CreateShareRequest = z.infer<typeof CreateShareRequestSchema>;

export interface ShareRecord {
  shareId: string;
  discoveredSessionId: string;
  engine: AgentEngineId;
  workspaceName: string;
  workspacePath: string;
  topic: string;
  hostDisplayName: string;
  audience?: ShareAudience;
  contextMode: ContextMode;
  permissionTier: PermissionTier;
  hideToolPayloads: boolean;
  requirePasscode: boolean;
  ownerApprovalOnGreyZone: boolean;
  status: ShareStatus;
  maxTurns: number;
  usedTurns: number;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
  mergeResolution?: MergeResolution;
}

export interface CreateShareResponse {
  share: ShareRecord;
  ephemeralSecret: string;
  shareUrlPath: string;
}

/**
 * Guest Interaction, Owner-in-the-Loop Approvals & Audit Ledger
 */
export interface GuestSeedMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

export interface LiveAgentActivity {
  phase: "starting" | "thinking" | "tool_call" | "synthesizing";
  toolName?: string;
  summary: string;
  toolCount: number;
  recentSteps: string[];
  startedAt: string;
  updatedAt: string;
}

export interface GuestTurnMessage {
  id: string;
  role: "guest" | "assistant" | "system_notice";
  guestName?: string;
  content: string;
  createdAt: string;
  blockedByGuard?: boolean;
  runtimeSource?: "live-cli" | "sandbox";
  executedTools?: string[];
}

export interface GuestBootstrapView {
  shareId: string;
  topic: string;
  hostDisplayName: string;
  audience?: ShareAudience;
  engine: AgentEngineId;
  workspaceName: string;
  contextMode: ContextMode;
  permissionTier: PermissionTier;
  status: ShareStatus;
  maxTurns: number;
  usedTurns: number;
  expiresAt: string;
  publicBriefSummary?: string;
  seedMessages: GuestSeedMessage[];
  guestMessages: GuestTurnMessage[];
  suggestedPrompts: string[];
  liveActivity?: LiveAgentActivity;
}

export const GuestAuthRequestSchema = z.object({
  secret: z.string().min(8),
  passcode: z.string().optional(),
  guestName: z.string().min(1).max(48).default("访客"),
});
export type GuestAuthRequest = z.infer<typeof GuestAuthRequestSchema>;

export interface GuestAuthResponse {
  guestToken: string;
  bootstrap: GuestBootstrapView;
}

export const GuestMessageRequestSchema = z.object({
  content: z.string().min(1).max(8000),
});
export type GuestMessageRequest = z.infer<typeof GuestMessageRequestSchema>;

export interface PendingPermissionRequest {
  requestId: string;
  shareId: string;
  guestName: string;
  toolName: string;
  commandOrPath: string;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED";
  createdAt: string;
  resolvedAt?: string;
}

export interface GuestMessageResponse {
  guestTurn: GuestTurnMessage;
  reply: GuestTurnMessage;
  pendingApproval?: PendingPermissionRequest;
  shareStatus: ShareStatus;
  usedTurns: number;
}

export const AuditEventTypeSchema = z.enum([
  "SHARE_CREATED",
  "GUEST_AUTH",
  "GUEST_PROMPT",
  "AGENT_THINKING",
  "AGENT_TOOL_CALL",
  "TOOL_INTERCEPTED",
  "APPROVAL_REQUESTED",
  "APPROVAL_RESOLVED",
  "AGENT_REPLY",
  "OWNER_WHISPER",
  "SHARE_REVOKED",
  "HANDOFF_MERGED",
]);
export type AuditEventType = z.infer<typeof AuditEventTypeSchema>;

export interface AuditEvent {
  seq: number;
  eventId: string;
  shareId: string;
  eventType: AuditEventType;
  actor: "OWNER" | "GUEST" | "AGENT" | "GUARD";
  actorLabel: string;
  summary: string;
  detailJson: string;
  prevHash: string;
  eventHash: string;
  createdAt: string;
}

export interface HandoffBundle {
  shareId: string;
  topic: string;
  agreedPoints: string[];
  openQuestions: string[];
  totalTurns: number;
  blockedAttempts: number;
  draftDiffPreview?: string;
  injectionXmlPayload: string;
  auditChainValid: boolean;
  generatedAt: string;
}

export interface WatchtowerSnapshot {
  share: ShareRecord;
  guestMessages: GuestTurnMessage[];
  auditEvents: AuditEvent[];
  pendingApprovals: PendingPermissionRequest[];
  auditChainValid: boolean;
  handoff?: HandoffBundle;
  liveActivity?: LiveAgentActivity;
}

export const ApprovalDecisionRequestSchema = z.object({
  decision: z.enum(["ALLOW_ONCE", "REJECT"]),
  note: z.string().max(400).optional(),
});
export type ApprovalDecisionRequest = z.infer<typeof ApprovalDecisionRequestSchema>;

export const OwnerWhisperRequestSchema = z.object({
  message: z.string().min(1).max(2000),
});
export type OwnerWhisperRequest = z.infer<typeof OwnerWhisperRequestSchema>;

export const MergeShareRequestSchema = z.object({
  resolution: MergeResolutionSchema,
});
export type MergeShareRequest = z.infer<typeof MergeShareRequestSchema>;
