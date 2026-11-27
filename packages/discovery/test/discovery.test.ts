import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildSanitizedCapsule,
  createDiscoveryRegistry,
  decodeEncodedCwd,
  type DiscoveryOptions,
  redactSecrets,
  SessionDiscoveryRegistry,
} from "../src/index.js";

describe("@cyfsh/discovery — 5-Engine Isolated Native Session Discovery Suite", () => {
  let sandboxDir = "";
  let isolatedRoots: NonNullable<DiscoveryOptions["roots"]> = {};

  beforeEach(async () => {
    sandboxDir = await fsp.mkdtemp(path.join(os.tmpdir(), "cyf-discovery-test-"));
    isolatedRoots = {
      "claude-code": path.join(sandboxDir, "claude", "projects"),
      codex: path.join(sandboxDir, "codex", "sessions"),
      opencode: path.join(sandboxDir, "opencode"),
      dsh: path.join(sandboxDir, "dsh"),
      codebuddy: path.join(sandboxDir, "codebuddy", "projects"),
    };
  });

  afterEach(async () => {
    if (sandboxDir) {
      await fsp.rm(sandboxDir, { recursive: true, force: true });
    }
  });

  it("discovers Claude Code JSONL sessions, restores cwd & encoded-cwd fallback, extracts thinking/tool_use, and tolerates corrupted lines", async () => {
    const claudeRoot = isolatedRoots["claude-code"]!;
    const projDirA = path.join(claudeRoot, "-Users-alice-projects-checkout-core");
    const projDirB = path.join(claudeRoot, "-Users-bob-services-inventory");
    await fsp.mkdir(projDirA, { recursive: true });
    await fsp.mkdir(projDirB, { recursive: true });

    // Session A: explicit cwd in JSONL + summary + thinking + sensitive tool_use + tool_result + truncated trailing line
    const sessionAFile = path.join(projDirA, "claude-sess-alpha.jsonl");
    const sessionALines = [
      JSON.stringify({
        type: "summary",
        summary: "结算优惠券并发锁定边界评审",
      }),
      JSON.stringify({
        type: "user",
        uuid: "u-1",
        sessionId: "claude-sess-alpha",
        cwd: "/Users/alice/projects/my-checkout-core",
        gitBranch: "feat/coupon-lock",
        timestamp: "2026-11-24T10:00:00.000Z",
        message: {
          role: "user",
          content: "帮我检查优惠券核销时高并发重复提交的幂等校验逻辑，上线前需要和交易组对齐什么？",
        },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: "a-1",
        sessionId: "claude-sess-alpha",
        timestamp: "2026-11-24T10:02:15.000Z",
        message: {
          role: "assistant",
          model: "claude-sonnet-4-20250514",
          content: [
            {
              type: "thinking",
              thinking: "需要先读取 .env 配置确认锁超时，再检查 coupon_redemption 唯一索引。",
            },
            {
              type: "tool_use",
              id: "toolu_01",
              name: "Read",
              input: { file_path: "/Users/alice/projects/my-checkout-core/.env.production" },
            },
            {
              type: "text",
              text: "- 已核查核销状态机，需将 `LOCKED` 与 `REDEEMED` 合并为单条条件更新语句。\n- 待确认超时释放窗口设为 15 分钟是否满足大促峰值？",
            },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        uuid: "u-tool-res",
        sessionId: "claude-sess-alpha",
        timestamp: "2026-11-24T10:02:16.000Z",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_01", content: "LOCK_TTL=900" }],
        },
      }),
      '{"type":"assistant","broken_json_line_while_writing":',
    ];
    await fsp.writeFile(sessionAFile, sessionALines.join("\n"), "utf8");

    // Session B: omits cwd in JSONL -> must reverse-decode folder name `-Users-bob-services-inventory`
    const sessionBFile = path.join(projDirB, "claude-sess-beta.jsonl");
    await fsp.writeFile(
      sessionBFile,
      JSON.stringify({
        type: "user",
        uuid: "b-1",
        timestamp: "2026-11-24T09:00:00.000Z",
        message: {
          role: "user",
          content: "梳理库存预占回滚逻辑。",
        },
      }) + "\n",
      "utf8",
    );

    const registry = createDiscoveryRegistry({
      roots: isolatedRoots,
      includeSamples: false,
    });

    const list = await registry.listSessions({ engine: "claude-code" });
    expect(list).toHaveLength(2);

    const alphaDetail = await registry.getSessionDetail("claude-code:claude-sess-alpha");
    expect(alphaDetail).not.toBeNull();
    expect(alphaDetail?.title).toBe("结算优惠券并发锁定边界评审");
    expect(alphaDetail?.workspacePath).toBe("/Users/alice/projects/my-checkout-core");
    expect(alphaDetail?.workspaceName).toBe("my-checkout-core");
    expect(alphaDetail?.gitBranch).toBe("feat/coupon-lock");
    expect(alphaDetail?.model).toBe("claude-sonnet-4-20250514");
    // Pure tool_result carrier frame and broken JSON line must be excluded
    expect(alphaDetail?.messages).toHaveLength(2);
    expect(alphaDetail?.messages[1]?.thinkingSummary).toContain("coupon_redemption");
    expect(alphaDetail?.messages[1]?.toolCalls?.[0]?.name).toBe("Read");
    expect(alphaDetail?.messages[1]?.toolCalls?.[0]?.isSensitive).toBe(true);

    const betaDetail = await registry.getSessionDetail("claude-sess-beta");
    expect(betaDetail?.workspacePath).toBe("/Users/bob/services/inventory");
    expect(betaDetail?.workspaceName).toBe("inventory");

    expect(decodeEncodedCwd("C--Projects-cyf")).toBe("C:/Projects/cyf");
    expect(decodeEncodedCwd("%2FUsers%2Fdev%2Fmy-app")).toBe("/Users/dev/my-app");
  });

  it("discovers Codex CLI YYYY/MM/DD rollout JSONL sessions with session_meta, reasoning, function_call, and event_msg deduplication", async () => {
    const codexDayDir = path.join(isolatedRoots.codex!, "2026", "11", "24");
    await fsp.mkdir(codexDayDir, { recursive: true });

    const rolloutFile = path.join(codexDayDir, "rollout-2026-11-24T11-00-00-codex-99.jsonl");
    const lines = [
      JSON.stringify({
        timestamp: "2026-11-24T11:00:00.000Z",
        type: "session_meta",
        payload: {
          id: "codex-uuid-99",
          cwd: "/srv/repos/ledger-engine",
          model: "gpt-5-codex",
          git: { branch: "fix/double-entry-rounding" },
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-24T11:00:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "复式记账外币折算出现 0.01 差额时如何自动平账？" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-24T11:00:02.100Z",
        type: "event_msg",
        payload: {
          type: "user_message",
          message: "复式记账外币折算出现 0.01 差额时如何自动平账？",
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-24T11:00:05.000Z",
        type: "response_item",
        payload: {
          type: "reasoning",
          summary: [{ type: "summary_text", text: "检查汇兑损益自动调节分录科目的借贷平衡约束。" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-24T11:00:06.000Z",
        type: "response_item",
        payload: {
          type: "function_call",
          name: "shell",
          arguments: JSON.stringify({ command: ["rg", "fx_rounding", "src/"] }),
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-24T11:00:10.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: "建议将折算尾差自动计入汇兑损益过渡科目，并在日终试算平衡批处理中校验借贷总额一致。",
            },
          ],
        },
      }),
    ];
    await fsp.writeFile(rolloutFile, lines.join("\n"), "utf8");

    const registry = new SessionDiscoveryRegistry({
      roots: isolatedRoots,
      includeSamples: false,
    });
    const detail = await registry.getSessionDetail("codex-uuid-99");
    expect(detail).not.toBeNull();
    expect(detail?.engine).toBe("codex");
    expect(detail?.workspacePath).toBe("/srv/repos/ledger-engine");
    expect(detail?.gitBranch).toBe("fix/double-entry-rounding");
    expect(detail?.model).toBe("gpt-5-codex");
    // Duplicate user_message event_msg must be deduplicated
    expect(detail?.messages).toHaveLength(2);
    expect(detail?.messages[1]?.thinkingSummary).toContain("借贷平衡约束");
    expect(detail?.messages[1]?.toolCalls?.[0]).toEqual({
      name: "shell",
      summary: "rg fx_rounding src/",
    });
  });

  it("discovers OpenCode sessions from real node:sqlite opencode.db (4-table join) and legacy storage/session JSON", async () => {
    const opencodeDir = isolatedRoots.opencode!;
    await fsp.mkdir(opencodeDir, { recursive: true });
    const dbPath = path.join(opencodeDir, "opencode.db");

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE project (
        id TEXT PRIMARY KEY,
        worktree TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        data TEXT
      );
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT,
        directory TEXT,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        data TEXT
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE TABLE part (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `);

    db.prepare(
      "INSERT INTO project (id, worktree, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
    ).run(
      "proj_01",
      "/workspace/sso-gateway",
      1763980000000,
      1763980500000,
      JSON.stringify({ branch: "feat/oidc-pkce" }),
    );

    db.prepare(
      "INSERT INTO session (id, project_id, title, directory, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      "ses_sqlite_01",
      "proj_01",
      "OIDC PKCE 授权码重放拦截方案",
      "/workspace/sso-gateway",
      1763980100000,
      1763980600000,
      JSON.stringify({ gitBranch: "feat/oidc-pkce" }),
    );

    db.prepare(
      "INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)",
    ).run(
      "msg_u_01",
      "ses_sqlite_01",
      1763980100000,
      JSON.stringify({ role: "user", time: { created: 1763980100000 } }),
    );
    db.prepare(
      "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)",
    ).run(
      "prt_01",
      "msg_u_01",
      "ses_sqlite_01",
      1763980100000,
      JSON.stringify({
        type: "text",
        text: "授权码如果被截获二次提交，当前是否按 RFC 6749 吊销已签发的 Access Token？",
      }),
    );

    db.prepare(
      "INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)",
    ).run(
      "msg_a_01",
      "ses_sqlite_01",
      1763980400000,
      JSON.stringify({
        role: "assistant",
        modelID: "claude-3-7-sonnet",
        time: { created: 1763980400000 },
      }),
    );
    db.prepare(
      "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)",
    ).run(
      "prt_02",
      "msg_a_01",
      "ses_sqlite_01",
      1763980401000,
      JSON.stringify({
        type: "reasoning",
        text: "核对 oauth_code_store 一次性消费标记与关联 token_family_id 级联吊销逻辑。",
      }),
    );
    db.prepare(
      "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)",
    ).run(
      "prt_03",
      "msg_a_01",
      "ses_sqlite_01",
      1763980402000,
      JSON.stringify({
        type: "tool",
        tool: "bash",
        state: { input: { command: "pnpm test src/oidc/pkce.spec.ts" } },
      }),
    );
    db.prepare(
      "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)",
    ).run(
      "prt_04",
      "msg_a_01",
      "ses_sqlite_01",
      1763980403000,
      JSON.stringify({
        type: "text",
        text: "已引入 `token_family_id` 追踪：一旦检测到已消费 `auth_code` 被二次兑换，立即原子吊销该授权链派生的全部 Refresh Token 与 Access Token。",
      }),
    );
    db.close();

    // Also create legacy storage/session JSON alongside opencode.db
    const legacyDir = path.join(opencodeDir, "storage", "session", "proj_legacy");
    await fsp.mkdir(legacyDir, { recursive: true });
    await fsp.writeFile(
      path.join(legacyDir, "ses_legacy_02.json"),
      JSON.stringify({
        id: "ses_legacy_02",
        title: "旧版审计归档清理策略",
        directory: "/workspace/audit-archiver",
        messages: [
          {
            id: "leg-m1",
            role: "user",
            content: "冷数据归档保留 180 天还是 365 天？",
            timestamp: "2026-11-20T08:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );

    const registry = createDiscoveryRegistry({
      roots: isolatedRoots,
      includeSamples: false,
    });
    const list = await registry.listSessions({ engine: "opencode" });
    expect(list).toHaveLength(2);

    const sqliteDetail = await registry.getSessionDetail("ses_sqlite_01");
    expect(sqliteDetail).not.toBeNull();
    expect(sqliteDetail?.title).toBe("OIDC PKCE 授权码重放拦截方案");
    expect(sqliteDetail?.workspaceName).toBe("sso-gateway");
    expect(sqliteDetail?.gitBranch).toBe("feat/oidc-pkce");
    expect(sqliteDetail?.model).toBe("claude-3-7-sonnet");
    expect(sqliteDetail?.messages).toHaveLength(2);
    expect(sqliteDetail?.messages[1]?.thinkingSummary).toContain("token_family_id");
    expect(sqliteDetail?.messages[1]?.toolCalls?.[0]?.summary).toBe(
      "pnpm test src/oidc/pkce.spec.ts",
    );

    const legacyDetail = await registry.getSessionDetail("opencode:ses_legacy_02");
    expect(legacyDetail?.workspaceName).toBe("audit-archiver");
  });

  it("discovers Dsh (DeepSeek Harness) plain JSONL, Zstd-compressed .jsonl.zst (via fzstd), and Cordis data.db while skipping corrupted .zst", async () => {
    const dshRoot = isolatedRoots.dsh!;
    const dshSessionsDir = path.join(dshRoot, "sessions");
    await fsp.mkdir(dshSessionsDir, { recursive: true });

    // 1. Plain .jsonl
    await fsp.writeFile(
      path.join(dshSessionsDir, "dsh-plain-01.jsonl"),
      [
        JSON.stringify({
          type: "session_meta",
          id: "dsh-plain-01",
          cwd: "/workspace/vector-engine",
          gitBranch: "main",
          model: "deepseek-chat",
          title: "向量量化内存占用评估",
        }),
        JSON.stringify({
          type: "user",
          content: "开启 PQ8 乘积量化后内存能降多少？",
          timestamp: "2026-11-24T06:00:00.000Z",
        }),
      ].join("\n"),
      "utf8",
    );

    // 2. Zstd-compressed .jsonl.zst frame compressed via node:zlib zstdCompressSync
    const zstdJsonlPayload = [
      JSON.stringify({
        type: "session_start",
        sessionId: "dsh-zstd-02",
        workdir: "/workspace/deepseek-scheduler",
        branch: "perf/kv-cache-evict",
        model: "deepseek-reasoner",
        title: "多轮长上下文 KV Cache 分级驱逐策略",
      }),
      JSON.stringify({
        id: "dsh-z-u1",
        role: "user",
        content: "前缀共享缓存在显存水位超 85% 时如何避免误踢热点 System Prompt 块？",
        timestamp: "2026-11-24T07:10:00.000Z",
      }),
      JSON.stringify({
        id: "dsh-z-a1",
        role: "assistant",
        reasoning_content: "需要结合引用计数 ref_count > 0 锁死活跃块，并对冷叶节点执行 LFU+LRU 双队列淘汰。",
        content: "采用 RadixTree 节点分级淘汰：活跃引用计数大于 0 的前缀节点物理豁免驱逐，仅从零引用叶子块按频次加权淘汰。",
        tool_calls: [
          {
            function: {
              name: "cordis.fs.read",
              arguments: JSON.stringify({ path: "src/kv_cache/radix_evictor.rs" }),
            },
          },
        ],
        timestamp: "2026-11-24T07:12:00.000Z",
      }),
    ].join("\n");

    const compressedBytes = zstdCompressSync(Buffer.from(zstdJsonlPayload, "utf8"));
    await fsp.writeFile(
      path.join(dshSessionsDir, "dsh-zstd-02.jsonl.zst"),
      compressedBytes,
    );

    // 3. Corrupted .zst file to assert fault tolerance
    await fsp.writeFile(
      path.join(dshSessionsDir, "corrupted-frame.jsonl.zst"),
      Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0xff, 0x00, 0x12]),
    );

    // 4. Cordis SQLite data.db
    const dshDb = new DatabaseSync(path.join(dshRoot, "data.db"));
    dshDb.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        title TEXT,
        cwd TEXT,
        model TEXT,
        created_at INTEGER,
        updated_at INTEGER
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        role TEXT,
        content TEXT,
        reasoning_content TEXT,
        created_at INTEGER
      );
    `);
    dshDb
      .prepare(
        "INSERT INTO sessions (id, title, cwd, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run("dsh-db-03", "Cordis 插件沙箱权限收敛", "/workspace/cordis-host", "deepseek-reasoner", 1763970000000, 1763970600000);
    dshDb
      .prepare(
        "INSERT INTO messages (id, session_id, role, content, reasoning_content, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run("m-db-1", "dsh-db-03", "user", "评估子插件网络白名单策略。", null, 1763970100000);
    dshDb.close();

    const registry = createDiscoveryRegistry({
      roots: isolatedRoots,
      includeSamples: false,
    });
    const dshSessions = await registry.listSessions({ engine: "dsh" });
    expect(dshSessions).toHaveLength(3);

    const zstdDetail = await registry.getSessionDetail("dsh-zstd-02");
    expect(zstdDetail).not.toBeNull();
    expect(zstdDetail?.title).toBe("多轮长上下文 KV Cache 分级驱逐策略");
    expect(zstdDetail?.workspaceName).toBe("deepseek-scheduler");
    expect(zstdDetail?.gitBranch).toBe("perf/kv-cache-evict");
    expect(zstdDetail?.model).toBe("deepseek-reasoner");
    expect(zstdDetail?.messages[1]?.thinkingSummary).toContain("LFU+LRU");
    expect(zstdDetail?.messages[1]?.toolCalls?.[0]?.name).toBe("cordis.fs.read");

    const dbDetail = await registry.getSessionDetail("dsh:dsh-db-03");
    expect(dbDetail?.workspaceName).toBe("cordis-host");
  });

  it("discovers CodeBuddy Code sessions under projects/<mangled-cwd>/<session>.jsonl with both explicit cwd and mangled-cwd fallback", async () => {
    const cbProjDirA = path.join(
      isolatedRoots.codebuddy!,
      "-Users-tencent-projects-miniapp-pay",
    );
    const cbProjDirB = path.join(
      isolatedRoots.codebuddy!,
      "-Users-tencent-projects-checkout",
    );
    await fsp.mkdir(cbProjDirA, { recursive: true });
    await fsp.mkdir(cbProjDirB, { recursive: true });

    const cbFileA = path.join(cbProjDirA, "cb-sess-77.jsonl");
    await fsp.writeFile(
      cbFileA,
      [
        JSON.stringify({
          type: "user",
          sessionId: "cb-sess-77",
          cwd: "/Users/tencent/projects/miniapp-pay",
          gitBranch: "feat/wechat-pay-score",
          timestamp: "2026-11-24T12:00:00.000Z",
          message: {
            role: "user",
            content: "接入先享后付免密扣款回调时，如何处理乱序到达的完结通知？",
          },
        }),
        JSON.stringify({
          type: "assistant",
          sessionId: "cb-sess-77",
          timestamp: "2026-11-24T12:01:30.000Z",
          message: {
            role: "assistant",
            model: "hunyuan-turbos-code",
            reasoning_content: "检查服务单版本号与状态单向跃迁表。",
            content: "通过微信支付分服务单 `state_version` 做单调递增校验，低版本乱序回调直接幂等返回 200 OK 且不回退主单状态。",
            tool_calls: [
              {
                name: "read_file",
                input: { path: "src/callbacks/payscore-webhook.ts" },
              },
            ],
          },
        }),
      ].join("\n"),
      "utf8",
    );

    const cbFileB = path.join(cbProjDirB, "cb-sess-78.jsonl");
    await fsp.writeFile(
      cbFileB,
      JSON.stringify({
        role: "user",
        content: "检查结算单超时关单定时任务。",
        timestamp: "2026-11-24T11:30:00.000Z",
      }) + "\n",
      "utf8",
    );

    const registry = createDiscoveryRegistry({
      roots: isolatedRoots,
      includeSamples: false,
    });
    const cbList = await registry.listSessions({ engine: "codebuddy" });
    expect(cbList).toHaveLength(2);

    const detail = await registry.getSessionDetail("cb-sess-77");
    expect(detail).not.toBeNull();
    expect(detail?.engine).toBe("codebuddy");
    expect(detail?.workspacePath).toBe("/Users/tencent/projects/miniapp-pay");
    expect(detail?.workspaceName).toBe("miniapp-pay");
    expect(detail?.gitBranch).toBe("feat/wechat-pay-score");
    expect(detail?.model).toBe("hunyuan-turbos-code");
    expect(detail?.messages).toHaveLength(2);
    expect(detail?.messages[1]?.toolCalls?.[0]?.summary).toBe(
      "src/callbacks/payscore-webhook.ts",
    );

    const fallbackDetail = await registry.getSessionDetail("codebuddy:cb-sess-78");
    expect(fallbackDetail?.workspacePath).toBe("/Users/tencent/projects/checkout");
    expect(fallbackDetail?.workspaceName).toBe("checkout");
  });

  it("redacts sensitive credentials thoroughly and distills clean Markdown capsules without raw paths or thinking chains", () => {
    const rawSecretSample = [
      "OPENAI_KEY: sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456",
      "GitHub Token: ghp_1234567890abcdefghijklmnopqrstuvwx",
      "AWS Key: AKIAIOSFODNN7EXAMPLE",
      "Auth Header: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secretPayload",
      "DB_PASSWORD=MySuperSecretProdPass!99",
      "URI: postgres://pay_admin:UltraSecretDbPwd123@db.internal.corp:5432/payments",
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=\n-----END OPENSSH PRIVATE KEY-----",
    ].join("\n");

    const redacted = redactSecrets(rawSecretSample);
    expect(redacted).not.toContain("AbCdEfGhIjKlMnOpQrStUvWxYz123456");
    expect(redacted).not.toContain("ghp_1234567890abcdefghijklmnopqrstuvwx");
    expect(redacted).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(redacted).not.toContain("MySuperSecretProdPass!99");
    expect(redacted).not.toContain("UltraSecretDbPwd123");
    expect(redacted).not.toContain("b3BlbnNzaC1rZXktdjEAAAAABG5vbmU=");
    expect(redacted).toContain("postgres://pay_admin:[REDACTED_SECRET]@db.internal.corp:5432/payments");
    expect(redacted).toContain("[REDACTED_SECRET]");

    const capsule = buildSanitizedCapsule(
      [
        {
          id: "m1",
          role: "user",
          content:
            "请检查 /Users/zhangsan/company-secret/order-svc/src/refund.ts 里的退款逻辑，注意不要泄露 sk-live-99887766554433221100 和 ~/.ssh/id_rsa。",
          timestamp: "2026-11-24T10:00:00.000Z",
        },
        {
          id: "m2",
          role: "assistant",
          content:
            "<thinking>内部私密推理链 SECRET_THOUGHT_MARKER_DO_NOT_LEAK</thinking>\n- 退款金额上限必须小于等于实付净额。\n- 是否允许售后客服手动调整运费退还比例？",
          timestamp: "2026-11-24T10:02:00.000Z",
          thinkingSummary: "EXTERNAL_THINKING_SUMMARY_DO_NOT_LEAK_IN_CAPSULE",
          toolCalls: [
            {
              name: "Read",
              summary: "/Users/zhangsan/.env.production",
              isSensitive: true,
            },
          ],
        },
      ],
      "order-svc",
    );

    expect(capsule).toContain("# 当前需求与上下文脱敏胶囊");
    expect(capsule).toContain("`order-svc`");
    expect(capsule).toContain("## 核心议题背景");
    expect(capsule).toContain("## 近期关键结论要点");
    expect(capsule).toContain("## 待与协作者对齐事项");
    expect(capsule).toContain("是否允许售后客服手动调整运费退还比例？");

    // Must never leak raw user paths, secrets, inline <thinking>, or thinkingSummary
    expect(capsule).not.toContain("/Users/zhangsan");
    expect(capsule).not.toContain("id_rsa");
    expect(capsule).not.toContain("sk-live-99887766554433221100");
    expect(capsule).not.toContain("SECRET_THOUGHT_MARKER_DO_NOT_LEAK");
    expect(capsule).not.toContain("EXTERNAL_THINKING_SUMMARY_DO_NOT_LEAK_IN_CAPSULE");
    expect(capsule).not.toContain(".env.production");
  });

  it("reports accurate EngineHealthStatus and provides 5 built-in sample sessions when includeSamples !== false", async () => {
    // Empty isolated sandbox: no storage directories created yet
    const registryWithSamples = createDiscoveryRegistry({
      roots: isolatedRoots,
    });

    const initialHealth = await registryWithSamples.getEngineHealth();
    expect(initialHealth).toHaveLength(5);
    for (const status of initialHealth) {
      expect(status.storageDetected).toBe(false);
      expect(status.discoveredSessionCount).toBe(0);
    }

    const sampleSessions = await registryWithSamples.listSessions();
    expect(sampleSessions).toHaveLength(5);
    expect(sampleSessions.every((s) => s.isSample === true)).toBe(true);
    const enginesCovered = new Set(sampleSessions.map((s) => s.engine));
    expect(enginesCovered.size).toBe(5);

    // Query filter test
    const filtered = await registryWithSamples.listSessions({ query: "RBAC" });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.engine).toBe("opencode");

    const sampleDetail = await registryWithSamples.getSessionDetail(filtered[0]!.id);
    expect(sampleDetail).not.toBeNull();
    expect(sampleDetail?.suggestedCapsule).toContain("当前需求与上下文脱敏胶囊");

    const unknownDetail = await registryWithSamples.getSessionDetail("non-existent-session-id");
    expect(unknownDetail).toBeNull();
  });

  it("streams determinate DiscoveryScanProgress, slices multi-hundred-KB JSONL files without full reads, and hits (mtime, size) incremental cache", async () => {
    const codexDayDir = path.join(isolatedRoots.codex!, "2026", "11", "26");
    await fsp.mkdir(codexDayDir, { recursive: true });

    const largeRollout = path.join(codexDayDir, "rollout-large-perf.jsonl");
    const lines: string[] = [
      JSON.stringify({
        timestamp: "2026-11-26T08:00:00.000Z",
        type: "session_meta",
        payload: {
          id: "codex-large-perf-01",
          cwd: "/srv/repos/high-volume-repo",
          model: "gpt-5-codex",
          title: "海量会话头尾切片与增量缓存基准验证",
        },
      }),
    ];
    const padding = "x".repeat(4096);
    for (let i = 0; i < 60; i += 1) {
      lines.push(
        JSON.stringify({
          timestamp: `2026-11-26T08:01:${String(i % 60).padStart(2, "0")}.000Z`,
          type: "response_item",
          payload: {
            type: "message",
            role: i % 2 === 0 ? "user" : "assistant",
            content: [{ type: "input_text", text: `Turn ${i + 1}: ${padding}` }],
          },
        }),
      );
    }
    await fsp.writeFile(largeRollout, lines.join("\n"), "utf8");

    const cacheFile = path.join(sandboxDir, "discovery-cache.json");
    const registry = createDiscoveryRegistry({
      roots: isolatedRoots,
      includeSamples: false,
      cacheFilePath: cacheFile,
    });

    const progressEvents: number[] = [];
    const coldRes = await registry.scanOverview({
      refresh: true,
      onProgress: (p) => {
        progressEvents.push(p.percent);
      },
    });

    expect(coldRes.fromCache).toBe(false);
    expect(coldRes.sessions).toHaveLength(1);
    expect(coldRes.sessions[0]?.title).toBe("海量会话头尾切片与增量缓存基准验证");
    expect(coldRes.sessions[0]?.messageCount).toBeGreaterThanOrEqual(30);
    expect(progressEvents.length).toBeGreaterThanOrEqual(2);
    expect(progressEvents[progressEvents.length - 1]).toBe(100);

    // Second forced refresh must hit (mtime, size) file cache
    const warmRes = await registry.scanOverview({ refresh: true });
    expect(warmRes.fromCache).toBe(true);
    expect(warmRes.sessions).toHaveLength(1);

    // Targeted O(1) detail fetch
    const detail = await registry.getSessionDetail("codex-large-perf-01");
    expect(detail).not.toBeNull();
    expect(detail?.messages.length).toBe(60);
  });

  it("normalizes multi-step tool turns into Canonical Conversation Protocol blocks and strips system/subagent noise", async () => {
    // 1. Claude Code session with [CE_BTW_SIDE_QUERY], <command-name>, isSidechain, and 6 consecutive tool steps
    const claudeProj = path.join(isolatedRoots["claude-code"]!, "-Users-dev-canonical-app");
    await fsp.mkdir(claudeProj, { recursive: true });
    await fsp.writeFile(
      path.join(claudeProj, "canon-claude-01.jsonl"),
      [
        JSON.stringify({
          type: "user",
          sessionId: "canon-claude-01",
          cwd: "/Users/dev/canonical-app",
          timestamp: "2026-11-27T01:00:00.000Z",
          message: {
            role: "user",
            content: "<command-name>/clear</command-name>",
          },
        }),
        JSON.stringify({
          type: "user",
          sessionId: "canon-claude-01",
          cwd: "/Users/dev/canonical-app",
          timestamp: "2026-11-27T01:00:02.000Z",
          message: {
            role: "user",
            content: "[CE_BTW_SIDE_QUERY] 顺便问个无关问题",
          },
        }),
        JSON.stringify({
          type: "user",
          sessionId: "canon-claude-01",
          cwd: "/Users/dev/canonical-app",
          timestamp: "2026-11-27T01:00:05.000Z",
          message: {
            role: "user",
            content:
              "<system-reminder>Internal reminder</system-reminder>\n<USER_REQUEST>\n重构订单退款状态机并消除并发回调竞态\n</USER_REQUEST>",
          },
        }),
        // 4 consecutive tool-only assistant frames + tool_result user frames (must NOT create 4 '[调用工具: ...]' bubbles!)
        ...["Read", "Grep", "Bash", "Edit"].flatMap((toolName, idx) => [
          JSON.stringify({
            type: "assistant",
            sessionId: "canon-claude-01",
            timestamp: `2026-11-27T01:00:1${idx}.000Z`,
            message: {
              role: "assistant",
              content: [
                { type: "thinking", thinking: `Step ${idx + 1} analysis` },
                {
                  type: "tool_use",
                  name: toolName,
                  input: { file_path: `src/step-${idx + 1}.ts` },
                },
              ],
            },
          }),
          JSON.stringify({
            type: "user",
            sessionId: "canon-claude-01",
            timestamp: `2026-11-27T01:00:1${idx}.500Z`,
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: `tu_${idx}`,
                  content: "ok",
                },
              ],
            },
          }),
        ]),
        // Subagent sidechain frame (must be ignored)
        JSON.stringify({
          type: "assistant",
          isSidechain: true,
          sessionId: "canon-claude-01",
          timestamp: "2026-11-27T01:00:18.000Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "SIDECHAIN_NOISE_DO_NOT_EMIT" }],
          },
        }),
        // Final assistant conclusion in Markdown
        JSON.stringify({
          type: "assistant",
          sessionId: "canon-claude-01",
          timestamp: "2026-11-27T01:00:25.000Z",
          message: {
            role: "assistant",
            content: [
              {
                type: "text",
                text: "## 退款状态机收敛方案\n\n- 使用乐观锁版本号拦截乱序回调",
              },
            ],
          },
        }),
      ].join("\n"),
      "utf8",
    );

    // 2. Codex session with AGENTS.md injection, <environment_context>, <subagent_notification>, PLUS a subagent rollout file
    const codexDir = path.join(isolatedRoots.codex!, "2026", "11", "27");
    await fsp.mkdir(codexDir, { recursive: true });
    await fsp.writeFile(
      path.join(codexDir, "rollout-main.jsonl"),
      [
        JSON.stringify({
          timestamp: "2026-11-27T02:00:00.000Z",
          type: "session_meta",
          payload: { id: "codex-canon-main", cwd: "/srv/pay-core", model: "gpt-5-codex" },
        }),
        JSON.stringify({
          timestamp: "2026-11-27T02:00:01.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "# AGENTS.md instructions for /srv/pay-core\n<INSTRUCTIONS>..." }],
          },
        }),
        JSON.stringify({
          timestamp: "2026-11-27T02:00:02.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "<environment_context><cwd>/srv/pay-core</cwd></environment_context>" }],
          },
        }),
        JSON.stringify({
          timestamp: "2026-11-27T02:00:03.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "统一清结算对账批次号幂等键格式" }],
          },
        }),
        JSON.stringify({
          timestamp: "2026-11-27T02:00:04.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "<subagent_notification>{\"agent_id\":\"sub_1\",\"status\":\"completed\"}</subagent_notification>" }],
          },
        }),
        JSON.stringify({
          timestamp: "2026-11-27T02:00:08.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "建议采用 `date + merchant_id + batch_seq` 组合唯一索引。" }],
          },
        }),
      ].join("\n"),
      "utf8",
    );

    // Subagent child rollout — must be completely excluded from top-level session list
    await fsp.writeFile(
      path.join(codexDir, "rollout-subagent.jsonl"),
      [
        JSON.stringify({
          timestamp: "2026-11-27T02:00:03.500Z",
          type: "session_meta",
          payload: {
            id: "codex-subagent-child",
            cwd: "/srv/pay-core",
            source: { subagent: { thread_spawn: { parent_thread_id: "codex-canon-main" } } },
          },
        }),
        JSON.stringify({
          timestamp: "2026-11-27T02:00:03.600Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Subagent internal task" }],
          },
        }),
      ].join("\n"),
      "utf8",
    );

    const registry = createDiscoveryRegistry({
      roots: isolatedRoots,
      includeSamples: false,
    });

    const claudeDetail = await registry.getSessionDetail("canon-claude-01");
    expect(claudeDetail).not.toBeNull();
    expect(claudeDetail?.title).toBe("重构订单退款状态机并消除并发回调竞态");
    // Exactly 1 clean user message + 1 coalesced canonical assistant turn!
    expect(claudeDetail?.messages).toHaveLength(2);
    expect(claudeDetail?.messages[0]?.content).toBe("重构订单退款状态机并消除并发回调竞态");
    expect(claudeDetail?.messages[1]?.content).toContain("## 退款状态机收敛方案");
    expect(claudeDetail?.messages[1]?.content).not.toContain("[调用工具");
    expect(claudeDetail?.messages[1]?.content).not.toContain("SIDECHAIN_NOISE_DO_NOT_EMIT");
    expect(claudeDetail?.messages[1]?.toolCalls).toHaveLength(4);
    expect(claudeDetail?.messages[1]?.blocks?.some((b) => b.type === "tool_use")).toBe(true);
    expect(claudeDetail?.messages[1]?.blocks?.some((b) => b.type === "markdown")).toBe(true);

    const codexList = await registry.listSessions({ engine: "codex" });
    expect(codexList).toHaveLength(1);
    expect(codexList[0]?.rawSessionId).toBe("codex-canon-main");
    expect(codexList[0]?.title).toBe("统一清结算对账批次号幂等键格式");

    const codexDetail = await registry.getSessionDetail("codex-canon-main");
    expect(codexDetail?.messages).toHaveLength(2);
    expect(codexDetail?.messages[0]?.content).toBe("统一清结算对账批次号幂等键格式");

    // 3. CodeBuddy v2 JSONL format (`input_text` + `<system-reminder>` + `reasoning` + `output_text` + `custom-title`)
    const cbV2Dir = path.join(isolatedRoots.codebuddy!, "c-Codes-ai-pay-v2");
    await fsp.mkdir(cbV2Dir, { recursive: true });
    await fsp.writeFile(
      path.join(cbV2Dir, "cb-v2-99.jsonl"),
      [
        JSON.stringify({
          type: "custom-title",
          customTitle: "先享后付免密签约状态对账",
          sessionId: "cb-v2-99",
          cwd: "C:\\Codes\\ai\\pay-v2",
        }),
        JSON.stringify({
          type: "message",
          role: "user",
          sessionId: "cb-v2-99",
          cwd: "C:\\Codes\\ai\\pay-v2",
          timestamp: 1795760000000,
          content: [
            {
              type: "input_text",
              text: '<system-reminder data-role="memory">Internal memory</system-reminder>',
            },
            {
              type: "input_text",
              text: "请核对免密扣款失败后的阶梯重试时间间隔。",
            },
          ],
        }),
        JSON.stringify({
          type: "reasoning",
          sessionId: "cb-v2-99",
          timestamp: 1795760005000,
          providerData: { model: "hy4-flash-free" },
          rawContent: [{ type: "reasoning_text", text: "分析微信支付扣款退避窗口。" }],
        }),
        JSON.stringify({
          type: "message",
          role: "assistant",
          sessionId: "cb-v2-99",
          timestamp: 1795760010000,
          providerData: { model: "hy4-flash-free" },
          content: [
            {
              type: "output_text",
              text: "建议采用 **1m / 5m / 30m / 2h** 四级退避重试，并在第 4 次失败后转人工预警。",
            },
          ],
        }),
      ].join("\n"),
      "utf8",
    );

    const freshRegistry = createDiscoveryRegistry({
      roots: isolatedRoots,
      includeSamples: false,
    });
    const cbV2Detail = await freshRegistry.getSessionDetail("cb-v2-99");
    expect(cbV2Detail).not.toBeNull();
    expect(cbV2Detail?.title).toBe("先享后付免密签约状态对账");
    expect(cbV2Detail?.model).toBe("hy4-flash-free");
    expect(cbV2Detail?.messages).toHaveLength(2);
    expect(cbV2Detail?.messages[0]?.content).toBe("请核对免密扣款失败后的阶梯重试时间间隔。");
    expect(cbV2Detail?.messages[1]?.content).toContain("1m / 5m / 30m / 2h");
    expect(cbV2Detail?.messages[1]?.thinkingSummary).toContain("微信支付扣款退避窗口");

    // 4. Regression guard: linear-time O(N) secret redaction on pathological multi-'----' lines ending in non-word chars
    const pathologicalDashDump = `${Array.from({ length: 45 }, (_, i) => `seg${i}`).join("----")}…中文结尾`;
    const t0 = performance.now();
    const redactedDump = redactSecrets(pathologicalDashDump);
    const elapsedMs = performance.now() - t0;
    expect(redactedDump).toContain("[REDACTED_SECRET]");
    expect(elapsedMs).toBeLessThan(25);
  });
});
