import {
  AGENT_ENGINE_CATALOG,
  type AgentEngineId,
  type ContextMode,
  type EngineHealthStatus,
  type DiscoveredSession,
  type PermissionTier,
  type ShareStatus,
} from "@cyfsh/protocol";

export type Locale = "zh-CN" | "en";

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
    shortName: "Claude Code",
    vendor: "Anthropic",
    protocolTag: "Stream-JSON",
    badgeClass: "border-zinc-700/90 bg-zinc-900 text-zinc-200",
    dotOnlineClass: "bg-emerald-400",
  },
  codex: {
    id: "codex",
    shortName: "Codex",
    vendor: "OpenAI",
    protocolTag: "App-Server RPC",
    badgeClass: "border-zinc-700/90 bg-zinc-900 text-zinc-200",
    dotOnlineClass: "bg-emerald-400",
  },
  opencode: {
    id: "opencode",
    shortName: "OpenCode",
    vendor: "SST",
    protocolTag: "HTTP + ACP",
    badgeClass: "border-zinc-700/90 bg-zinc-900 text-zinc-200",
    dotOnlineClass: "bg-emerald-400",
  },
  dsh: {
    id: "dsh",
    shortName: "Dsh",
    vendor: "DeepSeek",
    protocolTag: "Cordis ACP",
    badgeClass: "border-zinc-700/90 bg-zinc-900 text-zinc-200",
    dotOnlineClass: "bg-emerald-400",
  },
  codebuddy: {
    id: "codebuddy",
    shortName: "CodeBuddy",
    vendor: "Tencent Cloud",
    protocolTag: "Headless Serve",
    badgeClass: "border-zinc-700/90 bg-zinc-900 text-zinc-200",
    dotOnlineClass: "bg-emerald-400",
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
    code: "MODE A",
    title: "Blind Spec Capsule",
    badge: "Default Safe",
    guestViewSummary: "Guest UI displays zero prior history",
    runtimeContextSummary: "Clean shadow session seeded only with approved capsule",
  },
  MODE_B_CHERRY_PICK: {
    mode: "MODE_B_CHERRY_PICK",
    code: "MODE B",
    title: "Cherry-Pick Slice",
    badge: "Selective",
    guestViewSummary: "Guest UI shows only checked messages",
    runtimeContextSummary: "Clean shadow session injected with selected messages + capsule",
  },
  MODE_C_FULL_FORK: {
    mode: "MODE_C_FULL_FORK",
    code: "MODE C",
    title: "Native Full Fork",
    badge: "Trusted Dev",
    guestViewSummary: "Guest UI displays sanitized conversation history",
    runtimeContextSummary: "Native --fork-session / thread/fork with full memory",
    cautionNote:
      "Full session memory remains accessible to the agent runtime. Use only with trusted engineering peers.",
  },
  MODE_D_CLEAN_INTERVIEW: {
    mode: "MODE_D_CLEAN_INTERVIEW",
    code: "MODE D",
    title: "Clean Room Interview",
    badge: "Zero Context",
    guestViewSummary: "Guest UI displays topic prompt only",
    runtimeContextSummary: "Fresh session with zero prior context injection",
  },
};

