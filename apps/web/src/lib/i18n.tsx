import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Locale, ThemeMode } from "./format";

export type { Locale, ThemeMode };

const LOCALE_STORAGE_KEY = "cyf:locale";
const THEME_STORAGE_KEY = "cyf:theme";

export interface UiMessages {
  common: {
    brandSubtitle: string;
    copy: string;
    copied: string;
    all: string;
    clear: string;
    close: string;
    closeSplitPreviewAria: string;
    switchLanguageAria: string;
    switchThemeAria: string;
    toggleSidebarAria: string;
  };
  topbar: {
    localSandbox: string;
    localSandboxTitle: string;
    shareBtn: string;
    remoteSelfBtn: string;
    activeSharesBtn: (count: number) => string;
    shareHistoryBtn: (count: number) => string;
    splitGuestPortal: string;
    closeSplitPortal: string;
    rescan: string;
  };
  studio: {
    mintFailedFallback: string;
    pickingBanner: (count: number) => string;
    finishPickingBtn: string;
    cancelPickingBtn: string;
    remoteGuardTitle: string;
    remoteGuardDesc: string;
    remoteLinkPlaceholder: string;
    remoteOpenBtn: string;
  };
  explorer: {
    ariaLabel: string;
    heading: string;
    filterPlaceholder: string;
    clearSearchAria: string;
    engineTablistAria: string;
    loadingAria: string;
    emptyTitle: string;
    emptyDesc: string;
    resetFilters: string;
    sampleBadge: string;
    msgsCount: (count: number) => string;
    scanningPreparing: string;
    scanningEngine: (engineName: string) => string;
    scanProgressStats: (
      scanned: number,
      total: number,
      found: number,
      ms: number,
    ) => string;
    scanCompletedBadge: (ms: number, cached: boolean) => string;
    loadMoreSessions: (remaining: number) => string;
  };
  transcript: {
    ariaLabel: string;
    selectPromptTitle: string;
    selectPromptDesc: string;
    turnsIndexed: (count: number) => string;
    cherryPickSummary: (picked: number, total: number) => string;
    selectAll: string;
    includeMsgAria: (idx: number) => string;
    roleHost: string;
    roleAgent: string;
    roleSystem: string;
    sharedToGuest: string;
    thoughtToggle: (hasThinking: boolean, toolCount: number) => string;
    sensitiveStripped: string;
  };
  mint: {
    tabTeammate: string;
    tabSelfRemote: string;
    modalTitle: string;
    modalSubtitle: string;
    selfModalTitle: string;
    selfModalSubtitle: string;
    readyTitle: string;
    readySubtitle: string;
    selfReadyTitle: string;
    selfReadySubtitle: string;
    selfPresetSummary: string;
    publicUrlLabel: string;
    publicUrlPlaceholder: string;
    publicUrlHint: string;
    modeHeading: string;
    pickMessagesAction: string;
    pickedCount: (count: number) => string;
    topicLabel: string;
    topicPlaceholder: string;
    moreSettings: string;
    hideSettings: string;
    hostLabel: string;
    hostPlaceholder: string;
    capsuleLabel: string;
    resetCapsule: string;
    capsulePlaceholder: string;
    tierHeading: string;
    maxTurnsLabel: string;
    ttlLabel: string;
    passcodeLabel: string;
    passcodePlaceholder: string;
    mintingBtn: string;
    mintBtn: string;
    selfMintBtn: string;
    openAuditBtn: string;
    previewColleagueBtn: string;
    previewSelfBtn: string;
    errSelectSession: string;
    errTopicShort: string;
    errHostRequired: string;
    errPickMessage: string;
  };
  watchtower: {
    drawerTitle: string;
    emptyTitle: string;
    emptyDesc: string;
    channelSelectLabel: string;
    historyCountBadge: (idx: number, total: number) => string;
    historyFilterAll: (count: number) => string;
    historyFilterActive: (count: number) => string;
    historyFilterEnded: (count: number) => string;
    audienceSelfBadge: string;
    audienceTeammateBadge: string;
    emptyFilteredShares: string;
    secretLinkTitle: string;
    copySecretLink: string;
    linkCopied: string;
    openAsColleague: string;
    hideSplit: string;
    splitPreview: string;
    turnsUsed: (used: number, max: number) => string;
    closingBtn: string;
    killSwitchBtn: string;
    greyZoneIntercepted: string;
    pendingBadge: string;
    colleagueLabel: string;
    toolLabel: string;
    auditNotePlaceholder: string;
    allowOnce: string;
    reject: string;
    mergeCardAria: string;
    mergeCardTitle: string;
    agreedDecisions: (count: number) => string;
    openQuestions: (count: number) => string;
    copyXml: string;
    xmlCopied: string;
    injectSummary: string;
    archiveOnly: string;
    auditStreamTitle: string;
    filterAll: string;
    filterTurns: string;
    filterThinking: string;
    filterSecurity: string;
    emptyAuditEvents: string;
    thinkingOwnerOnly: string;
    toolCallBadge: string;
    liveActivityBanner: (summary: string, toolCount: number) => string;
    toolBlocked: string;
    whisperPrivate: string;
    hideDetail: string;
    inspectDetail: string;
    whisperPlaceholder: string;
    sendWhisper: string;
    errRevoke: string;
    errApproval: string;
    errWhisper: string;
    errMerge: string;
    deleteRecordBtn: string;
    clearEndedBtn: (count: number) => string;
    endedBanner: string;
    endedNoTurnsDesc: string;
    errDelete: string;
  };
  guest: {
    concludedTitle: string;
    concludedByHost: (host: string, topic: string) => string;
    concludedGeneric: string;
    concludedFooter: string;
    defaultTopic: string;
    invitedBy: (host: string) => string;
    verifyInviteDesc: string;
    yourNameLabel: string;
    yourNamePlaceholder: string;
    sessionPasscode: string;
    enterPasscodePlaceholder: string;
    secretFragmentLabel: string;
    secretFragmentPlaceholder: string;
    verifyingBtn: string;
    joinBtn: string;
    errEnterName: string;
    errMissingSecret: string;
    errJoinFallback: string;
    errSendFallback: string;
    hostPrefix: string;
    turnsCount: (used: number, max: number) => string;
    briefHeader: string;
    defaultBrief: (topic: string) => string;
    starterPromptsLabel: string;
    sharedExcerptsHeader: (count: number) => string;
    hostContext: string;
    agentContext: string;
    sandboxNotice: string;
    youFallback: string;
    colleagueFallback: string;
    agentLabel: string;
    selfRemoteBadge: string;
    selfPasscodeTitle: string;
    selfPasscodeDesc: string;
    selfUnlockBtn: string;
    generatingAria: string;
    thinkingStatus: (elapsedSec: number) => string;
    executedToolsSummary: (count: number) => string;
    awaitingApprovalNotice: (host: string) => string;
    closedByHostTitle: (host: string) => string;
    closedByHostDesc: (turns: number) => string;
    quotaEndedPlaceholder: string;
    composerPlaceholder: string;
    sendBtn: string;
  };
}

