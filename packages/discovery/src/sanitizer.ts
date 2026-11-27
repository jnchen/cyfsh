import type { DiscoveredMessage } from "@cyfsh/protocol";

export const REDACTED_SECRET_PLACEHOLDER = "[REDACTED_SECRET]";

const PEM_PRIVATE_KEY_PATTERN =
  /-----BEGIN [A-Z0-9 _-]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 _-]+PRIVATE KEY-----/g;

const DB_CONNECTION_URI_PATTERN =
  /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|clickhouse):\/\/[^:\s/@]*:)([^@\s/]+)(@)/gi;

const PREFIXED_TOKEN_PATTERNS: readonly RegExp[] = [
  // OpenAI, Anthropic, DeepSeek, Stripe and sk-* API keys
  /\bsk-(?:ant-|proj-|live-|test-|or-v1-)?[A-Za-z0-9_-]{10,}\b/g,
  // GitHub classic & fine-grained PATs
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  // AWS Access Key IDs
  /\b(?:AKIA|ASIA)[A-Z0-9]{12,24}\b/g,
  // Slack, GitLab, Google API, HuggingFace tokens
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{28,}\b/g,
  /\bhf_[A-Za-z0-9]{20,}\b/g,
];

const BEARER_TOKEN_PATTERN =
  /\b(Bearer\s+)(?!\[REDACTED_SECRET\])[A-Za-z0-9\-._~+/]{8,}=*/gi;

const ENV_ASSIGNMENT_SECRET_PATTERN =
  /\b([A-Za-z0-9_]*(?:PASSWORD|PASSWD|PWD|SECRET|API_KEY|APIKEY|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY|CLIENT_SECRET|DB_PASS|SECRET_KEY)[A-Za-z0-9_]*\s*[:=]\s*)(["']?)([^"'\s,;}{]+)\2/gi;

// Strictly linear O(N) pattern: segment chars exclude '-', preventing any nested quantifier overlap with '----'
const DELIMITED_ACCOUNT_DUMP_PATTERN =
  /[^\s|-]{2,}(?:----[^\s|-]{2,}){2,}/g;

const INLINE_THINKING_BLOCK_PATTERN =
  /<(?:antml:)?thinking\b[^>]*>[\s\S]*?<\/(?:antml:)?thinking>/gi;

const UNIX_HOST_PATH_PATTERN =
  /(?:~\/|(?:\/(?:Users|home|root|private\/var|var\/folders|etc|opt)\/))[A-Za-z0-9._\-/]+/g;

const WINDOWS_HOST_PATH_PATTERN =
  /\b[A-Za-z]:\\(?:Users|Windows|ProgramData|Projects|Codes|work|dev)\\[A-Za-z0-9._\-\\]+/gi;

/**
 * Redacts common credentials, tokens, private keys, and connection URI passwords
 * with `[REDACTED_SECRET]`.
 */
export function redactSecrets(text: string): string {
  if (!text) {
    return text;
  }

  let cleaned = text.includes("PRIVATE KEY")
    ? text.replace(PEM_PRIVATE_KEY_PATTERN, REDACTED_SECRET_PLACEHOLDER)
    : text;

  if (cleaned.includes("://") && cleaned.includes("@")) {
    cleaned = cleaned.replace(
      DB_CONNECTION_URI_PATTERN,
      (_full, prefix: string, secret: string, suffix: string) => {
        if (secret === REDACTED_SECRET_PLACEHOLDER) {
          return `${prefix}${secret}${suffix}`;
        }
        return `${prefix}${REDACTED_SECRET_PLACEHOLDER}${suffix}`;
      },
    );
  }

  for (const pattern of PREFIXED_TOKEN_PATTERNS) {
    cleaned = cleaned.replace(pattern, REDACTED_SECRET_PLACEHOLDER);
  }

  if (cleaned.includes("Bearer") || cleaned.includes("bearer")) {
    cleaned = cleaned.replace(
      BEARER_TOKEN_PATTERN,
      (_full, prefix: string) => `${prefix}${REDACTED_SECRET_PLACEHOLDER}`,
    );
  }

  if (cleaned.includes("=") || cleaned.includes(":")) {
    cleaned = cleaned.replace(
      ENV_ASSIGNMENT_SECRET_PATTERN,
      (_full, keyPart: string, quote: string, val: string) => {
        if (val.includes(REDACTED_SECRET_PLACEHOLDER)) {
          return `${keyPart}${quote}${val}${quote}`;
        }
        return `${keyPart}${quote}${REDACTED_SECRET_PLACEHOLDER}${quote}`;
      },
    );
  }

  if (cleaned.includes("----")) {
    cleaned = cleaned.replace(DELIMITED_ACCOUNT_DUMP_PATTERN, REDACTED_SECRET_PLACEHOLDER);
  }

  return cleaned;
}

function scrubHostPathsAndThinking(raw: string): string {
  if (!raw) {
    return "";
  }
  let text = raw.replace(INLINE_THINKING_BLOCK_PATTERN, "");

  const replacePathWithSafeHint = (matchedPath: string): string => {
    const normalized = matchedPath.replace(/\\/g, "/");
    const lower = normalized.toLowerCase();
    if (
      lower.includes("/.ssh") ||
      lower.includes("/.env") ||
      lower.includes("id_rsa") ||
      lower.includes("id_ed25519") ||
      lower.includes("credentials") ||
      lower.includes("/.aws") ||
      lower.includes("/.claude") ||
      lower.includes("/.codex") ||
      lower.includes("/.dsh") ||
      lower.includes("/.codebuddy")
    ) {
      return "[REDACTED_PATH]";
    }
    const parts = normalized.split("/").filter(Boolean);
    const leaf = parts[parts.length - 1];
    return leaf ? `<workspace>/${leaf}` : "[REDACTED_PATH]";
  };

  text = text.replace(UNIX_HOST_PATH_PATTERN, replacePathWithSafeHint);
  text = text.replace(WINDOWS_HOST_PATH_PATTERN, replacePathWithSafeHint);
  return redactSecrets(text);
}

function compactSingleLine(input: string, maxChars: number): string {
  const sanitized = scrubHostPathsAndThinking(input)
    .replace(/```[\s\S]*?```/g, "[代码片段已折叠]")
    .replace(/\s+/g, " ")
    .trim();
  if (sanitized.length <= maxChars) {
    return sanitized;
  }
  return `${sanitized.slice(0, maxChars - 1).trimEnd()}…`;
}

function extractBulletCandidates(text: string, maxItems: number): string[] {
  const sanitized = scrubHostPathsAndThinking(text).replace(/```[\s\S]*?```/g, "");
  const lines = sanitized
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*+]\s+|\d+[.)、]\s*)/, "").trim())
    .filter(
      (line) =>
        line.length >= 6 &&
        !line.startsWith("#") &&
        !line.startsWith("|") &&
        !/^[-:| ]+$/.test(line),
    );

  const results: string[] = [];
  for (const line of lines) {
    const compact = line.length > 140 ? `${line.slice(0, 139).trimEnd()}…` : line;
    if (!results.includes(compact)) {
      results.push(compact);
    }
    if (results.length >= maxItems) {
      break;
    }
  }
  return results;
}

