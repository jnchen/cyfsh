import type {
  AuditEvent,
  GuestTurnMessage,
  HandoffBundle,
  PendingPermissionRequest,
  ShareRecord,
} from "@sideport/protocol";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export interface BuildHandoffInput {
  share: ShareRecord;
  guestMessages: GuestTurnMessage[];
  auditEvents: AuditEvent[];
  approvals: PendingPermissionRequest[];
  auditChainValid: boolean;
  draftDiffPreview?: string;
}

/**
 * Synthesizes a structured HandoffBundle including a `<sideport-handoff>` XML
 * payload ready for one-click injection back into the host's primary session.
 */
export function buildHandoffBundle(input: BuildHandoffInput): HandoffBundle {
  const {
    share,
    guestMessages,
    auditEvents,
    approvals,
    auditChainValid,
    draftDiffPreview,
  } = input;

  const interceptedEvents = auditEvents.filter(
    (ev) => ev.eventType === "TOOL_INTERCEPTED",
  ).length;
  const blockedMessages = guestMessages.filter(
    (msg) => msg.blockedByGuard === true,
  ).length;
  const blockedAttempts = Math.max(interceptedEvents, blockedMessages);

  const agreedPoints: string[] = [];
  const openQuestions: string[] = [];

  const validGuestPrompts = guestMessages.filter(
    (m) => m.role === "guest" && !m.blockedByGuard,
  );

  for (const turn of validGuestPrompts) {
    const normalized = turn.content.replace(/\s+/g, " ").trim();
    const speaker = turn.guestName ?? "Guest";
    if (/[?？]/.test(normalized)) {
      openQuestions.push(
        `[${speaker}] ${normalized.length > 140 ? `${normalized.slice(0, 140)}...` : normalized}`,
      );
    } else {
      agreedPoints.push(
        `[${speaker}] ${normalized.length > 140 ? `${normalized.slice(0, 140)}...` : normalized}`,
      );
    }
  }

  for (const approval of approvals) {
    if (approval.status === "APPROVED") {
      agreedPoints.push(
        `主持人已单次授权执行验证操作：${approval.commandOrPath}`,
      );
    } else if (approval.status === "PENDING" || approval.status === "REJECTED") {
      openQuestions.push(
        `灰区操作（${approval.commandOrPath}）状态为 ${approval.status}，待主会话进一步确认`,
      );
    }
  }

  if (agreedPoints.length === 0) {
    agreedPoints.push(
      `已完成围绕《${share.topic}》的受控侧门会话（共交互 ${share.usedTurns} 轮，未修改主工作区受保护文件）`,
    );
  }

  const generatedAt = new Date().toISOString();

  const xmlLines: string[] = [
    `<sideport-handoff share_id="${escapeXml(share.shareId)}" engine="${escapeXml(share.engine)}" status="${escapeXml(share.status)}" audit_chain_valid="${String(auditChainValid)}">`,
    `  <topic>${escapeXml(share.topic)}</topic>`,
    `  <governance_summary total_turns="${share.usedTurns}" max_turns="${share.maxTurns}" blocked_attempts="${blockedAttempts}" context_mode="${escapeXml(share.contextMode)}" />`,
    `  <agreed_points>`,
    ...agreedPoints.map((pt) => `    <point>${escapeXml(pt)}</point>`),
    `  </agreed_points>`,
  ];

  if (openQuestions.length > 0) {
    xmlLines.push(
      `  <open_questions>`,
      ...openQuestions.map((q) => `    <question>${escapeXml(q)}</question>`),
      `  </open_questions>`,
    );
  }

  if (draftDiffPreview) {
    xmlLines.push(
      `  <draft_diff_preview>`,
      escapeXml(draftDiffPreview),
      `  </draft_diff_preview>`,
    );
  }

  xmlLines.push(`</sideport-handoff>`);

  return {
    shareId: share.shareId,
    topic: share.topic,
    agreedPoints,
    openQuestions,
    totalTurns: share.usedTurns,
    blockedAttempts,
    ...(draftDiffPreview ? { draftDiffPreview } : {}),
    injectionXmlPayload: xmlLines.join("\n"),
    auditChainValid,
    generatedAt,
  };
}
