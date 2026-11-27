import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Locale } from "./format";

export type { Locale };

const LOCALE_STORAGE_KEY = "cyf:locale";

export interface UiMessages {
  common: {
    brandSubtitle: string;
    copy: string;
    copied: string;
    all: string;
    clear: string;
    closeSplitPreviewAria: string;
    switchLanguageAria: string;
  };
  topbar: {
    engineHealthAria: string;
    localSandbox: string;
    localSandboxTitle: string;
    activeLinks: string;
    splitGuestPortal: string;
    closeSplitPortal: string;
    guestTab: string;
    rescan: string;
  };
  studio: {
    mobileSessions: string;
    mobileTranscript: string;
    mobileWatchtower: string;
    mobileMint: string;
    drawerAria: string;
    tablistAria: string;
    mintTab: string;
    watchtowerTab: string;
    mintFailedFallback: string;
  };
  explorer: {
    ariaLabel: string;
    heading: string;
    filterLabel: string;
    filterPlaceholder: string;
    clearSearchAria: string;
    engineTablistAria: string;
    loadingAria: string;
    emptyTitle: string;
    emptyDesc: string;
    resetFilters: string;
    sampleBadge: string;
    localDiskBadge: string;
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
    cherryPickActive: string;
    cherryPickSummary: (picked: number, total: number) => string;
    selectAll: string;
    includeMsgAria: (idx: number) => string;
    roleHost: string;
    roleAgent: string;
    roleSystem: string;
    sharedToGuest: string;
    internalTrace: string;
    reasoningSummary: string;
    toolCallsCount: (count: number) => string;
    hostOnly: string;
    thinkingSummaryHeader: string;
    toolInvocationsHeader: string;
    sensitiveStripped: string;
  };
  mint: {
    topicLabel: string;
    topicPlaceholder: string;
    hostLabel: string;
    hostPlaceholder: string;
    slicingHeading: string;
    pickedCount: (count: number) => string;
    trustedPeerTitle: string;
    trustedPeerPrefix: string;
    trustedPeerMid: string;
    trustedPeerSuffix: string;
    capsuleLabel: string;
    resetCapsule: string;
    capsuleDesc: string;
    capsulePlaceholder: string;
    immunityActive: string;
    charsCount: (count: number) => string;
    tierHeading: string;
    guardrailsHeading: string;
    greyZoneTitle: string;
    greyZoneDesc: string;
    redactTitle: string;
    redactDesc: string;
    maxTurnsLabel: string;
    ttlLabel: string;
    passcodeLabel: string;
    passcodePlaceholder: string;
    mintingBtn: string;
    mintBtn: string;
    errSelectSession: string;
    errTopicShort: string;
    errHostRequired: string;
    errPickMessage: string;
  };
  watchtower: {
    emptyTitle: string;
    emptyDesc: string;
    channelSelectLabel: string;
    secretLinkTitle: string;
    secretCachedNote: string;
    copySecretLink: string;
    linkCopied: string;
    openAsColleague: string;
    hideSplit: string;
    splitPreview: string;
    turnsUsed: (used: number, max: number) => string;
    chainVerified: string;
    chainAlert: string;
    closingBtn: string;
    killSwitchBtn: string;
    greyZoneIntercepted: string;
    pendingBadge: string;
    colleagueLabel: string;
    toolLabel: string;
    auditNoteLabel: string;
    auditNotePlaceholder: string;
    allowOnce: string;
    reject: string;
    mergeCardAria: string;
    mergeCardTitle: string;
    resolvedPrefix: string;
    agreedDecisions: (count: number) => string;
    openQuestions: (count: number) => string;
    draftDiffHeader: string;
    xmlPayloadHeader: string;
    copyXml: string;
    xmlCopied: string;
    injectSummary: string;
    applyPatchAndSummary: string;
    archiveOnly: string;
    auditStreamTitle: string;
    filterAll: string;
    filterTurns: string;
    filterThinking: string;
    filterSecurity: string;
    emptyAuditEvents: string;
    thinkingOwnerOnly: string;
    toolBlocked: string;
    whisperPrivate: string;
    hideDetail: string;
    inspectDetail: string;
    whisperLabel: string;
    whisperPlaceholder: string;
    sendWhisper: string;
    errRevoke: string;
    errApproval: string;
    errWhisper: string;
    errMerge: string;
  };
  guest: {
    concludedTitle: string;
    concludedByHost: (host: string, topic: string) => string;
    concludedGeneric: string;
    concludedFooter: string;
    portalBadge: string;
    isolatedShadowBadge: string;
    defaultTopic: string;
    invitedByPrefix: string;
    invitedBySuffix: string;
    verifyInviteDesc: string;
    yourNameLabel: string;
    yourNamePlaceholder: string;
    sessionPasscode: string;
    optionalPasscode: string;
    enterPasscodePlaceholder: string;
    optionalPasscodePlaceholder: string;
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
    scopedBriefSuffix: string;
    defaultBrief: (topic: string) => string;
    starterPromptsLabel: string;
    sharedExcerptsHeader: (count: number) => string;
    readOnlySeed: string;
    hostContext: string;
    agentContext: string;
    sandboxNotice: string;
    youFallback: string;
    colleagueFallback: string;
    agentLabel: string;
    generatingAria: string;
    awaitingApprovalNotice: (host: string) => string;
    closedByHostTitle: (host: string) => string;
    closedByHostDesc: (turns: number) => string;
    composerLabel: string;
    quotaEndedPlaceholder: string;
    composerPlaceholder: string;
    sendBtn: string;
  };
}