const CONTEXT_MODE_META_ZH: Record<ContextMode, ContextModeMeta> = {
  MODE_A_BLIND_CAPSULE: {
    mode: "MODE_A_BLIND_CAPSULE",
    code: "MODE A",
    title: "盲盒规格胶囊",
    badge: "默认安全",
    guestViewSummary: "同事端不显示任何历史对话记录",
    runtimeContextSummary: "全新影子会话仅注入已审阅的脱敏规格胶囊",
  },
  MODE_B_CHERRY_PICK: {
    mode: "MODE_B_CHERRY_PICK",
    code: "MODE B",
    title: "按条勾选历史",
    badge: "选择透出",
    guestViewSummary: "同事端仅展示已勾选的历史消息片段",
    runtimeContextSummary: "全新影子会话注入勾选消息与脱敏规格胶囊",
  },
  MODE_C_FULL_FORK: {
    mode: "MODE_C_FULL_FORK",
    code: "MODE C",
    title: "原生完整分支",
    badge: "可信研发",
    guestViewSummary: "同事端显示脱敏后的历史对话时间线",
    runtimeContextSummary: "调用原生 --fork-session / thread/fork 继承完整记忆",
    cautionNote: "智能体运行时仍可访问完整历史记忆，请仅对同组可信研发同事开启。",
  },
  MODE_D_CLEAN_INTERVIEW: {
    mode: "MODE_D_CLEAN_INTERVIEW",
    code: "MODE D",
    title: "洁净室需求访谈",
    badge: "零上下文",
    guestViewSummary: "同事端仅显示议题说明，零先验引导",
    runtimeContextSummary: "全新空白会话，不注入任何历史上下文",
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
    code: "TIER 1",
    title: "Discuss & Draft Lock",
    summary: "Read-only repo inspection + virtual draft buffer. Shell execution and repo writes blocked.",
    guardTag: "Read-Only + Draft Lock",
  },
  TIER_2_WORKTREE_SANDBOX: {
    tier: "TIER_2_WORKTREE_SANDBOX",
    code: "TIER 2",
    title: "Isolated Worktree Sandbox",
    summary: "Ephemeral Git worktree isolation. Grey-zone shell commands gated by live Owner approval.",
    guardTag: "Git Worktree + Broker",
  },
};

const PERMISSION_TIER_META_ZH: Record<PermissionTier, PermissionTierMeta> = {
  TIER_1_DISCUSS_AND_DRAFT: {
    tier: "TIER_1_DISCUSS_AND_DRAFT",
    code: "TIER 1",
    title: "纯讨论与草稿锁",
    summary: "仓库只读检索 + 虚拟草稿区缓存，物理阻断源码写入与终端命令执行。",
    guardTag: "只读 + 草稿锁",
  },
  TIER_2_WORKTREE_SANDBOX: {
    tier: "TIER_2_WORKTREE_SANDBOX",
    code: "TIER 2",
    title: "隔离 Worktree 沙箱",
    summary: "独立临时 Git Worktree 隔离运行，灰区命令须经主人实时在线审批。",
    guardTag: "Worktree 隔离 + 审批",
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
  if (Number.isNaN(ts)) return "--:--:--";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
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
      label: locale === "zh-CN" ? "已过期" : "Expired",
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
        label: isZh ? "进行中" : "ACTIVE",
        pillClass: "border-emerald-500/40 bg-emerald-950/70 text-emerald-300",
      };
    case "AWAITING_APPROVAL":
      return {
        label: isZh ? "等待主人审批" : "AWAITING APPROVAL",
        pillClass: "border-amber-500/50 bg-amber-950/70 text-amber-300",
      };
    case "PAUSED":
      return {
        label: isZh ? "已暂停" : "PAUSED",
        pillClass: "border-amber-500/40 bg-amber-950/50 text-amber-200",
      };
    case "REVOKED":
      return {
        label: isZh ? "已关闭" : "CLOSED",
        pillClass: "border-rose-500/40 bg-rose-950/60 text-rose-300",
      };
    case "MERGED":
      return {
        label: isZh ? "已回流主会话" : "MERGED",
        pillClass: "border-emerald-500/40 bg-emerald-950/50 text-emerald-200",
      };
    case "ARCHIVED":
      return {
        label: isZh ? "已归档" : "ARCHIVED",
        pillClass: "border-zinc-700 bg-zinc-900 text-zinc-400",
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
    // Ignore storage quota errors in restricted browsing contexts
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
    // Ignore storage quota errors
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

export function buildFullShareUrl(
  shareId: string,
  shareUrlPath?: string,
  ephemeralSecret?: string,
): string {
  const origin = window.location.origin;
  const basePath =
    shareUrlPath && shareUrlPath.startsWith("/")
      ? shareUrlPath.split("#")[0] ?? `/s/${encodeURIComponent(shareId)}`
      : `/s/${encodeURIComponent(shareId)}`;
  const secret = ephemeralSecret ?? getOwnerShareSecret(shareId);
  return secret ? `${origin}${basePath}#${secret}` : `${origin}${basePath}`;
}