const MESSAGES_ZH: UiMessages = {
  common: {
    brandSubtitle: "Chat Yourself",
    copy: "复制",
    copied: "已复制",
    all: "全部",
    clear: "清空",
    close: "关闭",
    closeSplitPreviewAria: "关闭右侧预览",
    switchLanguageAria: "切换中英文",
    switchThemeAria: "切换浅色或深色外观",
    toggleSidebarAria: "展开或收起会话侧边栏",
  },
  topbar: {
    localSandbox: "演示模式",
    localSandboxTitle: "未连接本地网关，当前展示内置示例数据",
    shareBtn: "分享给同事",
    remoteSelfBtn: "发给自己",
    activeSharesBtn: (count) => `正在分享 (${count})`,
    shareHistoryBtn: (count) => `历史记录 (${count})`,
    splitGuestPortal: "分屏看同事端",
    closeSplitPortal: "收起分屏",
    rescan: "刷新会话",
  },
  studio: {
    mintFailedFallback: "生成分享链接失败，请重试",
    pickingBanner: (count) => `请在对话中勾选要给同事看的记录（已选 ${count} 条）`,
    finishPickingBtn: "选好了，生成链接",
    cancelPickingBtn: "取消",
    remoteGuardTitle: "主控台已受本机隔离保护",
    remoteGuardDesc: "外网/穿透环境禁止直接浏览本机全部会话列表。请在下方粘贴你生成的 `/s/...` 专属链接进入会话：",
    remoteLinkPlaceholder: "粘贴完整分享链接或 /s/shr_xxx#口令…",
    remoteOpenBtn: "进入会话",
  },
  explorer: {
    ariaLabel: "本地会话列表",
    heading: "我的会话",
    filterPlaceholder: "搜索会话或项目…",
    clearSearchAria: "清空搜索",
    engineTablistAria: "按工具筛选",
    loadingAria: "正在扫描本地会话",
    emptyTitle: "没有找到匹配的会话",
    emptyDesc: "试试换个关键词，或点击右上角刷新重新扫描",
    resetFilters: "查看全部会话",
    sampleBadge: "示例",
    msgsCount: (count) => `${count} 条`,
    scanningPreparing: "正在查找本地会话…",
    scanningEngine: (engineName) => `正在读取 ${engineName}…`,
    scanProgressStats: (scanned, total, found, ms) =>
      total > 0 ? `${scanned}/${total} · 已找到 ${found} 条 · ${ms}ms` : `${ms}ms`,
    scanCompletedBadge: (ms, cached) => (cached ? `${ms}ms` : `${ms}ms`),
    loadMoreSessions: (remaining) => `显示更多（还有 ${remaining} 条）`,
  },
  transcript: {
    ariaLabel: "对话详情",
    selectPromptTitle: "从左侧选择一个会话",
    selectPromptDesc: "点击右上角「分享给同事」，即可生成临时链接让同事自己跟 AI 沟通需求。",
    turnsIndexed: (count) => `共 ${count} 条对话`,
    cherryPickSummary: (picked, total) => `已勾选 ${picked} / ${total} 条`,
    selectAll: "全选",
    includeMsgAria: (idx) => `勾选第 ${idx} 条对话`,
    roleHost: "我",
    roleAgent: "AI",
    roleSystem: "系统",
    sharedToGuest: "同事可见",
    thoughtToggle: (hasThinking, toolCount) => {
      if (hasThinking && toolCount > 0) return `已深度思考 · 调用 ${toolCount} 次工具`;
      if (hasThinking) return "已深度思考";
      return `调用 ${toolCount} 次工具`;
    },
    sensitiveStripped: "敏感信息已隐藏",
  },
  mint: {
    tabTeammate: "分享给同事",
    tabSelfRemote: "发给自己（远程操控）",
    modalTitle: "分享会话给同事",
    modalSubtitle: "生成临时网页链接，让同事直接跟你的 AI 聊需求，聊完随时关停。",
    selfModalTitle: "发给自己（远程 Web 操控 Agent）",
    selfModalSubtitle: "配合内网穿透（frp / cloudflared / Tailscale）或公网 IP，在手机或异地网页直接续聊并操控本地 Agent。",
    readyTitle: "分享链接已生成",
    readySubtitle: "复制下方链接发给同事，对方无需安装任何软件，点开网页就能聊。",
    selfReadyTitle: "远程操控链接已就绪",
    selfReadySubtitle: "将下方链接发到手机或异地浏览器，点开即可免填姓名直接操控当前 Agent，用完可随时关停。",
    selfPresetSummary: "已自动开启：保留完整对话记忆 + 本人全权限（可读写代码与执行测试命令）+ 打开即连。",
    publicUrlLabel: "分享访问地址（已自动抓取本机内网 IP，外网穿透可改填域名）",
    publicUrlPlaceholder: "如 http://192.168.1.88:4780 或 https://agent.example.com",
    publicUrlHint: "同局域网同事/手机可直接点开上方内网 IP 链接；跨网段外网访问填入你的穿透/公网域名即可，主控台自动受本机保护。",
    modeHeading: "同事打开后能看到什么？",
    pickMessagesAction: "去对话里勾选消息",
    pickedCount: (count) => `已选 ${count} 条`,
    topicLabel: "讨论主题",
    topicPlaceholder: "例如：核对退款接口边界规则",
    moreSettings: "更多设置（背景交底、权限、有效时长）",
    hideSettings: "收起更多设置",
    hostLabel: "发起人标识",
    hostPlaceholder: "选填",
    capsuleLabel: "给 AI 的背景交底（同事看不见原文，AI 会参考）",
    resetCapsule: "恢复默认摘要",
    capsulePlaceholder: "填写当前需求背景或希望 AI 帮同事解答的重点…",
    tierHeading: "操作权限",
    maxTurnsLabel: "最多聊几轮",
    ttlLabel: "有效时长(分钟)",
    passcodeLabel: "访问密码（选填，不填则点开直接进对话）",
    passcodePlaceholder: "如 8848（留空免密直连）",
    mintingBtn: "正在生成链接…",
    mintBtn: "生成分享链接",
    selfMintBtn: "生成我的远程操控链接",
    openAuditBtn: "查看实时记录",
    previewColleagueBtn: "预览同事视角",
    previewSelfBtn: "分屏预览远程端",
    errSelectSession: "请先选择一个会话",
    errTopicShort: "请填写简短的讨论主题",
    errHostRequired: "请填写你的名字",
    errPickMessage: "请先勾选至少 1 条要展示给同事的消息",
  },
  watchtower: {
    drawerTitle: "分享管理与实时记录",
    emptyTitle: "还没有正在进行的分享",
    emptyDesc: "在任意会话右上角点击「分享给同事」即可生成临时链接。",
    channelSelectLabel: "切换分享记录",
    historyCountBadge: (idx, total) => `${idx} / ${total}`,
    historyFilterAll: (count) => `全部 (${count})`,
    historyFilterActive: (count) => `进行中 (${count})`,
    historyFilterEnded: (count) => `已结束 (${count})`,
    audienceSelfBadge: "本人远程",
    audienceTeammateBadge: "同事协作",
    emptyFilteredShares: "当前筛选下暂无分享记录",
    secretLinkTitle: "同事访问链接",
    copySecretLink: "复制链接",
    linkCopied: "已复制链接",
    openAsColleague: "新窗口打开",
    hideSplit: "关闭同屏预览",
    splitPreview: "同屏看同事端",
    turnsUsed: (used, max) => `已聊 ${used}/${max} 轮`,
    closingBtn: "正在关闭…",
    killSwitchBtn: "结束分享",
    greyZoneIntercepted: "同事触发了需要你确认的操作",
    pendingBadge: "待确认",
    colleagueLabel: "同事",
    toolLabel: "请求操作",
    auditNotePlaceholder: "补充备注（选填）",
    allowOnce: "允许执行一次",
    reject: "拒绝",
    mergeCardAria: "讨论总结",
    mergeCardTitle: "讨论总结（可一键复制回主会话）",
    agreedDecisions: (count) => `已确认结论 (${count})`,
    openQuestions: (count) => `待确认问题 (${count})`,
    copyXml: "复制总结内容",
    xmlCopied: "已复制总结",
    injectSummary: "标记为已采纳",
    archiveOnly: "仅归档",
    auditStreamTitle: "实时对话与操作记录",
    filterAll: "全部",
    filterTurns: "对话",
    filterThinking: "AI 思考",
    filterSecurity: "安全拦截",
    emptyAuditEvents: "等待同事打开链接开始对话…",
    thinkingOwnerOnly: "AI 内部思考（仅你可见）",
    toolCallBadge: "实时工具调用",
    liveActivityBanner: (summary, toolCount) =>
      toolCount > 0 ? `${summary}（已调用 ${toolCount} 次工具）` : summary,
    toolBlocked: "已自动拦截敏感操作",
    whisperPrivate: "你发给 AI 的悄悄话",
    hideDetail: "收起详情",
    inspectDetail: "展开详情",
    whisperPlaceholder: "给 AI 发悄悄话交代底线（同事看不见）…",
    sendWhisper: "发送",
    errRevoke: "关闭分享失败",
    errApproval: "提交审批失败",
    errWhisper: "发送失败",
    errMerge: "归档失败",
    deleteRecordBtn: "删除此记录",
    clearEndedBtn: (count) => `清空已结束 (${count})`,
    endedBanner: "本次分享已结束，外部链接已失效",
    endedNoTurnsDesc: "期间未产生对话消息，如需清理可直接删除该记录。",
    errDelete: "删除记录失败",
  },
  guest: {
    concludedTitle: "本次分享已结束",
    concludedByHost: (host, topic) => `${host} 已结束「${topic}」的临时讨论，感谢你的参与。`,
    concludedGeneric: "发起人已关闭本次临时讨论链接。",
    concludedFooter: "现在可以安全关闭此页面",
    defaultTopic: "输入访问密码",
    invitedBy: (host) => `${host} 邀请你直接和他的 AI 助手沟通想法`,
    verifyInviteDesc: "输入访问密码即可直接开始对话，无需注册或安装软件。",
    yourNameLabel: "你的名字",
    yourNamePlaceholder: "例如：林欣（产品）",
    sessionPasscode: "访问密码",
    enterPasscodePlaceholder: "请输入访问密码",
    secretFragmentLabel: "邀请口令",
    secretFragmentPlaceholder: "请粘贴完整邀请链接",
    verifyingBtn: "正在进入对话…",
    joinBtn: "进入对话",
    errEnterName: "请先输入你的名字",
    errMissingSecret: "链接不完整，请向发起人索取完整分享链接",
    errJoinFallback: "无法进入会话，请检查链接是否有效",
    errSendFallback: "发送失败，请重试",
    hostPrefix: "来自",
    turnsCount: (used, max) => `${used}/${max} 轮`,
    briefHeader: "当前讨论背景",
    defaultBrief: (topic) => `当前正在围绕「${topic}」对齐细节，你可以直接向 AI 提问或提出修改想法。`,
    starterPromptsLabel: "你可以这样问：",
    sharedExcerptsHeader: (count) => `附带的 ${count} 条参考上下文`,
    hostContext: "发起人",
    agentContext: "AI",
    sandboxNotice: "安全提示",
    youFallback: "我",
    colleagueFallback: "同事",
    agentLabel: "AI 助手",
    selfRemoteBadge: "本人远程主控",
    selfPasscodeTitle: "验证密码进入远程 Agent 会话",
    selfPasscodeDesc: "当前链接已开启本人远程读写与命令执行权限，请输入访问密码继续。",
    selfUnlockBtn: "解锁进入会话",
    generatingAria: "AI 正在思考回复",
    thinkingStatus: (elapsedSec) =>
      elapsedSec < 4
        ? "AI 正在思考问题…"
        : `AI 正在只读分析项目上下文并整理回复… (${elapsedSec}s)`,
    executedToolsSummary: (count) => `已只读查看 ${count} 处项目上下文`,
    awaitingApprovalNotice: (host) => `该操作需要发起人（${host}）确认，请稍候…`,
    closedByHostTitle: (host) => `${host} 已结束本次分享`,
    closedByHostDesc: (turns) => `你们的 ${turns} 轮沟通要点已自动汇总给发起人，现在可以关闭页面了。`,
    quotaEndedPlaceholder: "本次分享轮数已满或已到期",
    composerPlaceholder: "输入你的想法或问题，按 Enter 发送…",
    sendBtn: "发送",
  },
};

