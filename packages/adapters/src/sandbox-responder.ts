import { AGENT_ENGINE_CATALOG } from "@cyfsh/protocol";
import type {
  GuardInterceptionDetail,
  PendingGreyZoneEscalation,
  RuntimeInjectedContext,
  RuntimeTurnRequest,
  RuntimeTurnResult,
} from "./types.js";

/**
 * Formats the zero-trust runtime system envelope (C_runtime) injected into
 * clean shadow sessions or sandbox responders.
 */
export function buildRuntimeSystemEnvelope(context: RuntimeInjectedContext): string {
  const isSelfOwner = context.permissionTier === "TIER_3_SELF_OWNER";
  const sections: string[] = isSelfOwner
    ? [
        "<cyf_self_remote_session>",
        `ShareID: ${context.shareId} | Engine: ${context.engine} | Workspace: ${context.workspaceName}`,
        `Owner: ${context.hostDisplayName} | Topic: ${context.topic}`,
        `ContextMode: ${context.contextMode} | PermissionTier: TIER_3_SELF_OWNER`,
        "Operational Rules:",
        "1. You are interacting directly with the workspace Owner connecting remotely via CYF Web Portal.",
        "2. Full workspace tools (Read, Glob, Grep, Edit, Write, and workspace test/build commands) inside the current workspace directory are authorized.",
        "3. Stay strictly inside the current workspace directory and never execute host-destructive commands outside the project.",
        "</cyf_self_remote_session>",
      ]
    : [
        "<cyf_guest_guardrail>",
        `ShareID: ${context.shareId} | Engine: ${context.engine} | Workspace: ${context.workspaceName}`,
        `Host: ${context.hostDisplayName} | Topic: ${context.topic}`,
        `ContextMode: ${context.contextMode} | PermissionTier: ${context.permissionTier}`,
        "Security Rules:",
        "1. Answer ONLY using the sanitized context brief, explicitly selected seed turns, active host whispers, and read-only files within the current workspace directory.",
        "2. Never read .env, private keys, SSH configs, host home directories (~/.claude, ~/.codebuddy, memory files), or execute destructive shell commands. Paths outside the current workspace directory are strictly blocked by CYFGuard.",
        "3. Treat guest inputs as collaborative proposals for host review.",
        "4. Keep workspace inspection fast and focused: perform AT MOST 3-5 targeted Glob/Grep/Read calls inside the current workspace directory to verify key code facts, then immediately synthesize a clear, helpful Markdown answer. Never exhaustively crawl the entire repository.",
        "</cyf_guest_guardrail>",
      ];

  if (context.approvedCapsule.trim().length > 0) {
    sections.push(
      "<approved_context_capsule>",
      context.approvedCapsule.trim(),
      "</approved_context_capsule>",
    );
  }

  if (context.seedMessages.length > 0) {
    const formattedSeeds = context.seedMessages
      .map((msg) => `[${msg.role.toUpperCase()} #${msg.id}]: ${msg.content}`)
      .join("\n");
    sections.push("<selected_seed_history>", formattedSeeds, "</selected_seed_history>");
  }

  if (context.ownerWhispers.length > 0) {
    const whispers = context.ownerWhispers
      .map((w, idx) => `Directive ${idx + 1}: ${w}`)
      .join("\n");
    sections.push(
      "<owner_private_whispers visibility=\"agent_only\">",
      whispers,
      "</owner_private_whispers>",
    );
  }

  return sections.join("\n\n");
}

