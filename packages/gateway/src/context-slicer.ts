import type {
  CreateShareRequest,
  DiscoveredMessage,
  DiscoveredSessionDetail,
  GuestSeedMessage,
} from "@sideport/protocol";

export interface SlicedShareContext {
  /**
   * Guest UI visible history (H_view).
   * Guaranteed `[]` in MODE_A_BLIND_CAPSULE and MODE_D_CLEAN_INTERVIEW.
   */
  guestSeedMessages: GuestSeedMessage[];
  /**
   * Public context card displayed in Guest Bootstrap View.
   */
  publicBriefSummary?: string;
  /**
   * Sanitized capsule injected into Agent Runtime (C_runtime).
   */
  runtimeApprovedCapsule: string;
  /**
   * Sanitized seed turns injected into Agent Runtime (C_runtime).
   */
  runtimeSeedMessages: GuestSeedMessage[];
  /**
   * Actionable starter prompts tailored to the share topic & mode.
   */
  suggestedPrompts: string[];
}

const INLINE_SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[a-zA-Z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[a-zA-Z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[a-zA-Z0-9._-]{20,}\b/gi,
  /((?:API_KEY|SECRET_KEY|PASSWORD|ACCESS_TOKEN|PRIVATE_KEY)\s*[=:]\s*)([^\s"'`]+)/gi,
];

export function redactSensitiveInlineText(text: string): string {
  let sanitized = text;
  for (const pattern of INLINE_SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, (_match, prefix?: string) =>
      typeof prefix === "string" ? `${prefix}[REDACTED_BY_SIDEPORT]` : "[REDACTED_BY_SIDEPORT]",
    );
  }
  return sanitized;
}

function toSanitizedSeedMessage(
  msg: DiscoveredMessage,
  hideToolPayloads: boolean,
): GuestSeedMessage | null {
  if (msg.role !== "user" && msg.role !== "assistant") {
    return null;
  }

  let content = redactSensitiveInlineText(msg.content);

  if (!hideToolPayloads && msg.toolCalls && msg.toolCalls.length > 0) {
    const safeTools = msg.toolCalls
      .filter((tc) => !tc.isSensitive)
      .map((tc) => `[Tool ${tc.name}] ${redactSensitiveInlineText(tc.summary)}`);
    if (safeTools.length > 0) {
      content = `${content}\n\n${safeTools.join("\n")}`;
    }
  }

  return {
    id: msg.id,
    role: msg.role,
    content,
    timestamp: msg.timestamp,
  };
}

/**
 * Dual-Layer Context Slicer enforcing physical separation between
 * Guest UI View (`H_view`) and Agent Runtime Context (`C_runtime`).
 */
export function sliceSessionContext(
  session: DiscoveredSessionDetail,
  request: CreateShareRequest,
): SlicedShareContext {
  const sanitizedCapsuleInput = redactSensitiveInlineText(
    request.approvedCapsule.trim(),
  );
  const fallbackCapsule = redactSensitiveInlineText(
    session.suggestedCapsule.trim(),
  );

  switch (request.contextMode) {
    case "MODE_A_BLIND_CAPSULE": {
      const capsule =
        sanitizedCapsuleInput ||
        fallbackCapsule ||
        `围绕《${request.topic}》的脱敏需求背景卡片（原会话历史已物理隔离）。`;
      return {
        guestSeedMessages: [],
        publicBriefSummary: capsule,
        runtimeApprovedCapsule: capsule,
        runtimeSeedMessages: [],
        suggestedPrompts: [
          `请结合当前共享背景，梳理《${request.topic}》的核心边界与待确认项`,
          `如果我们调整该方案的异常兜底策略，会有哪些接口契约影响？`,
          `请将我提出的修改建议整理为供主持人审阅的提案清单`,
        ],
      };
    }

    case "MODE_B_CHERRY_PICK": {
      const selectedSet = new Set(request.selectedMessageIds);
      const cherryPicked: GuestSeedMessage[] = [];

      for (const msg of session.messages) {
        if (!selectedSet.has(msg.id)) {
          continue;
        }
        // Always strip thinking traces and sensitive tool outputs in Mode B
        const sanitized = toSanitizedSeedMessage(msg, true);
        if (sanitized) {
          cherryPicked.push(sanitized);
        }
      }

      const brief = sanitizedCapsuleInput || undefined;
      return {
        guestSeedMessages: cherryPicked,
        publicBriefSummary: brief,
        runtimeApprovedCapsule: sanitizedCapsuleInput,
        runtimeSeedMessages: cherryPicked,
        suggestedPrompts: [
          `基于上方公开的几条讨论结论，我想补充一个业务边界场景`,
          `请帮我核对当前公开片段中的字段定义是否覆盖空值情况`,
          `请汇总我们的对齐结论并生成待回流摘要`,
        ],
      };
    }

    case "MODE_C_FULL_FORK": {
      const forkMessages: GuestSeedMessage[] = [];
      for (const msg of session.messages) {
        const sanitized = toSanitizedSeedMessage(msg, request.hideToolPayloads);
        if (sanitized) {
          forkMessages.push(sanitized);
        }
      }

      const brief =
        sanitizedCapsuleInput ||
        fallbackCapsule ||
        `深度研发联调分支（工具敏感载荷隐藏：${request.hideToolPayloads ? "已开启" : "已关闭"}）`;
      return {
        guestSeedMessages: forkMessages,
        publicBriefSummary: brief,
        runtimeApprovedCapsule: brief,
        runtimeSeedMessages: forkMessages,
        suggestedPrompts: [
          `基于前序排查上下文，请帮我分析当前模块可能的竞态条件`,
          `如果按该思路重构，能否跑一下单测（npm test）验证回归情况？`,
          `请总结联调修复建议供主会话合并`,
        ],
      };
    }

    case "MODE_D_CLEAN_INTERVIEW": {
      const interviewTemplate =
        sanitizedCapsuleInput ||
        [
          `当前会话为针对《${request.topic}》（所属工程：${session.workspaceName}）的零历史需求访谈侧门。`,
          `请引导协作者依次澄清：1) 核心业务目标与用户痛点；2) 输入输出与边界约束；3) 验收标准与优先级。`,
        ].join("\n");

      return {
        guestSeedMessages: [],
        publicBriefSummary: interviewTemplate,
        runtimeApprovedCapsule: interviewTemplate,
        runtimeSeedMessages: [],
        suggestedPrompts: [
          `我想针对《${request.topic}》提报一个新的业务需求场景`,
          `请通过结构化提问帮我梳理该功能的验收标准`,
          `请把我们刚才确认的需求点汇总成结构化 PRD 草案`,
        ],
      };
    }
  }
}