const MESSAGES_EN: UiMessages = {
  common: {
    brandSubtitle: "Chat Yourself",
    copy: "Copy",
    copied: "Copied",
    all: "All",
    clear: "Clear",
    close: "Close",
    closeSplitPreviewAria: "Close preview",
    switchLanguageAria: "Switch language",
    switchThemeAria: "Switch light or dark appearance",
    toggleSidebarAria: "Toggle session sidebar",
  },
  topbar: {
    localSandbox: "Demo Mode",
    localSandboxTitle: "Local gateway not detected, showing built-in demo sessions",
    shareBtn: "Share with Teammate",
    remoteSelfBtn: "Remote Self",
    activeSharesBtn: (count) => `Sharing (${count})`,
    shareHistoryBtn: (count) => `History (${count})`,
    splitGuestPortal: "Split Preview",
    closeSplitPortal: "Close Split",
    rescan: "Refresh",
  },
  studio: {
    mintFailedFallback: "Failed to create share link",
    pickingBanner: (count) => `${count} message${count === 1 ? "" : "s"} selected`,
    finishPickingBtn: "Done, Create Link",
    cancelPickingBtn: "Cancel",
    remoteGuardTitle: "Owner Studio Restricted to Localhost",
    remoteGuardDesc: "Full session browsing is blocked over remote tunnels. Paste your `/s/...` session link below to enter directly:",
    remoteLinkPlaceholder: "Paste full share URL or /s/shr_xxx#secret…",
    remoteOpenBtn: "Open Session",
  },
  explorer: {
    ariaLabel: "Local Sessions",
    heading: "Sessions",
    filterPlaceholder: "Search sessions or projects…",
    clearSearchAria: "Clear search",
    engineTablistAria: "Filter by agent",
    loadingAria: "Scanning local sessions",
    emptyTitle: "No matching sessions",
    emptyDesc: "Try another keyword or click Refresh to rescan.",
    resetFilters: "Show all sessions",
    sampleBadge: "Demo",
    msgsCount: (count) => `${count} msgs`,
    scanningPreparing: "Finding local sessions…",
    scanningEngine: (engineName) => `Reading ${engineName}…`,
    scanProgressStats: (scanned, total, found, ms) =>
      total > 0 ? `${scanned}/${total} · ${found} found · ${ms}ms` : `${ms}ms`,
    scanCompletedBadge: (ms) => `${ms}ms`,
    loadMoreSessions: (remaining) => `Show more (${remaining} more)`,
  },
  transcript: {
    ariaLabel: "Conversation",
    selectPromptTitle: "Select a session on the left",
    selectPromptDesc:
      "Click 'Share with Teammate' in the top right to create a temporary link so colleagues can align with your AI directly.",
    turnsIndexed: (count) => `${count} messages`,
    cherryPickSummary: (picked, total) => `${picked} / ${total} selected`,
    selectAll: "Select All",
    includeMsgAria: (idx) => `Select message ${idx}`,
    roleHost: "Me",
    roleAgent: "AI",
    roleSystem: "System",
    sharedToGuest: "Visible to teammate",
    thoughtToggle: (hasThinking, toolCount) => {
      if (hasThinking && toolCount > 0) return `Thought process · ${toolCount} tool calls`;
      if (hasThinking) return "Thought process";
      return `${toolCount} tool call${toolCount > 1 ? "s" : ""}`;
    },
    sensitiveStripped: "Redacted",
  },
  mint: {
    tabTeammate: "For Teammate",
    tabSelfRemote: "For Myself (Remote)",
    modalTitle: "Share with Teammate",
    modalSubtitle:
      "Chat Yourself: stop playing human middleman with your AI. Create a temporary link and close it anytime.",
    selfModalTitle: "Send to Myself (Remote Agent Web UI)",
    selfModalSubtitle:
      "Pair with Cloudflare Tunnel, frp, Tailscale, or a public IP to control your local Agent from your phone or remote browser.",
    readyTitle: "Share Link Ready",
    readySubtitle: "Send this link to your teammate. Opens right in the browser with zero install.",
    selfReadyTitle: "Remote Control Link Ready",
    selfReadySubtitle:
      "Open this link on your phone or remote browser to continue driving your Agent directly. Revoke anytime.",
    selfPresetSummary:
      "Auto-configured: Full conversation history + Owner full access (read/edit/commands) + instant auto-join.",
    publicUrlLabel: "Share Address (LAN IP auto-detected; enter tunnel URL for internet access)",
    publicUrlPlaceholder: "e.g. http://192.168.1.88:4780 or https://agent.example.com",
    publicUrlHint:
      "Devices on the same Wi-Fi/LAN can open the auto-detected LAN IP directly. For external internet access, enter your tunnel/public domain.",
    modeHeading: "What can your teammate see?",
    pickMessagesAction: "Pick messages in chat",
    pickedCount: (count) => `${count} selected`,
    topicLabel: "Discussion Topic",
    topicPlaceholder: "e.g. Align on refund webhook edge cases",
    moreSettings: "More options (context brief, permissions, expiry)",
    hideSettings: "Hide options",
    hostLabel: "Host Tag",
    hostPlaceholder: "Optional",
    capsuleLabel: "Background Brief for AI (hidden from teammate)",
    resetCapsule: "Reset brief",
    capsulePlaceholder: "Key context or constraints you want AI to keep in mind…",
    tierHeading: "Permissions",
    maxTurnsLabel: "Max Turns",
    ttlLabel: "Expires (min)",
    passcodeLabel: "Access Passcode (optional — leave blank for instant entry)",
    passcodePlaceholder: "e.g. 8848 (blank = no passcode)",
    mintingBtn: "Creating link…",
    mintBtn: "Create Share Link",
    selfMintBtn: "Create My Remote Link",
    openAuditBtn: "View Live Activity",
    previewColleagueBtn: "Preview Teammate View",
    previewSelfBtn: "Split Remote Preview",
    errSelectSession: "Select a session first.",
    errTopicShort: "Please enter a short topic.",
    errHostRequired: "Please enter your name.",
    errPickMessage: "Select at least 1 message first.",
  },
  watchtower: {
    drawerTitle: "Active Shares & Live Audit",
    emptyTitle: "No active shares yet",
    emptyDesc: "Click 'Share with Teammate' on any session to create a temporary link.",
    channelSelectLabel: "Switch Share Record",
    historyCountBadge: (idx, total) => `${idx} / ${total}`,
    historyFilterAll: (count) => `All (${count})`,
    historyFilterActive: (count) => `Active (${count})`,
    historyFilterEnded: (count) => `Ended (${count})`,
    audienceSelfBadge: "Self Remote",
    audienceTeammateBadge: "Teammate",
    emptyFilteredShares: "No share records in this filter",
    secretLinkTitle: "Teammate Link",
    copySecretLink: "Copy Link",
    linkCopied: "Copied",
    openAsColleague: "Open Tab",
    hideSplit: "Close Split",
    splitPreview: "Split View",
    turnsUsed: (used, max) => `${used}/${max} turns`,
    closingBtn: "Closing…",
    killSwitchBtn: "End Share",
    greyZoneIntercepted: "Action waiting for your approval",
    pendingBadge: "Pending",
    colleagueLabel: "Teammate",
    toolLabel: "Tool",
    auditNotePlaceholder: "Optional note",
    allowOnce: "Allow Once",
    reject: "Reject",
    mergeCardAria: "Summary",
    mergeCardTitle: "Discussion Summary (Copy back to your main session)",
    agreedDecisions: (count) => `Agreed (${count})`,
    openQuestions: (count) => `Open Questions (${count})`,
    copyXml: "Copy Summary",
    xmlCopied: "Copied",
    injectSummary: "Mark Adopted",
    archiveOnly: "Archive",
    auditStreamTitle: "Live Activity",
    filterAll: "All",
    filterTurns: "Chat",
    filterThinking: "AI Thinking",
    filterSecurity: "Safety",
    emptyAuditEvents: "Waiting for your teammate to join and start chatting…",
    thinkingOwnerOnly: "AI Thinking (Owner only)",
    toolCallBadge: "Tool Call",
    liveActivityBanner: (summary, toolCount) =>
      toolCount > 0 ? `${summary} (${toolCount} tool calls)` : summary,
    toolBlocked: "Blocked unsafe action",
    whisperPrivate: "Private note to AI",
    hideDetail: "Hide detail",
    inspectDetail: "Details",
    whisperPlaceholder: "Send a private note to AI (invisible to teammate)…",
    sendWhisper: "Send",
    errRevoke: "Failed to end share",
    errApproval: "Failed to submit decision",
    errWhisper: "Failed to send note",
    errMerge: "Failed to archive",
    deleteRecordBtn: "Delete Record",
    clearEndedBtn: (count) => `Clear Ended (${count})`,
    endedBanner: "Share ended — external link is disabled",
    endedNoTurnsDesc: "No conversation messages were exchanged in this session.",
    errDelete: "Failed to delete record",
  },
  guest: {
    concludedTitle: "Session Ended",
    concludedByHost: (host, topic) => `${host} has ended the session for "${topic}". Thank you!`,
    concludedGeneric: "The host has closed this temporary session.",
    concludedFooter: "You may safely close this tab",
    defaultTopic: "Enter Access Passcode",
    invitedBy: () => "This session is protected by a passcode. Enter it below to start chatting.",
    verifyInviteDesc: "Enter the access passcode to open the conversation directly.",
    yourNameLabel: "Guest Tag",
    yourNamePlaceholder: "Optional",
    sessionPasscode: "Access Passcode",
    enterPasscodePlaceholder: "Enter passcode",
    secretFragmentLabel: "Invite Key",
    secretFragmentPlaceholder: "Paste full invite link",
    verifyingBtn: "Opening chat…",
    joinBtn: "Enter Chat",
    errEnterName: "Please enter your name.",
    errMissingSecret: "Incomplete link. Ask the host to copy the full share link.",
    errJoinFallback: "Unable to join session.",
    errSendFallback: "Failed to send message",
    hostPrefix: "Host:",
    turnsCount: (used, max) => `${used}/${max} turns`,
    briefHeader: "Context",
    defaultBrief: (topic) => `Aligning on "${topic}". Ask questions or share your thoughts directly below.`,
    starterPromptsLabel: "Try asking:",
    sharedExcerptsHeader: (count) => `${count} shared context message${count > 1 ? "s" : ""}`,
    hostContext: "Host",
    agentContext: "AI",
    sandboxNotice: "Safety Notice",
    youFallback: "Me",
    colleagueFallback: "Teammate",
    agentLabel: "AI Assistant",
    selfRemoteBadge: "Owner Remote",
    selfPasscodeTitle: "Unlock Remote Agent Session",
    selfPasscodeDesc: "Owner read/write & command access is enabled for this session. Enter your passcode to continue.",
    selfUnlockBtn: "Unlock Session",
    generatingAria: "AI is replying",
    thinkingStatus: (elapsedSec) =>
      elapsedSec < 4
        ? "AI is thinking…"
        : `AI is inspecting project context and drafting a reply… (${elapsedSec}s)`,
    executedToolsSummary: (count) => `Inspected ${count} read-only workspace item${count > 1 ? "s" : ""}`,
    awaitingApprovalNotice: (host) => `Waiting for ${host} to approve this action…`,
    closedByHostTitle: (host) => `Ended by ${host}`,
    closedByHostDesc: (turns) =>
      `Your ${turns} turn(s) have been summarized for the host. You can close this page anytime.`,
    quotaEndedPlaceholder: "Turn limit or time window reached",
    composerPlaceholder: "Message AI (Enter to send, Shift+Enter for newline)…",
    sendBtn: "Send",
  },
};

