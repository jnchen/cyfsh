import type {
  CreateShareRequest,
  DiscoveredMessage,
  DiscoveredSessionDetail,
  GuestSeedMessage,
} from "@cyfsh/protocol";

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
      typeof prefix === "string" ? `${prefix}[REDACTED_BY_CYF]` : "[REDACTED_BY_CYF]",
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

  const isZh = /[\u4e00-\u9fff]/.test(
    `${request.topic} ${request.hostDisplayName} ${session.title}`,
  );

  switch (request.contextMode) {
    case "MODE_A_BLIND_CAPSULE": {
      const capsule =
        sanitizedCapsuleInput ||
        fallbackCapsule ||
        (isZh
          ? `围绕《${request.topic}》的背景摘要（历史对话已隔离隐藏）。`
          : `Sanitized context brief for "${request.topic}" (prior chat history stays hidden).`);
      return {
        guestSeedMessages: [],
        publicBriefSummary: capsule,
        runtimeApprovedCapsule: capsule,
        runtimeSeedMessages: [],
        suggestedPrompts: isZh
          ? [
              `结合当前背景，帮我梳理「${request.topic}」的核心边界与待确认项`,
              `如果我们调整异常重试与兜底规则，会影响哪些上下游字段？`,
              `把我们刚对齐的结论整理成一份清晰清单发给发起人`,
            ]
          : [
              `Summarize the key edge cases and open questions for "${request.topic}"`,
              `What contract changes happen if we adjust the retry and fallback rules?`,
              `Turn our agreed decisions into a concise checklist for the host`,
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
        suggestedPrompts: isZh
          ? [
              `基于上面勾选的几条结论，我想补充一个业务边界场景`,
              `帮我核对当前公开片段里的字段定义是否覆盖空值情况`,
              `汇总我们的讨论结论，生成待确认摘要`,
            ]
          : [
              `Based on the shared messages above, let's check an additional edge case`,
              `Verify whether the field definitions above handle null or empty states`,
              `Summarize our aligned decisions for the host`,
            ],
      };
    }

    case "MODE_C_FULL_FORK": {
      const isSelfRemote =
        request.audience === "SELF_REMOTE" ||
        request.permissionTier === "TIER_3_SELF_OWNER";
      const forkMessages: GuestSeedMessage[] = [];
      for (const msg of session.messages) {
        const sanitized = toSanitizedSeedMessage(msg, request.hideToolPayloads);
        if (sanitized) {
          forkMessages.push(sanitized);
        }
      }

      const brief =
        sanitizedCapsuleInput ||
        (isSelfRemote
          ? isZh
            ? `本人远程主控模式（完整会话记忆 + 工作区读写与命令权限已就绪）`
            : `Owner Remote Control active (full session memory + workspace read/write/command access)`
          : fallbackCapsule ||
            (isZh
              ? `同组联调独立分支（敏感工具输出隐藏：${request.hideToolPayloads ? "已开启" : "已关闭"}）`
              : `Isolated branch session (sensitive tool output redaction: ${request.hideToolPayloads ? "enabled" : "disabled"})`));
      return {
        guestSeedMessages: forkMessages,
        publicBriefSummary: brief,
        runtimeApprovedCapsule: brief,
        runtimeSeedMessages: forkMessages,
        suggestedPrompts: isSelfRemote
          ? isZh
            ? [
                `帮我看一下当前工程未完成的改动与待办进展`,
                `接着刚才的讨论继续实现，改完后跑一下测试验证`,
                `汇总一下本次远程修改涉及的文件清单`,
              ]
            : [
                `Check current workspace status and unfinished tasks`,
                `Continue implementing from where we left off and run tests`,
                `Summarize all files modified during this remote session`,
              ]
          : isZh
            ? [
                `结合前面的排查记录，帮我分析当前模块可能的并发边界`,
                `如果按这个思路改，能不能跑一下 npm test 验证回归情况？`,
                `总结一下联调结论，方便合并回主会话`,
              ]
            : [
                `Based on prior debugging turns, check potential race conditions here`,
                `Can we run npm test in the sandbox to verify regression coverage?`,
                `Summarize our debugging findings to merge back into the main thread`,
              ],
      };
    }

    case "MODE_D_CLEAN_INTERVIEW": {
      const interviewTemplate =
        sanitizedCapsuleInput ||
        (isZh
          ? [
              `当前正在围绕「${request.topic}」（项目：${session.workspaceName}）收集需求想法。`,
              `你可以直接向 AI 描述业务目标、使用场景与验收期望。`,
            ].join("\n")
          : [
              `Collecting requirements and feedback for "${request.topic}" (${session.workspaceName}).`,
              `Share your goals, user scenarios, and acceptance criteria directly below.`,
            ].join("\n"));

      return {
        guestSeedMessages: [],
        publicBriefSummary: interviewTemplate,
        runtimeApprovedCapsule: interviewTemplate,
        runtimeSeedMessages: [],
        suggestedPrompts: isZh
          ? [
              `我想针对「${request.topic}」补充一个新的业务场景`,
              `帮我梳理这个功能上线前必须确认的验收标准`,
              `把我们刚才确认的要点整理成结构化需求摘要`,
            ]
          : [
              `I'd like to propose a new user scenario for "${request.topic}"`,
              `Help me structure the acceptance criteria before launch`,
              `Organize our discussion points into a clean spec summary`,
            ],
      };
    }
  }
}