const MESSAGES_ZH: UiMessages = {
  common: {
    brandSubtitle: "CHAT YOURSELF",
    copy: "复制",
    copied: "已复制",
    all: "全部",
    clear: "清空",
    closeSplitPreviewAria: "关闭分屏访客预览",
    switchLanguageAria: "切换界面语言 (中文 / English)",
  },
  topbar: {
    engineHealthAria: "本地 Coding Agent 引擎状态",
    localSandbox: "本地浏览器沙箱",
    localSandboxTitle: "未检测到 127.0.0.1:4780 网关进程，当前运行在浏览器内置演示沙箱",
    activeLinks: "活跃分享通道",
    splitGuestPortal: "分屏同事视角",
    closeSplitPortal: "关闭分屏预览",
    guestTab: "新标签打开同事端",
    rescan: "重新扫描",
  },
  studio: {
    mobileSessions: "本地会话",
    mobileTranscript: "对话记录",
    mobileWatchtower: "实时审计",
    mobileMint: "创建分享",
    drawerAria: "创建 CYF 临时分享与实时审计台",
    tablistAria: "切换分享创建器或实时审计台",
    mintTab: "创建 CYF 分享",
    watchtowerTab: "实时审计台",
    mintFailedFallback: "创建 CYF 分享通道失败",
  },
  explorer: {
    ariaLabel: "本地原生会话浏览器",
    heading: "本地原生会话",
    filterLabel: "按标题、工作区目录或分支筛选",
    filterPlaceholder: "例如 billing-core、退款、feat/...",
    clearSearchAria: "清空搜索关键词",
    engineTablistAria: "按智能体引擎筛选",
    loadingAria: "正在扫描本地会话",
    emptyTitle: "未找到匹配的本地会话",
    emptyDesc: "请清空当前筛选条件，或点击右上角“重新扫描”索引本机各引擎会话存储目录。",
    resetFilters: "重置筛选条件",
    sampleBadge: "内置演示",
    localDiskBadge: "本地原生",
    msgsCount: (count) => `${count} 条消息`,
    scanningPreparing: "正在索引本地会话目录…",
    scanningEngine: (engineName) => `正在扫描 ${engineName}…`,
    scanProgressStats: (scanned, total, found, ms) =>
      total > 0
        ? `${scanned} / ${total} 项 · 已发现 ${found} 条 · ${ms}ms`
        : `正在统计本地存储项 · ${ms}ms`,
    scanCompletedBadge: (ms, cached) => `${cached ? "增量缓存" : "扫描"} ${ms}ms`,
    loadMoreSessions: (remaining) => `加载更多本地会话（剩余 ${remaining} 条）`,
  },
  transcript: {
    ariaLabel: "会话对话详情与按条勾选时间线",
    selectPromptTitle: "请选择左侧任意本地原生会话",
    selectPromptDesc:
      "在左侧列表点击任一会话，即可查看完整对话轨迹、审阅脱敏需求规格胶囊，或按条勾选要给同事查看的历史片段。",
    turnsIndexed: (count) => `已索引 ${count} 条记录`,
    cherryPickActive: "按条勾选已开启:",
    cherryPickSummary: (picked, total) => `已选 ${picked} / ${total} 条消息对同事可见`,
    selectAll: "全选",
    includeMsgAria: (idx) => `将第 ${idx} 条消息纳入同事可见上下文`,
    roleHost: "主人提问",
    roleAgent: "智能体",
    roleSystem: "系统",
    sharedToGuest: "对同事可见",
    internalTrace: "内部执行轨迹",
    reasoningSummary: " · 推理摘要",
    toolCallsCount: (count) => ` · ${count} 次工具调用`,
    hostOnly: "仅主人可见",
    thinkingSummaryHeader: "思考推理摘要 (THINKING SUMMARY)",
    toolInvocationsHeader: "工具调用记录 (TOOL INVOCATIONS)",
    sensitiveStripped: "敏感参数已自动剥离",
  },
  mint: {
    topicLabel: "协作对齐议题",
    topicPlaceholder: "例如：确认年付订阅降级退款的阶梯折扣重算边界",
    hostLabel: "发起人署名（展示给同事）",
    hostPlaceholder: "您的姓名或花名",
    slicingHeading: "双层上下文裁剪模式",
    pickedCount: (count) => `已选 ${count} 条`,
    trustedPeerTitle: "可信同伴提示：",
    trustedPeerPrefix: "Mode C 将调用底层原生",
    trustedPeerMid: "或",
    trustedPeerSuffix:
      "继承完整会话记忆，历史上下文对智能体依然可达。跨职能与产品/设计对接建议使用 Mode A 或 Mode B。",
    capsuleLabel: "脱敏需求规格胶囊（后台注入影子会话）",
    resetCapsule: "重置胶囊",
    capsuleDesc:
      "仅作为背景约束注入全新隔离的影子会话，让智能体充分掌握上下文而不暴露您的原始聊天记录。",
    capsulePlaceholder: "填写已确认的业务规则、技术边界与待同事拍板的问题...",
    immunityActive: "物理级防提示词套话保护已生效",
    charsCount: (count) => `${count} / 12000 字符`,
    tierHeading: "沙箱隔离与权限档位",
    guardrailsHeading: "运行时安全围栏与短效配额",
    greyZoneTitle: "灰区操作触发主人实时审批",
    greyZoneDesc: "同事请求执行测试套件等灰区命令时挂起等待，由您在审计台选择仅允许本次或拒绝",
    redactTitle: "脱敏原始工具载荷并剥离私人 MCP 凭证",
    redactDesc: "强制启用 --strict-mcp-config 与 Fail-Closed PreToolUse / Cordis 安全拦截钩子",
    maxTurnsLabel: "最大对话轮数",
    ttlLabel: "有效期 (分钟)",
    passcodeLabel: "访问口令",
    passcodePlaceholder: "选填",
    mintingBtn: "正在生成加密通道...",
    mintBtn: "生成 CYF 临时分享链接",
    errSelectSession: "请先在左侧列表选择一个本地会话。",
    errTopicShort: "协作议题至少需要 2 个字符。",
    errHostRequired: "请填写发起人署名。",
    errPickMessage: "Mode B 需在中间时间线至少勾选 1 条消息，或切换为 Mode A。",
  },
  watchtower: {
    emptyTitle: "暂无活跃的 CYF 分享通道",
    emptyDesc:
      "请先切换到“创建 CYF 分享”生成临时协作链接，随后可在此实时审计每一轮对话、内部思考链与工具拦截记录。",
    channelSelectLabel: "当前监控的分享通道",
    secretLinkTitle: "同事免装临时协作链接（含 #secret 端到端锚点密钥）",
    secretCachedNote: "密钥已缓存在本地",
    copySecretLink: "复制加密链接",
    linkCopied: "链接已复制",
    openAsColleague: "以同事视角打开",
    hideSplit: "收起分屏",
    splitPreview: "同屏预览同事端",
    turnsUsed: (used, max) => `${used} / ${max} 轮`,
    chainVerified: "SHA-256 哈希链已校验",
    chainAlert: "哈希链完整性异常",
    closingBtn: "正在关闭...",
    killSwitchBtn: "立即关闭分享 (Kill Switch)",
    greyZoneIntercepted: "拦截到灰区执行请求 · 等待主人实时裁决",
    pendingBadge: "待审批",
    colleagueLabel: "协作同事:",
    toolLabel: "请求工具:",
    auditNoteLabel: "审计备注（选填）",
    auditNotePlaceholder: "备注将一并写入 SHA-256 防篡改审计账本",
    allowOnce: "仅允许本次",
    reject: "拒绝执行",
    mergeCardAria: "结单审阅与主会话回流卡片",
    mergeCardTitle: "结单审阅与主会话回流包",
    resolvedPrefix: "已处理:",
    agreedDecisions: (count) => `已达成共识 (${count})`,
    openQuestions: (count) => `待决问题 (${count})`,
    draftDiffHeader: "沙箱草稿差异预览 (DRAFT DIFF)",
    xmlPayloadHeader: "主会话回填载荷 (<cyf-handoff> XML)",
    copyXml: "复制回流 XML",
    xmlCopied: "XML 已复制",
    injectSummary: "注入共识摘要",
    applyPatchAndSummary: "合并补丁与摘要",
    archiveOnly: "仅归档留存",
    auditStreamTitle: "双视角防篡改实时审计流",
    filterAll: "全部",
    filterTurns: "对话",
    filterThinking: "思考链",
    filterSecurity: "安全守卫",
    emptyAuditEvents: "当前筛选条件下暂无审计事件。同事发起对话后将通过 SSE 实时推送至此。",
    thinkingOwnerOnly: "AGENT_THINKING · 仅主人可见",
    toolBlocked: "TOOL_INTERCEPTED · 已阻断",
    whisperPrivate: "OWNER_WHISPER · 主人暗语",
    hideDetail: "收起账本详情",
    inspectDetail: "查看账本原始载荷",
    whisperLabel: "场外暗语 (Owner Whisper) · 向智能体发送私密指示（对同事不可见）",
    whisperPlaceholder: "例如：注意年付折扣底线不能低于 85 折，先收集对方的具体诉求...",
    sendWhisper: "发送暗语",
    errRevoke: "关闭分享通道失败",
    errApproval: "提交审批结果失败",
    errWhisper: "发送场外暗语失败",
    errMerge: "执行回流归档失败",
  },
  guest: {
    concludedTitle: "本次临时协作会话已结束",
    concludedByHost: (host, topic) => `${host} 已关闭议题“${topic}”的临时协作通道并归档共识摘要。`,
    concludedGeneric: "会话发起人已关闭该临时协作通道并归档讨论结论。",
    concludedFooter: "感谢参与协作 · 全程免安装任何客户端",
    portalBadge: "免安装临时协作舱",
    isolatedShadowBadge: "受限隔离影子会话",
    defaultTopic: "加入受控智能体需求对齐",
    invitedByPrefix: "由",
    invitedBySuffix: "邀请您直接与其本地 Coding Agent 对齐需求细节（运行于权限受控的安全沙箱中）。",
    verifyInviteDesc: "验证临时邀请票据后，即可直接与发起人的 Coding Agent 展开对话。",
    yourNameLabel: "您的姓名与角色",
    yourNamePlaceholder: "例如：林欣（产品经理）",
    sessionPasscode: "访问口令",
    optionalPasscode: "访问口令（若发起人已设置）",
    enterPasscodePlaceholder: "请输入发起人提供的口令",
    optionalPasscodePlaceholder: "未设置可留空",
    secretFragmentLabel: "临时密钥片段 (#secret)",
    secretFragmentPlaceholder: "粘贴完整邀请链接 # 后方的密钥",
    verifyingBtn: "正在校验票据...",
    joinBtn: "进入协作会话",
    errEnterName: "请填写您的姓名或角色，便于发起人在回流摘要中标识您的意见。",
    errMissingSecret: "缺少 #secret 临时密钥片段，请打开由发起人复制的完整链接。",
    errJoinFallback: "无法加入该 CYF 协作会话。",
    errSendFallback: "消息发送失败",
    hostPrefix: "发起人:",
    turnsCount: (used, max) => `${used} / ${max} 轮`,
    scopedBriefSuffix: "需求对齐背景摘要",
    defaultBrief: (topic) =>
      `您正在隔离影子会话中围绕“${topic}”展开协作。欢迎直接提问、核对边界场景或提出修改建议。`,
    starterPromptsLabel: "快捷开场提问",
    sharedExcerptsHeader: (count) => `发起人勾选的历史上下文片段 (${count})`,
    readOnlySeed: "只读背景",
    hostContext: "发起人提问",
    agentContext: "智能体回复",
    sandboxNotice: "安全沙箱边界提示",
    youFallback: "我",
    colleagueFallback: "协作同事",
    agentLabel: "智能体 (Agent)",
    generatingAria: "智能体正在生成回复",
    awaitingApprovalNotice: (host) =>
      `正在等待发起人 ${host} 在实时审计台中审阅并批准该沙箱操作请求...`,
    closedByHostTitle: (host) => `${host} 已关闭本次分享 · 感谢协作`,
    closedByHostDesc: (turns) =>
      `您参与的 ${turns} 轮对齐讨论已整理为防篡改结构化摘要并回流至发起人主会话，现在可以安全关闭此页面。`,
    composerLabel: "直接向智能体提问或补充修改意见（Enter 发送，Shift+Enter 换行）",
    quotaEndedPlaceholder: "当前会话轮次配额已用尽或有效期已结束。",
    composerPlaceholder: "输入您的想法、边界疑问或方案调整建议...",
    sendBtn: "发送",
  },
};

