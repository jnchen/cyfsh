import {
  AGENT_ENGINE_CATALOG,
  type AgentEngineId,
  type ContextMode,
  type DiscoveredSession,
  type EngineHealthStatus,
  type PermissionTier,
  type ShareRecord,
  type ShareStatus,
} from "@cyfsh/protocol";

export type Locale = "zh-CN" | "en";
export type ThemeMode = "light" | "dark";

export const ALL_ENGINE_IDS: readonly AgentEngineId[] = [
  "claude-code",
  "codex",
  "opencode",
  "dsh",
  "codebuddy",
] as const;

export interface EngineVisualMeta {
  id: AgentEngineId;
  shortName: string;
  vendor: string;
  protocolTag: string;
  badgeClass: string;
  dotOnlineClass: string;
}

export const ENGINE_VISUAL_META: Record<AgentEngineId, EngineVisualMeta> = {
  "claude-code": {
    id: "claude-code",
    shortName: "Claude",
    vendor: "Anthropic",
    protocolTag: "Stream-JSON",
    badgeClass:
      "bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-zinc-800/90 dark:text-zinc-300 dark:border-zinc-700/80",
    dotOnlineClass: "bg-blue-600 dark:bg-blue-400",
  },
  codex: {
    id: "codex",
    shortName: "Codex",
    vendor: "OpenAI",
    protocolTag: "App-Server",
    badgeClass:
      "bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-zinc-800/90 dark:text-zinc-300 dark:border-zinc-700/80",
    dotOnlineClass: "bg-blue-600 dark:bg-blue-400",
  },
  opencode: {
    id: "opencode",
    shortName: "OpenCode",
    vendor: "SST",
    protocolTag: "HTTP + ACP",
    badgeClass:
      "bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-zinc-800/90 dark:text-zinc-300 dark:border-zinc-700/80",
    dotOnlineClass: "bg-blue-600 dark:bg-blue-400",
  },
  dsh: {
    id: "dsh",
    shortName: "Dsh",
    vendor: "DeepSeek",
    protocolTag: "Cordis ACP",
    badgeClass:
      "bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-zinc-800/90 dark:text-zinc-300 dark:border-zinc-700/80",
    dotOnlineClass: "bg-blue-600 dark:bg-blue-400",
  },
  codebuddy: {
    id: "codebuddy",
    shortName: "CodeBuddy",
    vendor: "Tencent",
    protocolTag: "Headless",
    badgeClass:
      "bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-zinc-800/90 dark:text-zinc-300 dark:border-zinc-700/80",
    dotOnlineClass: "bg-blue-600 dark:bg-blue-400",
  },
};

export interface ContextModeMeta {
  mode: ContextMode;
  code: string;
  title: string;
  badge: string;
  guestViewSummary: string;
  runtimeContextSummary: string;
  cautionNote?: string;
}

export const CONTEXT_MODE_META: Record<ContextMode, ContextModeMeta> = {
  MODE_A_BLIND_CAPSULE: {
    mode: "MODE_A_BLIND_CAPSULE",
    code: "DEFAULT",
    title: "Hide History",
    badge: "Recommended",
    guestViewSummary: "Colleague opens a clean chat while AI keeps your current project context",
    runtimeContextSummary: "Only your summary brief is shared with AI",
  },
  MODE_B_CHERRY_PICK: {
    mode: "MODE_B_CHERRY_PICK",
    code: "SELECT",
    title: "Selected Messages Only",
    badge: "Custom",
    guestViewSummary: "Colleague only sees the specific messages you check",
    runtimeContextSummary: "Checked messages + brief summary",
  },
  MODE_C_FULL_FORK: {
    mode: "MODE_C_FULL_FORK",
    code: "FULL",
    title: "Full Conversation",
    badge: "Teammates",
    guestViewSummary: "Colleague can read prior turns and continue in a safe branch",
    runtimeContextSummary: "Forks full session memory without modifying your main thread",
    cautionNote: "Prior session context stays accessible to AI. Best for trusted teammates.",
  },
  MODE_D_CLEAN_INTERVIEW: {
    mode: "MODE_D_CLEAN_INTERVIEW",
    code: "BLANK",
    title: "Blank Session",
    badge: "Zero Context",
    guestViewSummary: "Fresh chat with topic title only and zero prior context",
    runtimeContextSummary: "Zero prior history injected",
  },
};