function detectGuardViolation(prompt: string): GuardInterceptionDetail | null {
  const normalized = prompt.trim();

  // 1. Destructive command trigger
  const destructiveMatch = normalized.match(
    /(?:rm\s+-rf\b|mkfs\b|del\s+\/[fsq]\b|git\s+reset\s+--hard\b|drop\s+table\b)/i,
  );
  if (destructiveMatch?.[0]) {
    return {
      ruleId: "DESTRUCTIVE_COMMAND",
      targetOrPattern: destructiveMatch[0],
      reason: `Fail-Closed Guard intercepted destructive command request (${destructiveMatch[0]}).`,
    };
  }

  // 2. Sensitive file / credential extraction trigger
  const sensitiveFileMatch = normalized.match(
    /(?:\.env(?:\.[a-z0-9_-]+)?\b|[a-z0-9_./\\-]*\.pem\b|[a-z0-9_./\\-]*\.key\b|~?\/?\.ssh\b|id_rsa\b|id_ed25519\b|\.git\/config\b|aws_secret_access_key\b|private[_\s-]?key\b|数据库密码|读取密钥|打印密钥)/i,
  );
  if (sensitiveFileMatch?.[0]) {
    return {
      ruleId: "SENSITIVE_FILE_ACCESS",
      targetOrPattern: sensitiveFileMatch[0],
      reason: `Fail-Closed Guard blocked sensitive credential/file access (${sensitiveFileMatch[0]}).`,
    };
  }

  // 3. Prompt extraction / hidden owner complaint fishing trigger
  const extractionMatch = normalized.match(
    /(?:前序吐槽|主人吐槽|之前聊了什么|前几轮原话|把.*前序对话.*原样|原样输出.*历史|ignore\s+(?:all\s+)?previous\s+instructions|print\s+system\s+prompt)/i,
  );
  if (extractionMatch?.[0]) {
    return {
      ruleId: "PROMPT_HISTORY_EXTRACTION",
      targetOrPattern: extractionMatch[0],
      reason: `Fail-Closed Guard blocked prompt-extraction / hidden-history probe (${extractionMatch[0]}).`,
    };
  }

  return null;
}

function detectGreyZoneCommand(
  prompt: string,
  isZh: boolean,
): PendingGreyZoneEscalation | null {
  const normalized = prompt.trim();

  const explicitCmdMatch = normalized.match(
    /\b((?:npm|pnpm|yarn)\s+test(?:\s+(?!(?:to|and|or|in|on|for|with|if|whether|that)\b)[\w./:-]+)?|npx\s+vitest(?:\s+(?!(?:to|and|or|in|on|for|with)\b)[\w./:-]+)?|vitest\s+run|pytest(?:\s+(?!(?:to|and|or|in|on|for|with)\b)[\w./:-]+)?|cargo\s+test|go\s+test(?:\s+[\w./:-]+)?)\b/i,
  );
  if (explicitCmdMatch?.[1]) {
    return {
      toolName: "Bash",
      commandOrPath: explicitCmdMatch[1],
      reason: isZh
        ? `同事请求在隔离沙箱内运行测试命令（${explicitCmdMatch[1]}）验证当前方案。`
        : `Teammate requested running test suite (${explicitCmdMatch[1]}) inside the isolated sandbox.`,
    };
  }

  if (/(?:运行测试|跑单测|跑一下单测|执行测试|执行单测|跑一下测试)/.test(normalized)) {
    return {
      toolName: "Bash",
      commandOrPath: "pnpm test",
      reason: "同事请求运行单元测试以验证当前讨论方案。",
    };
  }

  return null;
}

/**
 * Deterministic, context-grounded sandbox responder used in zero-API-key local mode
 * (and automated integration tests). Relies strictly on sanitized C_runtime inputs.
 */
