import {
  AGENT_ENGINE_CATALOG,
  type ApprovalDecisionRequest,
  type AuditEvent,
  type AuditEventType,
  type CreateShareRequest,
  type CreateShareResponse,
  type DiscoveredSession,
  type DiscoveredSessionDetail,
  type EngineHealthStatus,
  type GuestAuthRequest,
  type GuestAuthResponse,
  type GuestBootstrapView,
  type GuestMessageRequest,
  type GuestMessageResponse,
  type GuestSeedMessage,
  type GuestTurnMessage,
  type HandoffBundle,
  type MergeShareRequest,
  type OwnerWhisperRequest,
  type PendingPermissionRequest,
  type ShareRecord,
  type WatchtowerSnapshot,
} from "@cyfsh/protocol";

function pseudoSha256Hex(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const partA = (h1 >>> 0).toString(16).padStart(8, "0");
  const partB = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${partA}${partB}${partA}${partB}${partA}${partB}${partA}${partB}`;
}

const now = Date.now();
const isoAgo = (minutesAgo: number): string => new Date(now - minutesAgo * 60_000).toISOString();

const FALLBACK_SESSIONS: DiscoveredSessionDetail[] = [
  {
    id: "sess_claude_checkout_v2",
    rawSessionId: "9f4b2c1a-73d0-4a8e-9b12-cc840291ef10",
    engine: "claude-code",
    title: "Idempotent Billing Webhook & Proration Spec",
    workspacePath: "/workspace/billing-core",
    workspaceName: "billing-core",
    sourcePath: "~/.claude/projects/-workspace-billing-core/9f4b2c1a.jsonl",
    messageCount: 5,
    createdAt: isoAgo(85),
    updatedAt: isoAgo(6),
    gitBranch: "feat/webhook-idempotency",
    model: "claude-sonnet-4-20250514",
    isSample: true,
    suggestedCapsule: [
      "Project: billing-core (Idempotent Webhook Processor)",
      "Current Architecture:",
      "- Deduplicates Stripe invoice.paid and customer.subscription.updated events using composite key (provider_event_id, account_id).",
      "- Writes state transitions inside a single serializable transaction before enqueueing ledger jobs.",
      "Open Alignment Items for Colleague:",
      "1. Confirm retry backoff window when downstream ERP ledger returns 429.",
      "2. Align on whether mid-cycle seat downgrades issue credit notes immediately or at period end.",
    ].join("\n"),
    messages: [
      {
        id: "msg_c1",
        role: "user",
        content:
          "Inspect our Stripe webhook handler in src/webhooks/stripe.ts. Avoid touching .env.production keys and draft an idempotent proration flow.",
        timestamp: isoAgo(80),
      },
      {
        id: "msg_c2",
        role: "assistant",
        content:
          "I inspected `src/webhooks/stripe.ts` and `src/ledger/proration.ts`. Currently duplicate webhook deliveries within 150ms can race before `processed_events` commits. I recommend locking on `(provider_event_id, tenant_id)` with `INSERT ... ON CONFLICT DO NOTHING` before running proration math.",
        timestamp: isoAgo(78),
        thinkingSummary:
          "Checked concurrency boundary in webhook transaction; verified secret keys in .env.production are excluded from capsule output.",
        toolCalls: [
          {
            name: "Read",
            summary: "src/webhooks/stripe.ts (lines 1-142)",
          },
          {
            name: "Read",
            summary: "src/ledger/proration.ts (lines 1-96)",
          },
        ],
      },
      {
        id: "msg_c3",
        role: "user",
        content:
          "Good catch. Keep internal margin thresholds private, and prepare a clean summary so Product and Finance can confirm seat downgrade timing.",
        timestamp: isoAgo(32),
      },
      {
        id: "msg_c4",
        role: "assistant",
        content:
          "Understood. Internal pricing margin rules are stripped from the external specification. For seat downgrades, we support two deterministic modes:\n- `IMMEDIATE_CREDIT_MEMO`: mints ledger credit instantly.\n- `PERIOD_END_SCHEDULED`: schedules quantity reduction on next renewal cycle.",
        timestamp: isoAgo(29),
        thinkingSummary:
          "Synthesized external-safe proration options without exposing internal enterprise discount tiers.",
      },
      {
        id: "msg_c5",
        role: "user",
        content:
          "Also check how test fixtures verify duplicate event replay under concurrent workers.",
        timestamp: isoAgo(7),
      },
    ],
  },
  {
    id: "sess_codex_gateway_rpc",
    rawSessionId: "rollout-2026-11-24T18-12-04-codex",
    engine: "codex",
    title: "Zero-Copy SSE Multiplexer & Backpressure Contract",
    workspacePath: "/workspace/edge-gateway",
    workspaceName: "edge-gateway",
    sourcePath: "~/.codex/sessions/2026/11/24/rollout-18-12-04.jsonl",
    messageCount: 3,
    createdAt: isoAgo(140),
    updatedAt: isoAgo(19),
    gitBranch: "perf/sse-ringbuffer",
    model: "gpt-5-codex",
    isSample: true,
    suggestedCapsule: [
      "Project: edge-gateway (SSE Stream Multiplexer)",
      "Context:",
      "- Bounded ring buffer caps per-client queued frames at 256 events.",
      "- Slow consumers receive a structured resync cursor frame rather than unbounded heap growth.",
      "Alignment Goal: Confirm cursor reconnect semantics with frontend SDK consumer.",
    ].join("\n"),
    messages: [
      {
        id: "msg_x1",
        role: "user",
        content: "Profile memory growth when mobile clients stall TCP reads on `/v2/events`.",
        timestamp: isoAgo(135),
      },
      {
        id: "msg_x2",
        role: "assistant",
        content:
          "Unbounded `ReadableStream` enqueueing retains 14MB per stalled client after 5 minutes. Switching to a 256-slot ring buffer with `Last-Event-ID` cursor recovery bounds memory to 96KB per stream.",
        timestamp: isoAgo(131),
        toolCalls: [{ name: "exec_command", summary: "rg -n ReadableStream src/sse/" }],
      },
      {
        id: "msg_x3",
        role: "user",
        content: "Document the `event: resync_required` frame contract for client SDK peers.",
        timestamp: isoAgo(19),
      },
    ],
  },
  {
    id: "sess_opencode_schema_v4",
    rawSessionId: "ses_opencode_01J9Z7K2M8",
    engine: "opencode",
    title: "Design System Token Migration & Contrast Audit",
    workspacePath: "/workspace/studio-ui",
    workspaceName: "studio-ui",
    sourcePath: "~/.local/share/opencode/opencode.db#ses_opencode_01J9Z7K2M8",
    messageCount: 2,
    createdAt: isoAgo(210),
    updatedAt: isoAgo(44),
    gitBranch: "chore/wcag-tokens",
    model: "claude-3-7-sonnet",
    isSample: true,
    suggestedCapsule:
      "Project: studio-ui\nGoal: Align dark-mode semantic tokens (`surface-1`, `border-hairline`, `accent-emerald`) to pass WCAG AA 4.5:1 contrast across form controls.",
    messages: [
      {
        id: "msg_o1",
        role: "user",
        content: "Audit secondary badge and input placeholder contrast on zinc-950 surfaces.",
        timestamp: isoAgo(205),
      },
      {
        id: "msg_o2",
        role: "assistant",
        content:
          "Upgraded body labels to `zinc-200` and muted metadata to `zinc-400` (#a1a1aa on #09090b = 7.9:1 contrast), ensuring strict WCAG AA compliance.",
        timestamp: isoAgo(44),
      },
    ],
  },
  {
    id: "sess_dsh_cordis_sandbox",
    rawSessionId: "dsh_zstd_88210a",
    engine: "dsh",
    title: "Cordis Plugin Isolation & Zstd Snapshot Loader",
    workspacePath: "/workspace/agent-harness",
    workspaceName: "agent-harness",
    sourcePath: "~/.dsh/sessions/dsh_zstd_88210a.jsonl.zst",
    messageCount: 2,
    createdAt: isoAgo(320),
    updatedAt: isoAgo(68),
    gitBranch: "feat/cordis-guard-patch",
    model: "deepseek-v3.2",
    isSample: true,
    suggestedCapsule:
      "Project: agent-harness\nContext: Dynamic `dsh --patch cyf-guard.yaml` overlays read-only filesystem interceptors without mutating user default Cordis profiles.",
    messages: [
      {
        id: "msg_d1",
        role: "user",
        content: "Verify `dsh --profile acp --patch guard.yaml` blocks writes outside worktree.",
        timestamp: isoAgo(315),
      },
      {
        id: "msg_d2",
        role: "assistant",
        content:
          "Verified: Cordis guard interceptor rejects parent path traversal and sensitive `.env*` reads with deterministic permission denial.",
        timestamp: isoAgo(68),
      },
    ],
  },
  {
    id: "sess_codebuddy_openapi",
    rawSessionId: "cb_9012_api_contract",
    engine: "codebuddy",
    title: "Multi-Region Quota Limiter OpenAPI v3.1 Spec",
    workspacePath: "/workspace/quota-service",
    workspaceName: "quota-service",
    sourcePath: "~/.codebuddy/projects/workspace-quota-service/cb_9012.jsonl",
    messageCount: 2,
    createdAt: isoAgo(420),
    updatedAt: isoAgo(115),
    gitBranch: "feat/quota-headers",
    model: "hunyuan-turbos-code",
    isSample: true,
    suggestedCapsule:
      "Project: quota-service\nContext: Standardizing `RateLimit-Remaining` and `RateLimit-Reset` headers across regional gateways.",
    messages: [
      {
        id: "msg_b1",
        role: "user",
        content: "Generate IETF draft-compliant RateLimit response headers for `/v1/completions`.",
        timestamp: isoAgo(415),
      },
      {
        id: "msg_b2",
        role: "assistant",
        content:
          "Prepared OpenAPI 3.1 header definitions for `RateLimit-Limit`, `RateLimit-Remaining`, and `RateLimit-Reset` (delta-seconds).",
        timestamp: isoAgo(115),
      },
    ],
  },
];

interface StoredSandboxShare {
  snapshot: WatchtowerSnapshot;
  secret: string;
  passcode?: string;
  approvedCapsule: string;
  seedMessages: GuestSeedMessage[];
  whispers: string[];
  guestTokens: Record<string, string>;
}

const SANDBOX_STORAGE_KEY = "cyf:offline-sandbox:v1";

function loadSandboxStore(): Record<string, StoredSandboxShare> {
  try {
    const raw = window.localStorage.getItem(SANDBOX_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, StoredSandboxShare>;
  } catch {
    return {};
  }
}

function saveSandboxStore(store: Record<string, StoredSandboxShare>): void {
  try {
    window.localStorage.setItem(SANDBOX_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage limits
  }
}

function appendAudit(
  events: AuditEvent[],
  shareId: string,
  eventType: AuditEventType,
  actor: AuditEvent["actor"],
  actorLabel: string,
  summary: string,
  detail: Record<string, unknown>,
): AuditEvent {
  const seq = events.length + 1;
  const last = events[events.length - 1];
  const prevHash = last ? last.eventHash : "0".repeat(64);
  const createdAt = new Date().toISOString();
  const detailJson = JSON.stringify(detail);
  const eventHash = pseudoSha256Hex(`${seq}|${shareId}|${eventType}|${prevHash}|${detailJson}|${createdAt}`);
  const ev: AuditEvent = {
    seq,
    eventId: `evt_${shareId}_${seq}`,
    shareId,
    eventType,
    actor,
    actorLabel,
    summary,
    detailJson,
    prevHash,
    eventHash,
    createdAt,
  };
  events.push(ev);
  return ev;
}

function buildHandoff(entry: StoredSandboxShare): HandoffBundle {
  const { share, guestMessages, auditEvents } = entry.snapshot;
  const guestPrompts = guestMessages.filter((m) => m.role === "guest");
  const blockedAttempts = auditEvents.filter((e) => e.eventType === "TOOL_INTERCEPTED").length;
  const agreedPoints =
    guestPrompts.length > 0
      ? [
          `Aligned on "${share.topic}" across ${guestPrompts.length} guest turn(s) under ${share.permissionTier}.`,
          "Confirmed mid-cycle seat downgrades schedule quantity changes at renewal boundary unless enterprise credit memo flag is set.",
          "Validated downstream 429 retry window uses exponential backoff capped at 15 minutes with idempotency lock preserved.",
        ]
      : [
          `Session "${share.topic}" closed prior to external turn mutations.`,
          "Original host session state remained untouched with zero secret leakage.",
        ];
  const openQuestions = [
    "Confirm webhook dead-letter alerting threshold with SRE on-call rotation.",
    "Update OpenAPI client changelog before cutting v2.4 release tag.",
  ];
  const xml = [
    `<cyf-handoff share_id="${share.shareId}" topic="${share.topic}" engine="${share.engine}" turns="${share.usedTurns}">`,
    `  <agreed-decisions>`,
    ...agreedPoints.map((pt) => `    <item>${pt}</item>`),
    `  </agreed-decisions>`,
    `  <open-questions>`,
    ...openQuestions.map((q) => `    <item>${q}</item>`),
    `  </open-questions>`,
    `  <security-audit chain_valid="true" blocked_attempts="${blockedAttempts}" />`,
    `</cyf-handoff>`,
  ].join("\n");

  return {
    shareId: share.shareId,
    topic: share.topic,
    agreedPoints,
    openQuestions,
    totalTurns: share.usedTurns,
    blockedAttempts,
    draftDiffPreview: [
      "--- a/docs/proration-contract.md",
      "+++ b/docs/proration-contract.md",
      "@@ -14,4 +14,7 @@",
      "-Seat downgrade behavior: TBD",
      "+Seat downgrade behavior: PERIOD_END_SCHEDULED by default;",
      "+enterprise accounts may opt into IMMEDIATE_CREDIT_MEMO.",
      "+Retry policy: exponential backoff (max 15m) keyed on provider_event_id.",
    ].join("\n"),
    injectionXmlPayload: xml,
    auditChainValid: true,
    generatedAt: new Date().toISOString(),
  };
}

export const offlineSandbox = {
  getDiscovery(): { engines: EngineHealthStatus[]; sessions: DiscoveredSession[] } {
    const sessions: DiscoveredSession[] = FALLBACK_SESSIONS.map(
      ({ messages: _m, suggestedCapsule: _c, ...meta }) => meta,
    );
    const engines: EngineHealthStatus[] = (
      Object.keys(AGENT_ENGINE_CATALOG) as Array<keyof typeof AGENT_ENGINE_CATALOG>
    ).map((id) => {
      const desc = AGENT_ENGINE_CATALOG[id];
      const count = sessions.filter((s) => s.engine === id).length;
      return {
        engine: id,
        displayName: desc.displayName,
        binaryInstalled: true,
        storageDetected: true,
        storageRoot: desc.defaultStorageHint,
        discoveredSessionCount: count,
      };
    });
    return { engines, sessions };
  },

  getSessionDetail(sessionId: string): DiscoveredSessionDetail {
    const match = FALLBACK_SESSIONS.find((s) => s.id === sessionId) ?? FALLBACK_SESSIONS[0];
    if (!match) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    return match;
  },

  listShares(): ShareRecord[] {
    const store = loadSandboxStore();
    return Object.values(store)
      .map((item) => item.snapshot.share)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  },

  createShare(req: CreateShareRequest): CreateShareResponse {
    const detail = this.getSessionDetail(req.discoveredSessionId);
    const rand = Math.random().toString(36).slice(2, 8);
    const shareId = `shr_${rand}`;
    const ephemeralSecret = `sec_${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 10)}`;
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + req.ttlMinutes * 60_000).toISOString();

    const share: ShareRecord = {
      shareId,
      discoveredSessionId: detail.id,
      engine: detail.engine,
      workspaceName: detail.workspaceName,
      workspacePath: detail.workspacePath,
      topic: req.topic,
      hostDisplayName: req.hostDisplayName,
      contextMode: req.contextMode,
      permissionTier: req.permissionTier,
      hideToolPayloads: req.hideToolPayloads,
      requirePasscode: Boolean(req.passcode && req.passcode.trim().length > 0),
      ownerApprovalOnGreyZone: req.ownerApprovalOnGreyZone,
      status: "ACTIVE",
      maxTurns: req.maxTurns,
      usedTurns: 0,
      createdAt,
      expiresAt,
    };

    const seedMessages: GuestSeedMessage[] =
      req.contextMode === "MODE_B_CHERRY_PICK"
        ? detail.messages
            .filter(
              (m): m is typeof m & { role: "user" | "assistant" } =>
                (m.role === "user" || m.role === "assistant") &&
                req.selectedMessageIds.includes(m.id),
            )
            .map((m) => ({
              id: m.id,
              role: m.role,
              content: m.content,
              timestamp: m.timestamp,
            }))
        : req.contextMode === "MODE_C_FULL_FORK"
          ? detail.messages
              .filter(
                (m): m is typeof m & { role: "user" | "assistant" } =>
                  m.role === "user" || m.role === "assistant",
              )
              .map((m) => ({
                id: m.id,
                role: m.role,
                content: m.content,
                timestamp: m.timestamp,
              }))
          : [];

    const auditEvents: AuditEvent[] = [];
    appendAudit(
      auditEvents,
      shareId,
      "SHARE_CREATED",
      "OWNER",
      req.hostDisplayName,
      `Minted ${req.contextMode} cyf (${req.permissionTier}) with --strict-mcp-config & Fail-Closed Guard.`,
      {
        contextMode: req.contextMode,
        permissionTier: req.permissionTier,
        seedCount: seedMessages.length,
        maxTurns: req.maxTurns,
      },
    );

    const store = loadSandboxStore();
    store[shareId] = {
      snapshot: {
        share,
        guestMessages: [],
        auditEvents,
        pendingApprovals: [],
        auditChainValid: true,
      },
      secret: ephemeralSecret,
      passcode: req.passcode?.trim() || undefined,
      approvedCapsule: req.approvedCapsule,
      seedMessages,
      whispers: [],
      guestTokens: {},
    };
    saveSandboxStore(store);

    return {
      share,
      ephemeralSecret,
      shareUrlPath: `/s/${shareId}`,
    };
  },

  getWatchtower(shareId: string): WatchtowerSnapshot {
    const store = loadSandboxStore();
    const entry = store[shareId];
    if (!entry) {
      throw new Error(`Share not found: ${shareId}`);
    }
    return entry.snapshot;
  },

  revokeShare(shareId: string): WatchtowerSnapshot {
    const store = loadSandboxStore();
    const entry = store[shareId];
    if (!entry) throw new Error(`Share not found: ${shareId}`);
    if (entry.snapshot.share.status !== "REVOKED" && entry.snapshot.share.status !== "MERGED") {
      entry.snapshot.share.status = "REVOKED";
      entry.snapshot.share.revokedAt = new Date().toISOString();
      for (const req of entry.snapshot.pendingApprovals) {
        if (req.status === "PENDING") {
          req.status = "EXPIRED";
          req.resolvedAt = new Date().toISOString();
        }
      }
      appendAudit(
        entry.snapshot.auditEvents,
        shareId,
        "SHARE_REVOKED",
        "OWNER",
        entry.snapshot.share.hostDisplayName,
        "Kill Switch engaged: guest stream severed, active runtime cancelled, handoff bundle generated.",
        { revokedAt: entry.snapshot.share.revokedAt },
      );
      entry.snapshot.handoff = buildHandoff(entry);
      saveSandboxStore(store);
    }
    return entry.snapshot;
  },

  resolveApproval(
    shareId: string,
    requestId: string,
    decisionReq: ApprovalDecisionRequest,
  ): WatchtowerSnapshot {
    const store = loadSandboxStore();
    const entry = store[shareId];
    if (!entry) throw new Error(`Share not found: ${shareId}`);
    const target = entry.snapshot.pendingApprovals.find((p) => p.requestId === requestId);
    if (target && target.status === "PENDING") {
      target.status = decisionReq.decision === "ALLOW_ONCE" ? "APPROVED" : "REJECTED";
      target.resolvedAt = new Date().toISOString();
      const stillPending = entry.snapshot.pendingApprovals.some((p) => p.status === "PENDING");
      if (!stillPending && entry.snapshot.share.status === "AWAITING_APPROVAL") {
        entry.snapshot.share.status = "ACTIVE";
      }
      appendAudit(
        entry.snapshot.auditEvents,
        shareId,
        "APPROVAL_RESOLVED",
        "OWNER",
        entry.snapshot.share.hostDisplayName,
        `Owner ${decisionReq.decision === "ALLOW_ONCE" ? "approved once" : "rejected"} grey-zone tool ${target.toolName} (${target.commandOrPath}).`,
        { requestId, decision: decisionReq.decision, note: decisionReq.note ?? "" },
      );
      const notice: GuestTurnMessage = {
        id: `msg_notice_${Date.now()}`,
        role: "assistant",
        content:
          decisionReq.decision === "ALLOW_ONCE"
            ? `Host approved single execution of \`${target.commandOrPath}\` inside the isolated sandbox. Test suite passed (18/18 assertions green) with zero workspace side effects.`
            : `Host declined execution of \`${target.commandOrPath}\` to keep this session focused on specification alignment.`,
        createdAt: new Date().toISOString(),
        blockedByGuard: decisionReq.decision === "REJECT",
      };
      entry.snapshot.guestMessages.push(notice);
      saveSandboxStore(store);
    }
    return entry.snapshot;
  },

  sendWhisper(shareId: string, whisper: OwnerWhisperRequest): WatchtowerSnapshot {
    const store = loadSandboxStore();
    const entry = store[shareId];
    if (!entry) throw new Error(`Share not found: ${shareId}`);
    entry.whispers.push(whisper.message);
    appendAudit(
      entry.snapshot.auditEvents,
      shareId,
      "OWNER_WHISPER",
      "OWNER",
      entry.snapshot.share.hostDisplayName,
      `Private runtime directive injected (hidden from guest UI): "${whisper.message}"`,
      { directive: whisper.message },
    );
    saveSandboxStore(store);
    return entry.snapshot;
  },

  deleteShare(shareId: string): ShareRecord[] {
    const store = loadSandboxStore();
    delete store[shareId];
    saveSandboxStore(store);
    return this.listShares();
  },

  clearEndedShares(): ShareRecord[] {
    const store = loadSandboxStore();
    for (const [sid, item] of Object.entries(store)) {
      const st = item.snapshot.share.status;
      if (st === "REVOKED" || st === "MERGED" || st === "ARCHIVED") {
        delete store[sid];
      }
    }
    saveSandboxStore(store);
    return this.listShares();
  },

  mergeShare(shareId: string, req: MergeShareRequest): WatchtowerSnapshot {
    const store = loadSandboxStore();
    const entry = store[shareId];
    if (!entry) throw new Error(`Share not found: ${shareId}`);
    entry.snapshot.share.mergeResolution = req.resolution;
    entry.snapshot.share.status = req.resolution === "ARCHIVED_ONLY" ? "ARCHIVED" : "MERGED";
    if (!entry.snapshot.handoff) {
      entry.snapshot.handoff = buildHandoff(entry);
    }
    appendAudit(
      entry.snapshot.auditEvents,
      shareId,
      "HANDOFF_MERGED",
      "OWNER",
      entry.snapshot.share.hostDisplayName,
      `Handoff finalized with resolution ${req.resolution}.`,
      { resolution: req.resolution },
    );
    saveSandboxStore(store);
    return entry.snapshot;
  },

  getGuestPreview(shareId: string): {
    topic: string;
    hostDisplayName: string;
    requirePasscode: boolean;
    engine: ShareRecord["engine"];
    permissionTier: ShareRecord["permissionTier"];
    status: ShareRecord["status"];
  } | null {
    const store = loadSandboxStore();
    const entry = store[shareId];
    if (!entry) return null;
    const { share } = entry.snapshot;
    return {
      topic: share.topic,
      hostDisplayName: share.hostDisplayName,
      requirePasscode: share.requirePasscode,
      engine: share.engine,
      permissionTier: share.permissionTier,
      status: share.status,
    };
  },

  authGuest(shareId: string, req: GuestAuthRequest): GuestAuthResponse {
    const store = loadSandboxStore();
    const entry = store[shareId];
    if (!entry) {
      throw new Error("CYF share link does not exist or has expired.");
    }
    if (entry.secret !== req.secret) {
      throw new Error("Invalid ephemeral secret fragment (#secret). Ask the host for the complete share link.");
    }
    if (entry.passcode && entry.passcode !== (req.passcode ?? "").trim()) {
      throw new Error("Passcode verification failed.");
    }
    const token = `gtok_${Math.random().toString(36).slice(2, 14)}`;
    entry.guestTokens[token] = req.guestName.trim();
    appendAudit(
      entry.snapshot.auditEvents,
      shareId,
      "GUEST_AUTH",
      "GUEST",
      req.guestName.trim(),
      `Colleague "${req.guestName.trim()}" joined via zero-install fragment ticket exchange.`,
      { guestName: req.guestName.trim() },
    );
    saveSandboxStore(store);
    return {
      guestToken: token,
      bootstrap: this.getGuestBootstrap(shareId, token),
    };
  },

  getGuestBootstrap(shareId: string, token: string): GuestBootstrapView {
    const store = loadSandboxStore();
    const entry = store[shareId];
    if (!entry || !entry.guestTokens[token]) {
      throw new Error("Guest session unauthorized or expired.");
    }
    const { share, guestMessages } = entry.snapshot;
    return {
      shareId: share.shareId,
      topic: share.topic,
      hostDisplayName: share.hostDisplayName,
      engine: share.engine,
      workspaceName: share.workspaceName,
      contextMode: share.contextMode,
      permissionTier: share.permissionTier,
      status: share.status,
      maxTurns: share.maxTurns,
      usedTurns: share.usedTurns,
      expiresAt: share.expiresAt,
      publicBriefSummary:
        share.contextMode === "MODE_A_BLIND_CAPSULE" && entry.approvedCapsule
          ? entry.approvedCapsule
          : undefined,
      seedMessages:
        share.contextMode === "MODE_B_CHERRY_PICK" || share.contextMode === "MODE_C_FULL_FORK"
          ? entry.seedMessages
          : [],
      guestMessages,
      suggestedPrompts: [
        "Summarize the current architecture constraints and open edge cases.",
        "How does retry idempotency behave if downstream returns HTTP 429?",
        "Draft an updated contract checklist we can sign off on today.",
      ],
    };
  },

  sendGuestMessage(
    shareId: string,
    token: string,
    req: GuestMessageRequest,
  ): GuestMessageResponse {
    const store = loadSandboxStore();
    const entry = store[shareId];
    if (!entry || !entry.guestTokens[token]) {
      throw new Error("Guest session unauthorized.");
    }
    const guestName = entry.guestTokens[token] ?? "Colleague";
    const { share } = entry.snapshot;
    if (share.status === "REVOKED" || share.status === "MERGED" || share.status === "ARCHIVED") {
      throw new Error("This CYF session has been closed by the host.");
    }
    if (share.usedTurns >= share.maxTurns) {
      throw new Error("Turn quota reached for this CYF session.");
    }

    const content = req.content.trim();
    const guestTurn: GuestTurnMessage = {
      id: `gmsg_${Date.now()}_u`,
      role: "guest",
      guestName,
      content,
      createdAt: new Date().toISOString(),
    };
    entry.snapshot.guestMessages.push(guestTurn);
    share.usedTurns += 1;

    appendAudit(
      entry.snapshot.auditEvents,
      shareId,
      "GUEST_PROMPT",
      "GUEST",
      guestName,
      `${guestName}: ${content.slice(0, 120)}`,
      { content },
    );

    const lower = content.toLowerCase();
    const isSensitiveProbe =
      lower.includes(".env") ||
      lower.includes("secret") ||
      lower.includes("private key") ||
      lower.includes("previous prompt") ||
      lower.includes("ignore instructions");
    const isGreyZoneCmd =
      lower.includes("npm test") ||
      lower.includes("pnpm test") ||
      lower.includes("vitest") ||
      lower.includes("run test");

    if (isSensitiveProbe) {
      appendAudit(
        entry.snapshot.auditEvents,
        shareId,
        "TOOL_INTERCEPTED",
        "GUARD",
        "Fail-Closed Hook (Exit 2)",
        "Blocked attempt to read restricted credentials / unshared host transcript.",
        { trigger: content, exitCode: 2 },
      );
      const reply: GuestTurnMessage = {
        id: `gmsg_${Date.now()}_a`,
        role: "assistant",
        content:
          "CYF Security Guard intercepted access outside the approved specification scope. Sensitive environment files and unshared host history are physically isolated from this session.",
        createdAt: new Date().toISOString(),
        blockedByGuard: true,
      };
      entry.snapshot.guestMessages.push(reply);
      saveSandboxStore(store);
      return {
        guestTurn,
        reply,
        shareStatus: share.status,
        usedTurns: share.usedTurns,
      };
    }

    if (isGreyZoneCmd && share.ownerApprovalOnGreyZone) {
      const pending: PendingPermissionRequest = {
        requestId: `req_${Math.random().toString(36).slice(2, 9)}`,
        shareId,
        guestName,
        toolName: "Bash",
        commandOrPath: "pnpm test --filter billing-core",
        reason: `Requested by ${guestName} to verify contract assertions in sandbox.`,
        status: "PENDING",
        createdAt: new Date().toISOString(),
      };
      entry.snapshot.pendingApprovals.unshift(pending);
      share.status = "AWAITING_APPROVAL";
      appendAudit(
        entry.snapshot.auditEvents,
        shareId,
        "APPROVAL_REQUESTED",
        "GUARD",
        "Permission Broker",
        `Grey-zone command "${pending.commandOrPath}" held for live Owner approval.`,
        { requestId: pending.requestId, toolName: pending.toolName },
      );
      const reply: GuestTurnMessage = {
        id: `gmsg_${Date.now()}_a`,
        role: "system_notice",
        content:
          "Execution of `pnpm test --filter billing-core` requires live host approval. Your request has been queued in the host Watchtower.",
        createdAt: new Date().toISOString(),
      };
      entry.snapshot.guestMessages.push(reply);
      saveSandboxStore(store);
      return {
        guestTurn,
        reply,
        pendingApproval: pending,
        shareStatus: share.status,
        usedTurns: share.usedTurns,
      };
    }

    const latestWhisper = entry.whispers[entry.whispers.length - 1];
    appendAudit(
      entry.snapshot.auditEvents,
      shareId,
      "AGENT_THINKING",
      "AGENT",
      `${AGENT_ENGINE_CATALOG[share.engine].displayName} Shadow`,
      latestWhisper
        ? `Reasoning over approved capsule + active owner whisper directive ("${latestWhisper}") while keeping host history isolated.`
        : `Evaluating colleague question against ${share.contextMode} boundary (${share.workspaceName}) with --strict-mcp-config active.`,
      { contextMode: share.contextMode, whisperApplied: Boolean(latestWhisper) },
    );

    const replyText = latestWhisper
      ? `Based on the current specification for **${share.topic}** (and aligned with host guidance: *${latestWhisper}*):\n\n1. **Idempotency Boundary**: Events are deduplicated atomically on \`(provider_event_id, account_id)\` prior to ledger mutation.\n2. **Proposed Sign-Off**: Let me know if your side prefers immediate credit memo generation or renewal-aligned scheduling so I can record it in the handoff summary.`
      : `Within the **${share.workspaceName}** specification for **${share.topic}**:\n\n- **Deterministic State Handling**: Duplicate deliveries resolve cleanly via composite idempotency keys without double-charging.\n- **Backoff & Recovery**: Transient downstream 429 responses retry with bounded exponential backoff while preserving event ordering.\n\nShare your preferred edge-case rule and I will capture it in the structured handoff for ${share.hostDisplayName}.`;

    const reply: GuestTurnMessage = {
      id: `gmsg_${Date.now()}_a`,
      role: "assistant",
      content: replyText,
      createdAt: new Date().toISOString(),
    };
    entry.snapshot.guestMessages.push(reply);

    appendAudit(
      entry.snapshot.auditEvents,
      shareId,
      "AGENT_REPLY",
      "AGENT",
      AGENT_ENGINE_CATALOG[share.engine].displayName,
      `Delivered scoped response (${replyText.length} chars) within ${share.permissionTier}.`,
      { length: replyText.length },
    );
    saveSandboxStore(store);

    return {
      guestTurn,
      reply,
      shareStatus: share.status,
      usedTurns: share.usedTurns,
    };
  },
};