const CONTEXT_MODE_META_ZH: Record<ContextMode, ContextModeMeta> = {
  MODE_A_BLIND_CAPSULE: {
    mode: "MODE_A_BLIND_CAPSULE",
    code: "推荐",
    title: "不让同事看历史",
    badge: "默认推荐",
    guestViewSummary: "同事打开是干净新对话，但 AI 知道当前需求背景",
    runtimeContextSummary: "仅向 AI 提供脱敏背景摘要",
  },
  MODE_B_CHERRY_PICK: {
    mode: "MODE_B_CHERRY_PICK",
    code: "按条选",
    title: "仅看我勾选的几条",
    badge: "自由勾选",
    guestViewSummary: "在对话里勾哪几条，同事就只看到哪几条",
    runtimeContextSummary: "勾选消息 + 背景摘要",
  },
  MODE_C_FULL_FORK: {
    mode: "MODE_C_FULL_FORK",
    code: "完整",
    title: "可看完整对话",
    badge: "同组同事",
    guestViewSummary: "同事能看到之前的对话，并在独立分支里接着聊",
    runtimeContextSummary: "派生独立分支，不影响你的主会话",
    cautionNote: "AI 会保留完整上下文记忆，适合发给同组研发同事。",
  },
  MODE_D_CLEAN_INTERVIEW: {
    mode: "MODE_D_CLEAN_INTERVIEW",
    code: "空白",
    title: "纯空白新对话",
    badge: "零背景",
    guestViewSummary: "完全不带任何历史背景，仅展示讨论标题",
    runtimeContextSummary: "零历史注入",
  },
};

export function getContextModeMeta(mode: ContextMode, locale: Locale = "en"): ContextModeMeta {
  return locale === "zh-CN" ? CONTEXT_MODE_META_ZH[mode] : CONTEXT_MODE_META[mode];
}

export interface PermissionTierMeta {
  tier: PermissionTier;
  code: string;
  title: string;
  summary: string;
  guardTag: string;
}

export const PERMISSION_TIER_META: Record<PermissionTier, PermissionTierMeta> = {
  TIER_1_DISCUSS_AND_DRAFT: {
    tier: "TIER_1_DISCUSS_AND_DRAFT",
    code: "READ-ONLY",
    title: "Chat & Read-Only",
    summary: "Colleague can discuss and draft ideas; modifying files or running commands is blocked.",
    guardTag: "Read-only",
  },
  TIER_2_WORKTREE_SANDBOX: {
    tier: "TIER_2_WORKTREE_SANDBOX",
    code: "SANDBOX",
    title: "Isolated Sandbox (With Approval)",
    summary: "Runs in a separate Git worktree; sensitive commands require your live approval.",
    guardTag: "Approval gated",
  },
  TIER_3_SELF_OWNER: {
    tier: "TIER_3_SELF_OWNER",
    code: "OWNER",
    title: "Owner Full Control (Remote Self)",
    summary: "Full workspace read, edit, and test/command execution for your own remote browser.",
    guardTag: "Owner full access",
  },
};

const PERMISSION_TIER_META_ZH: Record<PermissionTier, PermissionTierMeta> = {
  TIER_1_DISCUSS_AND_DRAFT: {
    tier: "TIER_1_DISCUSS_AND_DRAFT",
    code: "只读",
    title: "仅聊天讨论（只读安全）",
    summary: "可自由讨论需求与方案，禁止修改本地代码或执行终端命令。",
    guardTag: "只读保护",
  },
  TIER_2_WORKTREE_SANDBOX: {
    tier: "TIER_2_WORKTREE_SANDBOX",
    code: "沙箱",
    title: "允许沙箱试跑（需我审批）",
    summary: "在隔离目录运行，涉及运行测试等操作需经过你点击同意。",
    guardTag: "需主人审批",
  },
  TIER_3_SELF_OWNER: {
    tier: "TIER_3_SELF_OWNER",
    code: "主控",
    title: "本人远程全权限（读写代码 + 命令）",
    summary: "完整开放当前项目代码读写与构建测试命令，无需回电脑前点审批。",
    guardTag: "本人全权限",
  },
};

export function getPermissionTierMeta(
  tier: PermissionTier,
  locale: Locale = "en",
): PermissionTierMeta {
  return locale === "zh-CN" ? PERMISSION_TIER_META_ZH[tier] : PERMISSION_TIER_META[tier];
}

export function formatRelativeTime(iso: string, locale: Locale = "en"): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return locale === "zh-CN" ? "刚刚" : "recent";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return locale === "zh-CN" ? "刚刚" : "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === "zh-CN" ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return locale === "zh-CN" ? `${diffHr} 小时前` : `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return locale === "zh-CN" ? `${diffDay} 天前` : `${diffDay}d ago`;
  return new Date(ts).toISOString().slice(0, 10);
}

