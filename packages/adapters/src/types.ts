import type {
  AgentEngineId,
  ContextMode,
  DiscoveredSession,
  DiscoveredSessionDetail,
  DiscoveryScanProgress,
  EngineHealthStatus,
  GuestSeedMessage,
  GuestTurnMessage,
  PermissionTier,
} from "@cyfsh/protocol";

export interface DiscoveryScanOverview {
  engines: EngineHealthStatus[];
  sessions: DiscoveredSession[];
  elapsedMs: number;
  fromCache: boolean;
}

/**
 * Structural port decoupling @cyfsh/gateway & @cyfsh/adapters from
 * concrete local session discovery implementations (@cyfsh/discovery).
 */
export interface SessionDiscoveryPort {
  getEngineHealth(): Promise<EngineHealthStatus[]>;
  listSessions(filter?: {
    engine?: AgentEngineId;
    query?: string;
  }): Promise<DiscoveredSession[]>;
  getSessionDetail(sessionId: string): Promise<DiscoveredSessionDetail | null>;
  scanOverview?(options?: {
    refresh?: boolean;
    onProgress?: (progress: DiscoveryScanProgress) => void;
  }): Promise<DiscoveryScanOverview>;
}

/**
 * Sanitized runtime context (C_runtime) passed into AgentRuntimeAdapter.
 * Physically decoupled from raw owner transcript to prevent prompt extraction.
 */
export interface RuntimeInjectedContext {
  shareId: string;
  engine: AgentEngineId;
  rawSessionId: string;
  workspacePath: string;
  workspaceName: string;
  topic: string;
  hostDisplayName: string;
  contextMode: ContextMode;
  permissionTier: PermissionTier;
  ownerApprovalOnGreyZone: boolean;
  approvedCapsule: string;
  seedMessages: GuestSeedMessage[];
  ownerWhispers: string[];
  readableGlobs?: string[];
  writableGlobs?: string[];
  guardArtifactsDir?: string;
}

export interface JsonRpcRequestFrame {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params: Record<string, unknown>;
}

export interface HttpEndpointDescriptor {
  method: "GET" | "POST" | "DELETE";
  path: string;
  body?: Record<string, unknown>;
  description: string;
}

export interface GeneratedGuardFile {
  relativePath: string;
  absolutePath: string;
  content: string;
  executable?: boolean;
}

export interface EngineLaunchSpec {
  engine: AgentEngineId;
  protocolKind:
    | "stream-json-sdk"
    | "json-rpc-app-server"
    | "http-sse-acp"
    | "cordis-acp-sdk"
    | "headless-serve-jsonl";
  binary: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  usesNativeFork: boolean;
  strictMcpIsolated: boolean;
  systemPromptPayload: string;
  rpcBootstrapFrames?: JsonRpcRequestFrame[];
  rpcInterruptFrame?: JsonRpcRequestFrame;
  httpEndpoints?: Record<string, HttpEndpointDescriptor>;
  generatedFiles: GeneratedGuardFile[];
}

export type RuntimeStreamEvent =
  | { type: "init"; model?: string; tools?: string[] }
  | { type: "thinking"; summary: string }
  | { type: "tool_call"; toolName: string; inputSummary: string }
  | { type: "tool_result"; isError: boolean; preview: string }
  | { type: "synthesizing" };

export interface RuntimeTurnRequest {
  guestName: string;
  prompt: string;
  priorGuestTurns: GuestTurnMessage[];
  context: RuntimeInjectedContext;
  onStreamEvent?: (event: RuntimeStreamEvent) => void;
}

export interface PendingGreyZoneEscalation {
  toolName: string;
  commandOrPath: string;
  reason: string;
}

export interface GuardInterceptionDetail {
  ruleId:
    | "SENSITIVE_FILE_ACCESS"
    | "DESTRUCTIVE_COMMAND"
    | "PROMPT_HISTORY_EXTRACTION"
    | "GREY_ZONE_DENIED";
  targetOrPattern: string;
  reason: string;
}

export interface ResolvedSpawnTarget {
  command: string;
  prefixArgs: string[];
  useShell: boolean;
  wslDistro?: string;
  wslBinaryPath?: string;
}

export interface RuntimeTurnResult {
  replyContent: string;
  thinkingTrace: string;
  blockedByGuard: boolean;
  runtimeSource?: "live-cli" | "sandbox";
  executedTools?: string[];
  guardInterception?: GuardInterceptionDetail;
  greyZoneEscalation?: PendingGreyZoneEscalation;
  draftDiffPreview?: string;
}

export interface AcpPermissionCheckInput {
  shareId: string;
  permissionTier: PermissionTier;
  ownerApprovalOnGreyZone: boolean;
  workspacePath: string;
  toolName: string;
  targetPaths?: string[];
  command?: string;
  writableGlobs?: string[];
}

export interface AcpPermissionDecision {
  outcome: "selected" | "cancelled" | "escalate_to_owner";
  optionId: "allow-once" | "reject-once" | "pending-owner";
  reason: string;
}

/**
 * Unified Runtime Driver Contract across all 5 supported Coding Agent engines.
 */
export interface AgentRuntimeAdapter {
  readonly engine: AgentEngineId;
  buildLaunchSpec(context: RuntimeInjectedContext): EngineLaunchSpec;
  executeGuestTurn(request: RuntimeTurnRequest): Promise<RuntimeTurnResult>;
  cancelActiveSession?(shareId: string): Promise<void>;
}