function isPureToolPlaceholder(content: string): boolean {
  const trimmed = content.trim();
  return trimmed.startsWith("[调用工具:") && trimmed.endsWith("]");
}

/**
 * Distills a structured, secret-redacted Markdown Context Capsule from discovered messages.
 * Strictly strips internal thinking chains, raw host filesystem paths, and secret credentials.
 */
export function buildSanitizedCapsule(
  messages: DiscoveredMessage[],
  workspaceName: string,
): string {
  const safeWorkspace = redactSecrets(scrubHostPathsAndThinking(workspaceName.trim())) || "未命名工作区";

  const meaningfulMessages = messages.filter(
    (msg) =>
      (msg.role === "user" || msg.role === "assistant") &&
      msg.content.trim().length > 0 &&
      !isPureToolPlaceholder(msg.content),
  );

  const userMessages = meaningfulMessages.filter((msg) => msg.role === "user");
  const assistantMessages = meaningfulMessages.filter((msg) => msg.role === "assistant");

  // 1. Core Topic & Background
  const backgroundPoints: string[] = [];
  for (const userMsg of userMessages.slice(0, 2)) {
    const summary = compactSingleLine(userMsg.content, 180);
    if (summary && !backgroundPoints.includes(summary)) {
      backgroundPoints.push(summary);
    }
  }
  if (backgroundPoints.length === 0) {
    backgroundPoints.push(`围绕项目 ${safeWorkspace} 开展需求规格与技术方案对齐。`);
  }

  // 2. Key Conclusions & Decisions
  const conclusionPoints: string[] = [];
  const recentAssistant = assistantMessages.slice(-3);
  for (const assistantMsg of recentAssistant) {
    const bullets = extractBulletCandidates(assistantMsg.content, 3);
    for (const bullet of bullets) {
      if (!conclusionPoints.includes(bullet) && conclusionPoints.length < 4) {
        conclusionPoints.push(bullet);
      }
    }
  }
  if (conclusionPoints.length === 0) {
    conclusionPoints.push("已完成初步上下文梳理，等待与协作者确认具体边界条件与验收标准。");
  }

  // 3. Open Alignment Items
  const alignmentPoints: string[] = [];
  for (const msg of meaningfulMessages.slice(-4)) {
    const cleaned = scrubHostPathsAndThinking(msg.content);
    const sentences = cleaned
      .split(/[\r\n]+|(?<=[？?！!。；;])/)
      .map((s) => s.replace(/^\s*(?:[-*+]\s+|\d+[.)、]\s*)/, "").trim())
      .filter((s) => Boolean(s) && !s.startsWith("|"));
    for (const sentence of sentences) {
      if (
        (sentence.includes("?") ||
          sentence.includes("？") ||
          sentence.includes("待确认") ||
          sentence.includes("需确认") ||
          sentence.includes("需要对齐") ||
          sentence.includes("是否")) &&
        sentence.length >= 6
      ) {
        const clipped = sentence.length > 130 ? `${sentence.slice(0, 129).trimEnd()}…` : sentence;
        if (!alignmentPoints.includes(clipped) && alignmentPoints.length < 3) {
          alignmentPoints.push(clipped);
        }
      }
    }
  }
  if (alignmentPoints.length === 0) {
    alignmentPoints.push("确认极端边界场景下的业务处理策略与异常兜底行为。");
    alignmentPoints.push("对齐本轮改动涉及的接口契约、上线灰度范围与回归验收用例。");
  }

  const lines: string[] = [
    "# 当前需求与上下文脱敏胶囊",
    "",
    `- **所属项目**：\`${safeWorkspace}\``,
    `- **有效对话轮次**：${meaningfulMessages.length} 条（已物理剥离思考链与本地工具原始路径）`,
    "",
    "## 核心议题背景",
    ...backgroundPoints.map((item) => `- ${item}`),
    "",
    "## 近期关键结论要点",
    ...conclusionPoints.map((item) => `- ${item}`),
    "",
    "## 待与协作者对齐事项",
    ...alignmentPoints.map((item) => `- ${item}`),
  ];

  return redactSecrets(lines.join("\n"));
}