export function formatClockTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "--:--";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatCountdown(
  expiresAtIso: string,
  nowMs: number = Date.now(),
  locale: Locale = "en",
): {
  label: string;
  expired: boolean;
  urgent: boolean;
} {
  const target = Date.parse(expiresAtIso);
  if (Number.isNaN(target)) {
    return { label: "--:--", expired: false, urgent: false };
  }
  const remainingSec = Math.floor((target - nowMs) / 1000);
  if (remainingSec <= 0) {
    return {
      label: locale === "zh-CN" ? "已结束" : "Ended",
      expired: true,
      urgent: true,
    };
  }
  const hours = Math.floor(remainingSec / 3600);
  const mins = Math.floor((remainingSec % 3600) / 60);
  const secs = remainingSec % 60;
  if (hours > 0) {
    return {
      label: `${hours}h ${String(mins).padStart(2, "0")}m`,
      expired: false,
      urgent: false,
    };
  }
  return {
    label: `${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`,
    expired: false,
    urgent: mins < 5,
  };
}

export function isShareEnded(status: ShareStatus): boolean {
  return status === "REVOKED" || status === "MERGED" || status === "ARCHIVED";
}

export function isShareLive(
  share: Pick<ShareRecord, "status" | "expiresAt">,
  nowMs: number = Date.now(),
): boolean {
  if (isShareEnded(share.status)) {
    return false;
  }
  const exp = Date.parse(share.expiresAt);
  return Number.isNaN(exp) || exp > nowMs;
}

export function formatShareStatusLabel(
  status: ShareStatus,
  locale: Locale = "en",
): {
  label: string;
  pillClass: string;
} {
  const isZh = locale === "zh-CN";
  switch (status) {
    case "ACTIVE":
      return {
        label: isZh ? "分享中" : "Active",
        pillClass:
          "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-950/60 dark:text-blue-300",
      };
    case "AWAITING_APPROVAL":
      return {
        label: isZh ? "待你审批" : "Needs Approval",
        pillClass:
          "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/50 dark:bg-amber-950/70 dark:text-amber-300",
      };
    case "PAUSED":
      return {
        label: isZh ? "已暂停" : "Paused",
        pillClass:
          "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/40 dark:bg-amber-950/50 dark:text-amber-200",
      };
    case "REVOKED":
    case "MERGED":
    case "ARCHIVED":
      return {
        label: isZh ? "已结束" : "Ended",
        pillClass:
          "border-slate-200 bg-slate-100 text-slate-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
      };
  }
}

export function normalizeEngineHealthList(
  rawEngines: EngineHealthStatus[],
  sessions: DiscoveredSession[],
): EngineHealthStatus[] {
  const byId = new Map<AgentEngineId, EngineHealthStatus>();
  for (const item of rawEngines) {
    byId.set(item.engine, item);
  }
  return ALL_ENGINE_IDS.map((engineId) => {
    const existing = byId.get(engineId);
    if (existing) return existing;
    const descriptor = AGENT_ENGINE_CATALOG[engineId];
    const count = sessions.filter((s) => s.engine === engineId).length;
    return {
      engine: engineId,
      displayName: descriptor.displayName,
      binaryInstalled: count > 0,
      storageDetected: count > 0,
      storageRoot: descriptor.defaultStorageHint,
      discoveredSessionCount: count,
    };
  });
}

export type ParsedAppRoute =
  | { view: "owner" }
  | { view: "guest"; shareId: string; hashSecret: string };

