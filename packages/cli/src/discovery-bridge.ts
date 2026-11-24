import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AGENT_ENGINE_CATALOG,
  type AgentEngineId,
  type DiscoveredSession,
  type DiscoveredSessionDetail,
  type EngineHealthStatus,
} from "@sideport/protocol";
import type { SessionDiscoveryPort } from "@sideport/gateway";

function findBinaryOnPath(binaryName: string): string | undefined {
  const pathEnv = process.env["PATH"] ?? "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const suffixes =
    process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = path.join(dir, `${binaryName}${suffix}`);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function defaultStorageRootForEngine(engine: AgentEngineId): string {
  const home = os.homedir();
  switch (engine) {
    case "claude-code":
      return path.join(home, ".claude", "projects");
    case "codex":
      return path.join(process.env["CODEX_HOME"] ?? path.join(home, ".codex"), "sessions");
    case "opencode":
      return process.platform === "win32"
        ? path.join(process.env["LOCALAPPDATA"] ?? path.join(home, "AppData", "Local"), "opencode")
        : path.join(home, ".local", "share", "opencode");
    case "dsh":
      return path.join(process.env["DSH_HOME"] ?? path.join(home, ".dsh"), "sessions");
    case "codebuddy":
      return path.join(
        process.env["CODEBUDDY_CONFIG_DIR"] ?? path.join(home, ".codebuddy"),
        "projects",
      );
  }
}

const BUILTIN_SAMPLE_SESSIONS: readonly DiscoveredSessionDetail[] = [
  {
    id: "sample-claude-payment-v2",
    rawSessionId: "eb81d4c2-91f0-4a33-9b18-112233445566",
    engine: "claude-code",
    title: "重构跨境订单幂等锁与超时退款契约",
    workspacePath: process.cwd(),
    workspaceName: path.basename(process.cwd()) || "sideport-workspace",
    sourcePath: "sample://claude-code/payment-v2.jsonl",
    messageCount: 3,
    createdAt: "2026-11-24T09:10:00.000Z",
    updatedAt: "2026-11-24T10:35:00.000Z",
    gitBranch: "feat/order-idempotency",
    model: "claude-sonnet-4-20250514",
    isSample: true,
    suggestedCapsule:
      "当前支付网关正在升级幂等键策略（TTL 24h），需与产品/客户端对齐重复提交返回码（HTTP 200 幂等重放 vs 409 进行中锁冲突）及退款回调超时时间（建议 10s）。",
    messages: [
      {
        id: "m-1",
        role: "user",
        content: "先帮我检查一下订单表和支付回调的幂等键设计，客户端老是重复发请求。",
        timestamp: "2026-11-24T09:10:00.000Z",
      },
      {
        id: "m-2",
        role: "assistant",
        content: "已梳理幂等状态机：建议采用 `merchant_id + idempotency_key` 唯一索引，处理中状态返回 409 `IN_FLIGHT`，已终态直接重放快照。",
        timestamp: "2026-11-24T09:15:00.000Z",
      },
      {
        id: "m-3",
        role: "user",
        content: "把对外需要产品经理确认的接口返回码规则整理出来。",
        timestamp: "2026-11-24T10:35:00.000Z",
      },
    ],
  },
  {
    id: "sample-dsh-rag-pipeline",
    rawSessionId: "dsh_77c10e9a",
    engine: "dsh",
    title: "DeepSeek Harness 多源文档检索切片延迟优化",
    workspacePath: process.cwd(),
    workspaceName: path.basename(process.cwd()) || "sideport-workspace",
    sourcePath: "sample://dsh/rag-pipeline.jsonl.zst",
    messageCount: 2,
    createdAt: "2026-11-24T08:00:00.000Z",
    updatedAt: "2026-11-24T09:50:00.000Z",
    gitBranch: "perf/zstd-chunker",
    model: "deepseek-reasoner",
    isSample: true,
    suggestedCapsule:
      "检索管线 P99 延迟目标 <= 350ms，重排 topK 默认收敛为 12，待与调用方对齐流式首包字段结构。",
    messages: [
      {
        id: "d-1",
        role: "user",
        content: "评估一下将混合检索 topK 从 30 降到 12 后的召回率与延迟收益。",
        timestamp: "2026-11-24T08:00:00.000Z",
      },
      {
        id: "d-2",
        role: "assistant",
        content: "基准测试显示 P99 从 690ms 降至 280ms，核心问题集 Recall@12 保持 97.4%。",
        timestamp: "2026-11-24T09:50:00.000Z",
      },
    ],
  },
];

export class BuiltinFallbackDiscovery implements SessionDiscoveryPort {
  async getEngineHealth(): Promise<EngineHealthStatus[]> {
    const engines = Object.keys(AGENT_ENGINE_CATALOG) as AgentEngineId[];
    return engines.map((engine) => {
      const desc = AGENT_ENGINE_CATALOG[engine];
      const binaryPath = findBinaryOnPath(desc.cliBinary);
      const storageRoot = defaultStorageRootForEngine(engine);
      const storageDetected = fs.existsSync(storageRoot);
      const sampleCount = BUILTIN_SAMPLE_SESSIONS.filter(
        (s) => s.engine === engine,
      ).length;

      return {
        engine,
        displayName: desc.displayName,
        binaryInstalled: Boolean(binaryPath),
        ...(binaryPath ? { binaryPath } : {}),
        storageDetected,
        storageRoot,
        discoveredSessionCount: sampleCount,
      };
    });
  }

  async listSessions(filter?: {
    engine?: AgentEngineId;
    query?: string;
  }): Promise<DiscoveredSession[]> {
    const q = filter?.query?.toLowerCase().trim();
    return BUILTIN_SAMPLE_SESSIONS.filter((s) => {
      if (filter?.engine && s.engine !== filter.engine) {
        return false;
      }
      if (
        q &&
        !s.title.toLowerCase().includes(q) &&
        !s.workspaceName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    }).map(({ messages: _messages, suggestedCapsule: _capsule, ...summary }) => summary);
  }

  async getSessionDetail(
    sessionId: string,
  ): Promise<DiscoveredSessionDetail | null> {
    return BUILTIN_SAMPLE_SESSIONS.find((s) => s.id === sessionId) ?? null;
  }
}

function isSessionDiscoveryPort(candidate: unknown): candidate is SessionDiscoveryPort {
  if (typeof candidate !== "object" || candidate === null) {
    return false;
  }
  const obj = candidate as Record<string, unknown>;
  return (
    typeof obj["getEngineHealth"] === "function" &&
    typeof obj["listSessions"] === "function" &&
    typeof obj["getSessionDetail"] === "function"
  );
}

/**
 * Dynamically binds `@sideport/discovery` when implemented, or gracefully
 * falls back to `BuiltinFallbackDiscovery` when running standalone.
 */
export async function resolveDiscoveryService(): Promise<SessionDiscoveryPort> {
  try {
    const discoveryModuleId = "@sideport/" + "discovery";
    const mod = (await import(discoveryModuleId)) as Record<string, unknown>;

    const isolatedDemo = process.env["SIDEPORT_ISOLATED_DEMO"] === "1";
    const emptyRoot = path.join(os.tmpdir(), "sideport-empty-demo-roots");
    const demoOptions = isolatedDemo
      ? {
          roots: {
            "claude-code": path.join(emptyRoot, "claude"),
            codex: path.join(emptyRoot, "codex"),
            opencode: path.join(emptyRoot, "opencode"),
            dsh: path.join(emptyRoot, "dsh"),
            codebuddy: path.join(emptyRoot, "codebuddy"),
          },
          includeSamples: true,
        }
      : { includeSamples: true };

    for (const factoryName of [
      "createDiscoveryRegistry",
      "createSessionDiscovery",
      "createDiscoveryService",
      "createLocalSessionDiscovery",
    ]) {
      const factory = mod[factoryName];
      if (typeof factory === "function") {
        const instance: unknown = (
          factory as (opts?: unknown) => unknown
        )(demoOptions);
        if (isSessionDiscoveryPort(instance)) {
          return instance;
        }
      }
    }

    for (const className of [
      "SessionDiscoveryRegistry",
      "LocalSessionDiscovery",
      "SessionDiscoveryService",
      "SideportDiscovery",
    ]) {
      const Ctor = mod[className];
      if (typeof Ctor === "function") {
        const instance: unknown = new (
          Ctor as new (opts?: unknown) => unknown
        )(demoOptions);
        if (isSessionDiscoveryPort(instance)) {
          return instance;
        }
      }
    }

    if (isSessionDiscoveryPort(mod)) {
      return mod;
    }
  } catch {
    // Fall back to built-in discovery bridge
  }

  return new BuiltinFallbackDiscovery();
}