function parseLocaleToken(raw: string | null | undefined): Locale | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (lower === "zh" || lower === "cn" || lower.startsWith("zh-")) {
    return "zh-CN";
  }
  if (lower === "en" || lower.startsWith("en-")) {
    return "en";
  }
  return null;
}

export function detectInitialLocale(): Locale {
  if (typeof window === "undefined") {
    return "zh-CN";
  }
  try {
    const queryLang = parseLocaleToken(new URLSearchParams(window.location.search).get("lang"));
    if (queryLang) return queryLang;
    const storedLang = parseLocaleToken(window.localStorage.getItem(LOCALE_STORAGE_KEY));
    if (storedLang) return storedLang;
    const browserLang = parseLocaleToken(window.navigator.language);
    if (browserLang) return browserLang;
  } catch {
    // Ignore
  }
  return "zh-CN";
}

function detectInitialTheme(): ThemeMode {
  if (typeof window === "undefined") {
    return "light";
  }
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "dark" || saved === "light") {
      return saved;
    }
  } catch {
    // Ignore
  }
  // Default to clean, friendly Light mode just like chat.deepseek.com / doubao.com
  return "light";
}

export interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  theme: ThemeMode;
  toggleTheme: () => void;
  m: UiMessages;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => detectInitialLocale());
  const [theme, setThemeState] = useState<ThemeMode>(() => detectInitialTheme());

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(locale === "zh-CN" ? "en" : "zh-CN");
  }, [locale, setLocale]);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: ThemeMode = prev === "light" ? "dark" : "light";
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore
      }
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
  }, [theme]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      theme,
      toggleTheme,
      m: locale === "zh-CN" ? MESSAGES_ZH : MESSAGES_EN,
    }),
    [locale, setLocale, toggleLocale, theme, toggleTheme],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    return {
      locale: "zh-CN",
      setLocale: () => undefined,
      toggleLocale: () => undefined,
      theme: "light",
      toggleTheme: () => undefined,
      m: MESSAGES_ZH,
    };
  }
  return ctx;
}
