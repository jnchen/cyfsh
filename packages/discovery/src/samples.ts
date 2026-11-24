import type {
  AgentEngineId,
  DiscoveredMessage,
  DiscoveredSessionDetail,
} from "@sideport/protocol";
import { buildSanitizedCapsule } from "./sanitizer.js";

interface RawSampleSeed {
  rawSessionId: string;
  engine: AgentEngineId;
  title: string;
  workspacePath: string;
  workspaceName: string;
  sourcePath: string;
  createdAt: string;
  updatedAt: string;
  gitBranch: string;
  model: string;
  messages: DiscoveredMessage[];
}

const RAW_SAMPLE_SEEDS: readonly RawSampleSeed[] = [
  {
    rawSessionId: "sample-claude-order-refund-proration",
    engine: "claude-code",
    title: "订单部分退款与跨店满减优惠券分摊规则对齐",
    workspacePath: "/workspace/commerce-order-center",
    workspaceName: "commerce-order-center",
    sourcePath: "builtin://samples/claude-code/sample-claude-order-refund-proration.jsonl",
    createdAt: "2026-11-24T09:15:00.000Z",
    updatedAt: "2026-11-24T09:42:18.000Z",
    gitBranch: "feat/partial-refund-proration",
    model: "claude-sonnet-4-20250514",
    messages: [
      {
        id: "claude-sample-msg-1",
        role: "user",
        content:
          "我们需要支持主订单下的子商品部分退款。当前跨店满 300 减 50 平台券按商品实付占比分摊到分（向下取整，尾差记在最后一件商品），帮我梳理退最后一件商品与先退最后一件商品时的分摊回收边界。",
        timestamp: "2026-11-24T09:15:00.000Z",
      },
      {
        id: "claude-sample-msg-2",
        role: "assistant",
        content:
          "已检视当前清分与退款计价模块，核心规则建议如下：\n1. 下单锁定快照：在订单支付成功时固化每个子单的 `allocatedCouponCents` 与 `payableCents`，退款阶段不再动态重算未退商品分摊额。\n2. 累计可退上限不变量：任意时刻累计已退实付金额不得超过主单总实付金额，最后一件可退子单直接采用剩余可退净额兜底，彻底消除 1 分钱尾差穿底。\n3. 优惠券回退策略：部分退款默认不退还跨店满减券，仅当整单全部子商品均在发货前全额退完时才触发退券。需要与产品确认售后破损部分退是否沿用该规则？",
        timestamp: "2026-11-24T09:18:24.000Z",
        thinkingSummary:
          "分析订单清分表 order_line_allocation 的尾差归属逻辑，验证先退尾差行再退普通行时累计退款额是否等于实付总额。",
        toolCalls: [
          {
            name: "Read",
            summary: "src/domain/refund/proration-calculator.ts",
          },
          {
            name: "Grep",
            summary: "allocatedCouponCents in src/domain/",
          },
        ],
      },
      {
        id: "claude-sample-msg-3",
        role: "user",
        content:
          "运费险和商家独立立减券叠加时，优先级顺序怎么排？另外售后仅退款和退货退款在凑单门槛失效后的扣回逻辑是否一致？待拉产品同学一起对齐。",
        timestamp: "2026-11-24T09:42:18.000Z",
      },
    ],
  },
  {
    rawSessionId: "sample-codex-payment-idempotency-outbox",
    engine: "codex",
    title: "支付网关高并发扣款幂等键与状态机重构",
    workspacePath: "/workspace/payment-gateway-core",
    workspaceName: "payment-gateway-core",
    sourcePath: "builtin://samples/codex/sample-codex-payment-idempotency-outbox.jsonl",
    createdAt: "2026-11-24T08:10:00.000Z",
    updatedAt: "2026-11-24T08:51:10.000Z",
    gitBranch: "refactor/idempotency-outbox",
    model: "gpt-5-codex",
    messages: [
      {
        id: "codex-sample-msg-1",
        role: "user",
        content:
          "弱网重试场景下，客户端偶发在 Redis 分布式锁过期瞬间发起二次扣款请求，我们需要把扣款幂等从纯缓存锁升级为数据库唯一约束加事务发件箱（Transactional Outbox）。",
        timestamp: "2026-11-24T08:10:00.000Z",
      },
      {
        id: "codex-sample-msg-2",
        role: "assistant",
        content:
          "已完成扣款编排器改造草案：\n1. 引入复合幂等唯一索引 `(merchant_id, idempotency_key)`，首跳先在同一本地事务内落库 `INITIATED` 支付单与 Outbox 事件。\n2. 相同幂等键若参数指纹 `payload_sha256` 一致则原样返回已有支付单状态；若参数篡改则直接返回 `409 IDEMPOTENCY_KEY_CONFLICT`。\n3. 上游渠道超时统一进入 `UNKNOWN_POLLING` 态，由异步对账 Worker 驱动终态流转，严禁同步接口盲目二次调起渠道扣款。是否需要同步向商户侧开放未知态主动查询Webhook？",
        timestamp: "2026-11-24T08:36:45.000Z",
        thinkingSummary:
          "对比 Redis SETNX 锁续期失败窗口与 PostgreSQL INSERT ON CONFLICT DO NOTHING 状态机推进的原子性保障。",
        toolCalls: [
          {
            name: "shell",
            summary: "rg -n idempotency_key services/charge/",
          },
          {
            name: "read_file",
            summary: "services/charge/state-machine.ts",
          },
        ],
      },
    ],
  },
  {
    rawSessionId: "sample-opencode-tenant-rbac-masking",
    engine: "opencode",
    title: "多租户企业空间 RBAC 与字段级数据脱敏模型评审",
    workspacePath: "/workspace/tenant-iam-service",
    workspaceName: "tenant-iam-service",
    sourcePath: "builtin://samples/opencode/sample-opencode-tenant-rbac-masking.db",
    createdAt: "2026-11-23T16:20:00.000Z",
    updatedAt: "2026-11-23T17:05:32.000Z",
    gitBranch: "feat/rbac-field-masking",
    model: "claude-3-7-sonnet",
    messages: [
      {
        id: "opencode-sample-msg-1",
        role: "user",
        content:
          "企业客户要求客服外包角色可以查看工单详情与物流轨迹，但手机号、身份证号和收货详细门牌必须服务端脱敏返回，同时审计日志要记录每一次申请临时明文查看的审批单号。",
        timestamp: "2026-11-23T16:20:00.000Z",
      },
      {
        id: "opencode-sample-msg-2",
        role: "assistant",
        content:
          "建议在网关响应序列化层与领域仓储层之间增加声明式字段策略引擎：\n1. 角色策略绑定 `field_policy`（`ALLOW_PLAIN` / `MASK_PARTIAL` / `STRIP_FIELD`），缺省按最小权限执行 `STRIP_FIELD`。\n2. 临时明文解锁必须携带短期签名的 `break_glass_ticket`，每次解密自动写入不可变审计流水。\n3. 列表导出 CSV/Excel 接口强制继承同一套字段掩码规则，防止通过批量导出绕过详情页脱敏。待确认外包主管审批单的最大有效时长设为 15 分钟还是 30 分钟？",
        timestamp: "2026-11-23T17:05:32.000Z",
        thinkingSummary:
          "评估在 GraphQL/REST 出口层统一挂载 PolicyMaskSerializer 的性能开销，并检查批量导出异步任务是否复用同一上下文。",
        toolCalls: [
          {
            name: "read",
            summary: "src/policy/field-mask-evaluator.ts",
          },
        ],
      },
    ],
  },
  {
    rawSessionId: "sample-dsh-rag-hybrid-rerank-latency",
    engine: "dsh",
    title: "检索增强知识库增量索引分片与重排延迟优化",
    workspacePath: "/workspace/rag-index-pipeline",
    workspaceName: "rag-index-pipeline",
    sourcePath: "builtin://samples/dsh/sample-dsh-rag-hybrid-rerank-latency.jsonl.zst",
    createdAt: "2026-11-23T11:00:00.000Z",
    updatedAt: "2026-11-23T11:48:09.000Z",
    gitBranch: "perf/hybrid-rerank-latency",
    model: "deepseek-reasoner",
    messages: [
      {
        id: "dsh-sample-msg-1",
        role: "user",
        content:
          "单租户文档切片突破 200 万条后，BM25 与稠密向量双路召回加 Cross-Encoder 重排的 P99 延迟飙升到 1.8 秒，目标是压回 450ms 以内且召回率下降不超过 1%。",
        timestamp: "2026-11-23T11:00:00.000Z",
      },
      {
        id: "dsh-sample-msg-2",
        role: "assistant",
        content:
          "定位到耗时瓶颈集中在候选集过宽（Top-150 全量送入重排）与租户冷分片页缺失：\n1. 引入 RRF（倒数秩融合）预筛，将进入 Cross-Encoder 的候选集从 150 精简至 36，并按 12 条一批做微批并发推理。\n2. 索引存储按 `tenant_id` 哈希路由与热文档时间窗分层，增量更新采用 Zstd 压缩 WAL 段异步合并。\n3. 对高置信度精确匹配（Top-1 与 Top-2 分差大于阈值）启用重排短路机制。需要与算法侧确认线上黄金评测集的回归基线阈值？",
        timestamp: "2026-11-23T11:48:09.000Z",
        thinkingSummary:
          "拆解 1800ms 端到端链路火焰图：HNSW 检索 210ms、BM25 倒排 140ms、Cross-Encoder 串行推理 1390ms，重排候选裁剪收益最大。",
        toolCalls: [
          {
            name: "cordis.fs.read",
            summary: "crates/retriever/src/hybrid_fusion.rs",
          },
          {
            name: "cordis.shell.exec",
            summary: "cargo bench --bench rerank_pipeline -- --nocapture",
          },
        ],
      },
    ],
  },
  {
    rawSessionId: "sample-codebuddy-checkout-miniapp-prefetch",
    engine: "codebuddy",
    title: "小程序结算页冷启动首屏耗时与预拉取容灾改造",
    workspacePath: "/workspace/checkout-miniapp-bff",
    workspaceName: "checkout-miniapp-bff",
    sourcePath: "builtin://samples/codebuddy/sample-codebuddy-checkout-miniapp-prefetch.jsonl",
    createdAt: "2026-11-22T14:30:00.000Z",
    updatedAt: "2026-11-22T15:12:40.000Z",
    gitBranch: "perf/checkout-prefetch",
    model: "hunyuan-turbos-code",
    messages: [
      {
        id: "codebuddy-sample-msg-1",
        role: "user",
        content:
          "购物车点击去结算进入小程序确认订单页时，由于串行请求地址簿、可用优惠券推荐、运费试算和积分抵扣，大促高峰期首屏可交互时间经常超过 2.4 秒，需要做 BFF 流式分块与非核心域降级。",
        timestamp: "2026-11-22T14:30:00.000Z",
      },
      {
        id: "codebuddy-sample-msg-2",
        role: "assistant",
        content:
          "梳理出两阶段首屏提速与容灾降级方案：\n1. 在购物车勾选态变更空闲期触发轻量级结算预热票据（缓存默认收货地址与商品基础重量快照 30 秒）。\n2. BFF 结算编排拆分为核心强依赖（商品库存价格、收货地址、基础运费）与弱依赖（积分余额、绑卡立减营销文案），弱依赖统一设置 220ms 硬超时降级，超时不阻塞提交订单按钮激活。\n3. 若优惠券推荐服务降级，前端需展示手动选择优惠券入口并提示稍后刷新。待与客户端及测试团队对齐弱依赖降级时的埋点告警口径？",
        timestamp: "2026-11-22T15:12:40.000Z",
        thinkingSummary:
          "检查结算 BFF 聚合层 Promise.all 阻塞点，区分影响实付金额准确性的强依赖服务与纯展示营销域服务。",
        toolCalls: [
          {
            name: "read_file",
            summary: "src/aggregators/checkout-bootstrap.service.ts",
          },
        ],
      },
    ],
  },
];

/**
 * Returns the 5 built-in realistic sample sessions covering all 5 engines.
 */
export function getSampleSessionDetails(): DiscoveredSessionDetail[] {
  return RAW_SAMPLE_SEEDS.map((seed) => {
    const messages = seed.messages.map((msg) => ({
      ...msg,
      ...(msg.toolCalls ? { toolCalls: msg.toolCalls.map((tc) => ({ ...tc })) } : {}),
    }));
    return {
      id: `${seed.engine}:${seed.rawSessionId}`,
      rawSessionId: seed.rawSessionId,
      engine: seed.engine,
      title: seed.title,
      workspacePath: seed.workspacePath,
      workspaceName: seed.workspaceName,
      sourcePath: seed.sourcePath,
      messageCount: messages.length,
      createdAt: seed.createdAt,
      updatedAt: seed.updatedAt,
      gitBranch: seed.gitBranch,
      model: seed.model,
      isSample: true,
      messages,
      suggestedCapsule: buildSanitizedCapsule(messages, seed.workspaceName),
    };
  });
}