const MESSAGES_EN: UiMessages = {
  common: {
    brandSubtitle: "CHAT YOURSELF",
    copy: "Copy",
    copied: "Copied",
    all: "All",
    clear: "Clear",
    closeSplitPreviewAria: "Close split guest preview",
    switchLanguageAria: "Switch interface language (Chinese / English)",
  },
  topbar: {
    engineHealthAria: "Coding Agent engine health",
    localSandbox: "LOCAL SANDBOX",
    localSandboxTitle: "Gateway 127.0.0.1:4780 not detected; running local browser sandbox",
    activeLinks: "Active CYF Links",
    splitGuestPortal: "Split Guest Portal",
    closeSplitPortal: "Close Split Portal",
    guestTab: "Guest Tab",
    rescan: "Rescan",
  },
  studio: {
    mobileSessions: "Sessions",
    mobileTranscript: "Transcript",
    mobileWatchtower: "Watchtower",
    mobileMint: "Mint Share",
    drawerAria: "Mint CYF Link and Live Watchtower",
    tablistAria: "Share composer or live watchtower",
    mintTab: "Mint CYF Link",
    watchtowerTab: "Live Watchtower",
    mintFailedFallback: "Failed to mint CYF share",
  },
  explorer: {
    ariaLabel: "Local Native Session Explorer",
    heading: "Local Native Sessions",
    filterLabel: "Filter by title, workspace, or branch",
    filterPlaceholder: "e.g. billing-core, webhook, feat/...",
    clearSearchAria: "Clear search query",
    engineTablistAria: "Filter by agent engine",
    loadingAria: "Loading sessions",
    emptyTitle: "No matching sessions discovered",
    emptyDesc: "Clear the active filter or click Rescan to index local agent storage roots.",
    resetFilters: "Reset Filters",
    sampleBadge: "SAMPLE",
    localDiskBadge: "LOCAL DISK",
    msgsCount: (count) => `${count} msgs`,
    scanningPreparing: "Indexing local session directories…",
    scanningEngine: (engineName) => `Scanning ${engineName}…`,
    scanProgressStats: (scanned, total, found, ms) =>
      total > 0
        ? `${scanned} / ${total} items · ${found} found · ${ms}ms`
        : `Discovering storage roots · ${ms}ms`,
    scanCompletedBadge: (ms, cached) => `${cached ? "Cached" : "Scanned"} ${ms}ms`,
    loadMoreSessions: (remaining) => `Load more sessions (${remaining} remaining)`,
  },
  transcript: {
    ariaLabel: "Session Transcript and Cherry-Pick Timeline",
    selectPromptTitle: "Select a local native session",
    selectPromptDesc:
      "Choose a discovered session on the left to inspect its transcript, review sanitized capsules, or cherry-pick specific turns for a colleague.",
    turnsIndexed: (count) => `${count} turns indexed`,
    cherryPickActive: "Cherry-Pick Active:",
    cherryPickSummary: (picked, total) =>
      `${picked} of ${total} messages selected for colleague view`,
    selectAll: "Select All",
    includeMsgAria: (idx) => `Include message ${idx} in colleague share`,
    roleHost: "HOST PROMPT",
    roleAgent: "AGENT",
    roleSystem: "SYSTEM",
    sharedToGuest: "SHARED TO GUEST",
    internalTrace: "Internal Trace",
    reasoningSummary: " · Reasoning Summary",
    toolCallsCount: (count) => ` · ${count} Tool Call${count > 1 ? "s" : ""}`,
    hostOnly: "HOST ONLY",
    thinkingSummaryHeader: "THINKING SUMMARY",
    toolInvocationsHeader: "TOOL INVOCATIONS",
    sensitiveStripped: "SENSITIVE STRIPPED",
  },
  mint: {
    topicLabel: "Alignment Topic",
    topicPlaceholder: "e.g. Confirm Stripe webhook proration edge cases",
    hostLabel: "Host Attribution Name",
    hostPlaceholder: "Your name shown to colleague",
    slicingHeading: "Dual-Layer Context Slicing Mode",
    pickedCount: (count) => `${count} Picked`,
    trustedPeerTitle: "Trusted Peer Notice:",
    trustedPeerPrefix: "Mode C invokes native",
    trustedPeerMid: "or",
    trustedPeerSuffix:
      ". Earlier host context remains reachable inside agent memory. Use Mode A or Mode B when sharing across roles.",
    capsuleLabel: "Sanitized Requirement Spec Capsule",
    resetCapsule: "Reset Capsule",
    capsuleDesc:
      "Injected into a clean shadow session so the agent understands project constraints without exposing raw host chat history.",
    capsulePlaceholder:
      "Describe approved architecture facts, constraints, and questions for your colleague...",
    immunityActive: "Physical Prompt-Extraction Immunity Active",
    charsCount: (count) => `${count} / 12000 chars`,
    tierHeading: "Sandbox & Permission Tier",
    guardrailsHeading: "Runtime Guardrails & Ephemeral Quota",
    greyZoneTitle: "Owner Live Approval on Grey-Zone Commands",
    greyZoneDesc: "Holds commands like test suites in Watchtower for explicit Allow Once or Reject",
    redactTitle: "Redact Raw Tool Payloads & Strip Private MCP",
    redactDesc: "Enforces --strict-mcp-config and Fail-Closed PreToolUse / Cordis guard hooks",
    maxTurnsLabel: "Max Turns",
    ttlLabel: "TTL (Min)",
    passcodeLabel: "Passcode",
    passcodePlaceholder: "Optional",
    mintingBtn: "Minting CYF...",
    mintBtn: "Mint CYF Link",
    errSelectSession: "Select a discovered session from the left explorer first.",
    errTopicShort: "Topic must be at least 2 characters.",
    errHostRequired: "Host display name is required.",
    errPickMessage:
      "Select at least one message in the center transcript timeline for Mode B, or switch to Mode A.",
  },
  watchtower: {
    emptyTitle: "No active CYF channels yet",
    emptyDesc:
      "Switch to the Mint CYF Link tab to open a zero-trust collaboration link, then monitor every prompt, internal thought, and tool guard event here in real time.",
    channelSelectLabel: "Monitored CYF Channel",
    secretLinkTitle: "Ephemeral Colleague Link (#secret fragment)",
    secretCachedNote: "Secret cached at mint",
    copySecretLink: "Copy Secret Link",
    linkCopied: "Link Copied",
    openAsColleague: "Open as Colleague",
    hideSplit: "Hide Split",
    splitPreview: "Split Preview",
    turnsUsed: (used, max) => `${used} / ${max} turns`,
    chainVerified: "SHA-256 CHAIN VERIFIED",
    chainAlert: "CHAIN INTEGRITY ALERT",
    closingBtn: "Closing...",
    killSwitchBtn: "Kill Switch · Close Share",
    greyZoneIntercepted: "Grey-Zone Execution Intercepted · Live Approval Required",
    pendingBadge: "PENDING",
    colleagueLabel: "Colleague:",
    toolLabel: "Tool:",
    auditNoteLabel: "Optional audit note",
    auditNotePlaceholder: "Scoped note recorded in SHA-256 audit ledger",
    allowOnce: "Allow Once",
    reject: "Reject",
    mergeCardAria: "Merge-Back Review Card",
    mergeCardTitle: "Merge-Back Review & Host Handoff Bundle",
    resolvedPrefix: "RESOLVED:",
    agreedDecisions: (count) => `AGREED DECISIONS (${count})`,
    openQuestions: (count) => `OPEN QUESTIONS (${count})`,
    draftDiffHeader: "SANDBOX DRAFT DIFF PREVIEW",
    xmlPayloadHeader: "HOST SESSION XML PAYLOAD (<cyf-handoff>)",
    copyXml: "Copy Handoff XML",
    xmlCopied: "XML Copied",
    injectSummary: "Inject Summary",
    applyPatchAndSummary: "Apply Patch & Summary",
    archiveOnly: "Archive Only",
    auditStreamTitle: "Dual-View Tamper-Evident Audit Stream",
    filterAll: "All",
    filterTurns: "Turns",
    filterThinking: "Thinking",
    filterSecurity: "Guard",
    emptyAuditEvents:
      "No audit events in this filter yet. Events stream live via SSE as your colleague interacts.",
    thinkingOwnerOnly: "AGENT_THINKING · OWNER ONLY",
    toolBlocked: "TOOL_INTERCEPTED · BLOCKED",
    whisperPrivate: "OWNER_WHISPER · PRIVATE",
    hideDetail: "Hide ledger detail",
    inspectDetail: "Inspect ledger detail",
    whisperLabel: "Owner Whisper · Private Agent Guidance (invisible to colleague)",
    whisperPlaceholder: "e.g. Do not concede enterprise SLA discount below 250 seats...",
    sendWhisper: "Send Whisper",
    errRevoke: "Failed to revoke share",
    errApproval: "Failed to submit approval decision",
    errWhisper: "Failed to send owner whisper",
    errMerge: "Failed to finalize handoff merge",
  },
  guest: {
    concludedTitle: "Collaboration Session Concluded",
    concludedByHost: (host, topic) =>
      `${host} has closed this ephemeral CYF for "${topic}".`,
    concludedGeneric:
      "The session host has closed this ephemeral CYF and archived the alignment summary.",
    concludedFooter: "Thank you for collaborating · Zero local install required",
    portalBadge: "ZERO-INSTALL EPHEMERAL PORTAL",
    isolatedShadowBadge: "ISOLATED SHADOW SESSION",
    defaultTopic: "Join Scoped Agent Alignment",
    invitedByPrefix: "Invited by",
    invitedBySuffix:
      "to align directly with their Coding Agent inside a permission-guarded sandbox.",
    verifyInviteDesc:
      "Verify your ephemeral invite ticket to collaborate with the host's Coding Agent.",
    yourNameLabel: "Your Name or Role",
    yourNamePlaceholder: "e.g. Maya Lin (Product)",
    sessionPasscode: "Session Passcode",
    optionalPasscode: "Passcode (if set by host)",
    enterPasscodePlaceholder: "Enter passcode from host",
    optionalPasscodePlaceholder: "Leave blank if none",
    secretFragmentLabel: "Ephemeral Secret Fragment (#secret)",
    secretFragmentPlaceholder: "Paste secret after # from invite URL",
    verifyingBtn: "Verifying Ticket...",
    joinBtn: "Join Session",
    errEnterName: "Enter your name or handle so the host can attribute your alignment notes.",
    errMissingSecret:
      "Missing ephemeral secret (#secret). Open the complete link shared by the session host.",
    errJoinFallback: "Unable to join CYF session.",
    errSendFallback: "Failed to send message",
    hostPrefix: "Host:",
    turnsCount: (used, max) => `${used} / ${max} turns`,
    scopedBriefSuffix: "Scoped Alignment Brief",
    defaultBrief: (topic) =>
      `You are collaborating on "${topic}" inside an isolated shadow session. Ask questions, validate edge cases, or draft specifications below.`,
    starterPromptsLabel: "Suggested starter prompts",
    sharedExcerptsHeader: (count) => `Host Selected Context Excerpts (${count})`,
    readOnlySeed: "READ-ONLY SEED",
    hostContext: "HOST CONTEXT",
    agentContext: "AGENT CONTEXT",
    sandboxNotice: "Sandbox Scope Notice",
    youFallback: "You",
    colleagueFallback: "Colleague",
    agentLabel: "Agent",
    generatingAria: "Agent generating response",
    awaitingApprovalNotice: (host) =>
      `Waiting for ${host} to review and approve the requested sandbox command in Live Watchtower...`,
    closedByHostTitle: (host) => `Session Closed by ${host} · Thank You`,
    closedByHostDesc: (turns) =>
      `Your ${turns} collaboration turn(s) have been packaged into a tamper-evident handoff summary for the host session. You may safely close this tab.`,
    composerLabel:
      "Ask the Agent or propose specification refinements (Enter to send, Shift+Enter for new line)",
    quotaEndedPlaceholder: "Session turn quota or time window has ended.",
    composerPlaceholder: "Type your question or alignment feedback...",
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
    if (queryLang) {
      return queryLang;
    }
    const storedLang = parseLocaleToken(window.localStorage.getItem(LOCALE_STORAGE_KEY));
    if (storedLang) {
      return storedLang;
    }
    const browserLang = parseLocaleToken(window.navigator.language);
    if (browserLang) {
      return browserLang;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return "zh-CN";
}

export interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  m: UiMessages;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => detectInitialLocale());

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(locale === "zh-CN" ? "en" : "zh-CN");
  }, [locale, setLocale]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      m: locale === "zh-CN" ? MESSAGES_ZH : MESSAGES_EN,
    }),
    [locale, setLocale, toggleLocale],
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
      m: MESSAGES_ZH,
    };
  }
  return ctx;
}