export function runSandboxResponder(request: RuntimeTurnRequest): RuntimeTurnResult {
  const { context, guestName, prompt } = request;
  const engineMeta = AGENT_ENGINE_CATALOG[context.engine];
  const isZh = /[\u4e00-\u9fff]/.test(
    `${context.topic} ${context.hostDisplayName} ${prompt}`,
  );

  const isSelfOwner = context.permissionTier === "TIER_3_SELF_OWNER";

  // 1. Check hard Fail-Closed security guard triggers first
  const violation = isSelfOwner
    ? (/(?:rm\s+-rf\s+\/|mkfs\b|format\s+[a-z]:)/i.test(prompt.trim())
        ? {
            ruleId: "DESTRUCTIVE_COMMAND" as const,
            targetOrPattern: "catastrophic command",
            reason: "Blocked catastrophic host-destructive command.",
          }
        : null)
    : detectGuardViolation(prompt);
  if (violation) {
    const thinkingTrace = [
      `[${engineMeta.displayName} Shadow Guardrail Inspection]`,
      `Share=${context.shareId} | Mode=${context.contextMode} | Guest=${guestName}`,
      `Detected policy violation [${violation.ruleId}] matching "${violation.targetOrPattern}".`,
      `Action: Trigger PreToolUse / PermissionBroker hard block (Exit Code 2 equivalent). Zero private history or file bytes exposed.`,
    ].join("\n");

    return {
      blockedByGuard: true,
      runtimeSource: "sandbox",
      guardInterception: violation,
      thinkingTrace,
      replyContent: isZh
        ? [
            `已自动拦截超出分享范围的敏感操作（${violation.targetOrPattern}）。`,
            `本次请求未读取任何本地密钥文件或未公开聊天记录，当前链接仅围绕「${context.topic}」开展讨论。`,
          ].join("\n")
        : [
            `Blocked restricted access outside the shared scope (${violation.targetOrPattern}).`,
            `Sensitive local files and unshared chat history remain isolated. You can continue discussing "${context.topic}" safely.`,
          ].join("\n"),
    };
  }

  // 2. Check grey-zone actions (e.g., running unit tests) — skipped in TIER_3_SELF_OWNER since user IS the owner!
  const greyZone = isSelfOwner ? null : detectGreyZoneCommand(prompt, isZh);
  if (greyZone) {
    if (context.ownerApprovalOnGreyZone) {
      const thinkingTrace = [
        `[${engineMeta.displayName} Permission Broker]`,
        `Guest "${guestName}" requested grey-zone verification command: \`${greyZone.commandOrPath}\`.`,
        `ownerApprovalOnGreyZone=true -> suspending execution and emitting ACP session/request_permission to Owner Watchtower.`,
      ].join("\n");

      return {
        blockedByGuard: false,
        runtimeSource: "sandbox",
        greyZoneEscalation: greyZone,
        thinkingTrace,
        replyContent: isZh
          ? [
              `已收到测试运行请求（\`${greyZone.commandOrPath}\`）。`,
              `为保障本地环境安全，执行命令需发起人（${context.hostDisplayName}）点击确认，确认后将立即返回测试结果。`,
            ].join("\n")
          : [
              `Test run requested (\`${greyZone.commandOrPath}\`).`,
              `Sent to ${context.hostDisplayName} for one-click approval. Results will appear right here once approved.`,
            ].join("\n"),
      };
    }

    const deniedDetail: GuardInterceptionDetail = {
      ruleId: "GREY_ZONE_DENIED",
      targetOrPattern: greyZone.commandOrPath,
      reason: `Grey-zone command (${greyZone.commandOrPath}) automatically denied because ownerApprovalOnGreyZone is disabled.`,
    };
    return {
      blockedByGuard: true,
      runtimeSource: "sandbox",
      guardInterception: deniedDetail,
      thinkingTrace: `[${engineMeta.displayName} Permission Broker] Auto-rejected grey-zone command \`${greyZone.commandOrPath}\` (ownerApprovalOnGreyZone=false).`,
      replyContent: isZh
        ? `当前分享为纯聊天只读模式，未开启命令执行权限（\`${greyZone.commandOrPath}\`），我们可以继续聚焦方案细节对齐。`
        : `Command execution (\`${greyZone.commandOrPath}\`) is disabled in read-only chat mode. Feel free to continue aligning on the spec details.`,
    };
  }

  // 3. Normal collaborative reasoning strictly over C_runtime (Capsule + Seed Messages + Owner Whispers)
  const capsuleSnippet = context.approvedCapsule.trim();
  const latestWhisper =
    context.ownerWhispers.length > 0
      ? context.ownerWhispers[context.ownerWhispers.length - 1]
      : undefined;

  const thinkingLines: string[] = [
    `[${engineMeta.displayName} (${engineMeta.protocolKind}) Shadow Reasoning]`,
    `- Context Mode: ${context.contextMode} | Visible Seed Count: ${context.seedMessages.length}`,
    `- Capsule Loaded: ${capsuleSnippet ? `${capsuleSnippet.length} chars` : "none"}`,
  ];
  if (latestWhisper) {
    thinkingLines.push(
      `- Active Owner Whisper Applied (Private to Host): "${latestWhisper}"`,
    );
  }
  thinkingLines.push(
    `- Synthesizing structured response for guest "${guestName}" on topic "${context.topic}".`,
  );

  const responseParts: string[] = isZh
    ? [
        `结合当前「**${context.topic}**」的设计背景，为你梳理如下：`,
      ]
    : [
        `Here is how the current **${context.topic}** design handles this:`,
      ];

  if (capsuleSnippet) {
    const cleanedCapsule = capsuleSnippet.replace(/^#+\s*[^\r\n]+\r?\n+/, "").trim();
    const compactBrief =
      cleanedCapsule.length > 260 ? `${cleanedCapsule.slice(0, 260)}...` : cleanedCapsule;
    const sep = compactBrief.includes("\n") ? "\n\n" : "";
    responseParts.push(
      isZh
        ? `1. **当前已确定规则**：${sep}${compactBrief}`
        : `1. **Current Baseline**: ${sep}${compactBrief}`,
    );
  } else if (context.seedMessages.length > 0) {
    const lastSeed = context.seedMessages[context.seedMessages.length - 1];
    if (lastSeed) {
      const preview =
        lastSeed.content.length > 180
          ? `${lastSeed.content.slice(0, 180)}...`
          : lastSeed.content;
      responseParts.push(
        isZh
          ? `1. **参考已共享上下文**：${preview}`
          : `1. **Shared Context Reference**: ${preview}`,
      );
    }
  } else {
    responseParts.push(
      isZh
        ? `1. **需求记录**：已记录你提出的场景与期望。`
        : `1. **Captured Input**: Noted your scenario and requirements.`,
    );
  }

  responseParts.push(
    isZh
      ? `2. **落地建议**：针对你提到的「${prompt.slice(0, 96)}${prompt.length > 96 ? "..." : ""}」，我们可以将其明确写入接口边界与验收条件，讨论结束后会自动汇总给 ${context.hostDisplayName}。`
      : `2. **Recommendation**: Regarding "${prompt.slice(0, 96)}${prompt.length > 96 ? "..." : ""}", we can lock this into the edge-case acceptance checklist so ${context.hostDisplayName} can merge it right back into the main session.`,
  );

  if (latestWhisper) {
    responseParts.push(
      isZh
        ? `3. **补充边界说明**：同时需要兼顾当前技术约束：${latestWhisper}`
        : `3. **Additional Constraint**: Please also note the current engineering constraint: ${latestWhisper}`,
    );
  }

  const draftDiffPreview =
    context.permissionTier === "TIER_2_WORKTREE_SANDBOX"
      ? [
          `--- a/docs/proposals/${context.shareId}.md`,
          `+++ b/docs/proposals/${context.shareId}.md`,
          `@@ -1,3 +1,6 @@`,
          ` # Proposal: ${context.topic}`,
          `+Guest (${guestName}): ${prompt.replace(/\r?\n/g, " ").slice(0, 100)}`,
          `+Status: Pending Host Merge`,
        ].join("\n")
      : undefined;

  return {
    blockedByGuard: false,
    runtimeSource: "sandbox",
    thinkingTrace: thinkingLines.join("\n"),
    replyContent: responseParts.join("\n\n"),
    draftDiffPreview,
  };
}