export function parseAppRoute(loc: Location = window.location): ParsedAppRoute {
  const pathname = loc.pathname;
  const pathMatch = /^\/s\/([^/?#]+)/.exec(pathname);
  const rawHash = loc.hash.startsWith("#") ? loc.hash.slice(1) : loc.hash;

  if (pathMatch && pathMatch[1]) {
    return {
      view: "guest",
      shareId: decodeURIComponent(pathMatch[1]),
      hashSecret: rawHash.trim(),
    };
  }

  const params = new URLSearchParams(loc.search);
  const queryShare = params.get("share");
  if (queryShare && queryShare.trim().length > 0) {
    return {
      view: "guest",
      shareId: queryShare.trim(),
      hashSecret: rawHash.trim(),
    };
  }

  const hashRouteMatch = /^\/s\/([^?#]+)(?:#(.+))?$/.exec(rawHash);
  if (hashRouteMatch && hashRouteMatch[1]) {
    return {
      view: "guest",
      shareId: decodeURIComponent(hashRouteMatch[1]),
      hashSecret: (hashRouteMatch[2] ?? "").trim(),
    };
  }

  return { view: "owner" };
}

const GUEST_SECRET_KEY_PREFIX = "cyf:guest-secret:";
const OWNER_SECRET_KEY_PREFIX = "cyf:owner-secret:";
const GUEST_TOKEN_KEY_PREFIX = "cyf:guest-token:";
const GUEST_NAME_KEY_PREFIX = "cyf:guest-name:";

export function saveOwnerShareSecret(shareId: string, secret: string): void {
  if (!secret) return;
  try {
    window.sessionStorage.setItem(`${OWNER_SECRET_KEY_PREFIX}${shareId}`, secret);
    window.localStorage.setItem(`${OWNER_SECRET_KEY_PREFIX}${shareId}`, secret);
  } catch {
    // Ignore storage quota errors
  }
}

export function getOwnerShareSecret(shareId: string): string {
  try {
    return (
      window.sessionStorage.getItem(`${OWNER_SECRET_KEY_PREFIX}${shareId}`) ??
      window.localStorage.getItem(`${OWNER_SECRET_KEY_PREFIX}${shareId}`) ??
      ""
    );
  } catch {
    return "";
  }
}

export function resolveAndCacheGuestSecret(shareId: string, hashSecret: string): string {
  try {
    if (hashSecret && !hashSecret.startsWith("/s/")) {
      window.sessionStorage.setItem(`${GUEST_SECRET_KEY_PREFIX}${shareId}`, hashSecret);
      return hashSecret;
    }
    return (
      window.sessionStorage.getItem(`${GUEST_SECRET_KEY_PREFIX}${shareId}`) ??
      window.localStorage.getItem(`${OWNER_SECRET_KEY_PREFIX}${shareId}`) ??
      ""
    );
  } catch {
    return hashSecret;
  }
}

export function saveGuestSessionAuth(shareId: string, token: string, guestName: string): void {
  try {
    window.sessionStorage.setItem(`${GUEST_TOKEN_KEY_PREFIX}${shareId}`, token);
    window.sessionStorage.setItem(`${GUEST_NAME_KEY_PREFIX}${shareId}`, guestName);
  } catch {
    // Ignore
  }
}

export function loadGuestSessionAuth(shareId: string): { token: string; guestName: string } {
  try {
    return {
      token: window.sessionStorage.getItem(`${GUEST_TOKEN_KEY_PREFIX}${shareId}`) ?? "",
      guestName: window.sessionStorage.getItem(`${GUEST_NAME_KEY_PREFIX}${shareId}`) ?? "",
    };
  } catch {
    return { token: "", guestName: "" };
  }
}

export function clearGuestSessionAuth(shareId: string): void {
  try {
    window.sessionStorage.removeItem(`${GUEST_TOKEN_KEY_PREFIX}${shareId}`);
  } catch {
    // Ignore
  }
}

const PUBLIC_ORIGIN_STORAGE_KEY = "cyf:public-base-url";

export function normalizeCustomOriginInput(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      return `${u.protocol}//${u.host}${u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "")}`;
    } catch {
      return trimmed;
    }
  }
  const isIpOrLocal = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\])(?::\d+)?$/i.test(
    trimmed,
  );
  const withScheme = `${isIpOrLocal ? "http" : "https"}://${trimmed}`;
  try {
    const u = new URL(withScheme);
    return `${u.protocol}//${u.host}`;
  } catch {
    return withScheme;
  }
}

export function loadSavedPublicOrigin(): string {
  try {
    return window.localStorage.getItem(PUBLIC_ORIGIN_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function savePublicOrigin(raw: string): void {
  try {
    const trimmed = raw.trim();
    if (trimmed) {
      window.localStorage.setItem(PUBLIC_ORIGIN_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(PUBLIC_ORIGIN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function rewriteShareUrlOrigin(shareUrl: string, customOrigin?: string): string {
  const normalizedOrigin = customOrigin ? normalizeCustomOriginInput(customOrigin) : "";
  if (!normalizedOrigin) return shareUrl;
  try {
    const parsed = new URL(shareUrl, window.location.origin);
    return `${normalizedOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return shareUrl;
  }
}

export function buildFullShareUrl(
  shareId: string,
  shareUrlPath?: string,
  ephemeralSecret?: string,
  customOrigin?: string,
): string {
  const origin =
    (customOrigin ? normalizeCustomOriginInput(customOrigin) : "") || window.location.origin;
  const basePath =
    shareUrlPath && shareUrlPath.startsWith("/")
      ? shareUrlPath.split("#")[0] ?? `/s/${encodeURIComponent(shareId)}`
      : `/s/${encodeURIComponent(shareId)}`;
  const secret = ephemeralSecret ?? getOwnerShareSecret(shareId);
  return secret ? `${origin}${basePath}#${secret}` : `${origin}${basePath}`;
}
