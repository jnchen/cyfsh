import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildPosixCandidateBinDirsForHome,
  buildSanitizedCapsule,
  createDiscoveryRegistry,
  decodeEncodedCwd,
  detectWslCliBinary,
  type DiscoveryOptions,
  normalizeSessionWorkspacePath,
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
      await fsp.rm(sandboxDir, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 50,
      });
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

  it("discovers real DeepSeek Harness v4 multi-frame .jsonl.zstd sessions, deduplicates generations, filters subagents & synthetic injections, and reads event-sourced SQLite", async () => {
    const dshRoot = isolatedRoots.dsh!;
    // Non-session Cordis profile files inside ~/.dsh/profiles/web must never be misparsed as sessions
    const webProfileDir = path.join(dshRoot, "profiles", "web");
    await fsp.mkdir(webProfileDir, { recursive: true });
    await fsp.writeFile(
      path.join(webProfileDir, "package.json"),
      JSON.stringify({ name: "dsh-profile-web", private: true }),
      "utf8",
    );

    // 1. Canonical per-session directory with BOTH legacy v1 and migrated v4 concatenated Zstd frames + torn tail
    const projSlug = "--Users-dev-repos-dsh-gateway--";
    const encodedSid = "session~003Aalpha-v4"; // `session:alpha-v4` escaped via encodeSegment
    const sessionDir = path.join(dshRoot, "sessions", projSlug, encodedSid);
    await fsp.mkdir(sessionDir, { recursive: true });

    // Stale v1 generation in the same directory (must be superseded by v4)
    const staleV1Frame = zstdCompressSync(
      Buffer.from(
        [
          JSON.stringify({
            type: "session",
            version: 1,
            id: "session:alpha-v4",
            createdAt: 1764000000000,
            cwd: "/Users/dev/repos/dsh-gateway",
            delegationDepth: 0,
          }),
          JSON.stringify({
            type: "user/message",
            seq: 0,
            time: 1764000001000,
            surfaceOp: "append",
            data: {
              id: "u-stale",
              role: "user",
              source: { kind: "user" },
              content: [{ type: "text", text: "STALE_V1_SHOULD_NOT_BE_PICKED" }],
            },
          }),
        ].join("\n") + "\n",
        "utf8",
      ),
    );
    await fsp.writeFile(path.join(sessionDir, "session.v1.jsonl.zstd"), staleV1Frame);

    // Authoritative v4 log written as 4 concatenated Zstandard frames + incomplete torn trailing frame
    const frame0Header = zstdCompressSync(
      Buffer.from(
        JSON.stringify({
          type: "session",
          version: 4,
          id: "session:alpha-v4",
          createdAt: 1764000000000,
          cwd: "/Users/dev/repos/dsh-gateway",
          isSeeded: false,
          delegationDepth: 0,
          agentPreset: "standard",
        }) + "\n",
        "utf8",
      ),
    );
    const frame1UserAndInjected = zstdCompressSync(
      Buffer.from(
        [
          JSON.stringify({ type: "turn/start", seq: 0, time: 1764000001000, data: { turn: 1 } }),
          // Synthetic AGENTS.md runtime injection (`source.kind: "agent-instructions"`) MUST be excluded
          JSON.stringify({
            type: "user/message",
            seq: 1,
            time: 1764000001100,
            surfaceOp: "append",
            data: {
              id: "u-synth-agents",
              role: "user",
              source: { kind: "agent-instructions", form: "instructions" },
              content: [{ type: "text", text: "INTERNAL_AGENTS_MD_DUMP_DO_NOT_SHOW" }],
            },
          }),
          // Real human prompt (`source.kind: "user"`)
          JSON.stringify({
            type: "user/message",
            seq: 2,
            time: 1764000002000,
            surfaceOp: "append",
            data: {
              id: "u-human-1",
              role: "user",
              source: { kind: "user" },
              content: [{ type: "text", text: "排查 Typert WebSocket 断线重连后订阅丢失的原因" }],
            },
          }),
        ].join("\n") + "\n",
        "utf8",
      ),
    );
    const frame2AssistantAndTools = zstdCompressSync(
      Buffer.from(
        [
          JSON.stringify({
            type: "assistant/message",
            seq: 3,
            time: 1764000005000,
            surfaceOp: "append",
            data: {
              turn: 1,
              step: 1,
              message: {
                id: "a-msg-1",
                role: "assistant",
                source: { kind: "model", provider: "deepseek-official", model: "deepseek-v4-pro" },
                content: [
                  {
                    type: "reasoning",
                    text: "先检查 remote.mux 关闭时 v2 peer cookie 是否被一并吊销。",
                  },
                  {
                    type: "tool-call",
                    id: "call_mux_01",
                    name: "read_file",
                    arguments: JSON.stringify({ path: "packages/api/gateway/src/mux.ts" }),
                  },
                  {
                    type: "text",
                    text: "定位到根因：`/api/remote.mux` 断开时会同步吊销 Peer Cookie，重连前需用 `launch_token` 重新握手 `/connect`。",
                  },
                ],
              },
              stream: [],
            },
          }),
          // Companion `tool/call` log event with same `callId` — must be deduplicated!
          JSON.stringify({
            type: "tool/call",
            seq: 4,
            time: 1764000005100,
            data: {
              turn: 1,
              step: 1,
              callId: "call_mux_01",
              name: "read_file",
              arguments: JSON.stringify({ path: "packages/api/gateway/src/mux.ts" }),
            },
          }),
          JSON.stringify({
            type: "tool/result",
            seq: 5,
            time: 1764000005500,
            surfaceOp: "append",
            data: {
              turn: 1,
              step: 1,
              message: {
                id: "tr-1",
                role: "tool",
                toolCallId: "call_mux_01",
                source: { kind: "tool", callId: "call_mux_01" },
                content: [{ type: "text", text: "revokePeerCookie();" }],
              },
            },
          }),
        ].join("\n") + "\n",
        "utf8",
      ),
    );
    const frame3Title = zstdCompressSync(
      Buffer.from(
        JSON.stringify({
          type: "session/title",
          seq: 6,
          time: 1764000008000,
          data: {
            title: "修复 Typert Mux 重连鉴权与订阅恢复",
            messageSeqs: [2],
            source: { kind: "provider", provider: "first-prompt-llm" },
          },
        }) + "\n",
        "utf8",
      ),
    );
    // Append a 5-byte truncated Zstd frame header at EOF to simulate an interrupted live flush
    const tornTrailingBytes = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x20]);
    await fsp.writeFile(
      path.join(sessionDir, "session.v4.jsonl.zstd"),
      Buffer.concat([
        frame0Header,
        frame1UserAndInjected,
        frame2AssistantAndTools,
        frame3Title,
        tornTrailingBytes,
      ]),
    );

    // 2. Subagent child session (`origin: "subagent"`, `delegationDepth: 1`) MUST be hidden from listSessions
    const subagentDir = path.join(dshRoot, "sessions", projSlug, "session-subagent-child-01");
    await fsp.mkdir(subagentDir, { recursive: true });
    await fsp.writeFile(
      path.join(subagentDir, "session.v4.jsonl"),
      [
        JSON.stringify({
          type: "session",
          version: 4,
          id: "session-subagent-child-01",
          createdAt: 1764000003000,
          cwd: "/Users/dev/repos/dsh-gateway",
          parentSession: "session:alpha-v4",
          isSeeded: false,
          origin: "subagent",
          delegationDepth: 1,
        }),
        JSON.stringify({
          type: "user/message",
          seq: 0,
          time: 1764000003100,
          surfaceOp: "append",
          data: {
            id: "sub-u1",
            role: "user",
            source: { kind: "user" },
            content: [{ type: "text", text: "Subagent internal task" }],
          },
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    // 3. User-forked top-level session (`isSeeded: true`, `parentSession` set, `delegationDepth: 0`) + projcache title
    const forkedDir = path.join(dshRoot, "sessions", projSlug, "session-user-fork-02");
    await fsp.mkdir(forkedDir, { recursive: true });
    await fsp.writeFile(
      path.join(forkedDir, "session.v4.jsonl"),
      [
        JSON.stringify({
          type: "session",
          version: 4,
          id: "session-user-fork-02",
          createdAt: 1764000010000,
          cwd: "/Users/dev/repos/dsh-gateway",
          parentSession: "session:alpha-v4",
          isSeeded: true,
          delegationDepth: 0,
        }),
        JSON.stringify({
          type: "user/message",
          seq: 0,
          time: 1764000011000,
          surfaceOp: "append",
          data: {
            id: "fk-u1",
            role: "user",
            source: { kind: "user" },
            content: [{ type: "text", text: "验证压测下重连风暴的指数退避参数" }],
          },
        }),
      ].join("\n") + "\n",
      "utf8",
    );
    const projCacheSessionsDir = path.join(
      dshRoot,
      "storages",
      "session_projcache",
      "sessions",
    );
    await fsp.mkdir(projCacheSessionsDir, { recursive: true });
    await fsp.writeFile(
      path.join(projCacheSessionsDir, "session-user-fork-02.json"),
      JSON.stringify({
        record: {
          identity: { cwd: "/Users/dev/repos/dsh-gateway", createdAt: 1764000010000 },
          rows: {
            title: { val: "重连风暴指数退避分支验证" },
            timeContext: { val: { lastMessageTime: 1764000015000 } },
          },
        },
      }),
      "utf8",
    );

    // 4. Event-sourced SQLite (`sessions` + `events` with `type`, `seq`, `time`, `data`)
    const sqliteSessionsDb = new DatabaseSync(path.join(dshRoot, "sessions.db"));
    sqliteSessionsDb.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        createdAt INTEGER NOT NULL,
        cwd TEXT,
        delegationDepth INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE events (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        time INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (session_id, seq)
      );
    `);
    sqliteSessionsDb
      .prepare("INSERT INTO sessions (id, version, createdAt, cwd, delegationDepth) VALUES (?, ?, ?, ?, ?)")
      .run("session-sqlite-v4", 4, 1764000020000, "/Users/dev/repos/dsh-sqlite-app", 0);
    sqliteSessionsDb
      .prepare("INSERT INTO events (session_id, seq, type, time, data) VALUES (?, ?, ?, ?, ?)")
      .run(
        "session-sqlite-v4",
        0,
        "user/message",
        1764000021000,
        JSON.stringify({
          id: "sq-u1",
          role: "user",
          source: { kind: "user" },
          content: [{ type: "text", text: "检查 SQLite WAL 检查点策略" }],
        }),
      );
    sqliteSessionsDb
      .prepare("INSERT INTO events (session_id, seq, type, time, data) VALUES (?, ?, ?, ?, ?)")
      .run(
        "session-sqlite-v4",
        1,
        "session/title",
        1764000022000,
        JSON.stringify({
          title: "SQLite WAL 检查点调优",
          messageSeqs: [0],
          source: { kind: "fallback" },
        }),
      );
    sqliteSessionsDb.close();

    const registry = createDiscoveryRegistry({
      roots: isolatedRoots,
      includeSamples: false,
    });
    const list = await registry.listSessions({ engine: "dsh" });
    expect(list.map((s) => s.rawSessionId)).toEqual([
      "session-sqlite-v4",
      "session-user-fork-02",
      "session:alpha-v4",
    ]);

    const alphaDetail = await registry.getSessionDetail("dsh:session:alpha-v4");
    expect(alphaDetail).not.toBeNull();
    expect(alphaDetail?.title).toBe("修复 Typert Mux 重连鉴权与订阅恢复");
    expect(alphaDetail?.workspacePath).toBe("/Users/dev/repos/dsh-gateway");
    expect(alphaDetail?.workspaceName).toBe("dsh-gateway");
    expect(alphaDetail?.model).toBe("deepseek-v4-pro");
    expect(alphaDetail?.messages).toHaveLength(2);
    expect(JSON.stringify(alphaDetail?.messages)).not.toContain("INTERNAL_AGENTS_MD_DUMP_DO_NOT_SHOW");
    expect(JSON.stringify(alphaDetail?.messages)).not.toContain("STALE_V1_SHOULD_NOT_BE_PICKED");
    expect(alphaDetail?.messages[1]?.thinkingSummary).toContain("remote.mux");
    expect(alphaDetail?.messages[1]?.toolCalls).toHaveLength(1);
    expect(alphaDetail?.messages[1]?.toolCalls?.[0]?.name).toBe("read_file");
    expect(alphaDetail?.messages[1]?.toolCalls?.[0]?.summary).toContain("mux.ts");

    const forkSummary = list.find((s) => s.rawSessionId === "session-user-fork-02");
    expect(forkSummary?.title).toBe("重连风暴指数退避分支验证");

    const sqlDetail = await registry.getSessionDetail("session-sqlite-v4");
    expect(sqlDetail?.title).toBe("SQLite WAL 检查点调优");
    expect(sqlDetail?.workspaceName).toBe("dsh-sqlite-app");
    expect(sqlDetail?.messages).toHaveLength(1);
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

  it("discovers sessions & CLI binaries across WSL distributions, Linux XDG, macOS Application Support, and nvm/fnm/pnpm/Homebrew", async () => {
    const fakeHostHome = path.join(sandboxDir, "host-home");
    const fakeWslRoot = path.join(sandboxDir, "wsl-ubuntu");
    const fakeWslUserHome = path.join(fakeWslRoot, "home", "alice");

    // 1. Create a hyphenated Linux repo inside WSL so `decodeEncodedCwd` can verify disk-aware resolution
    const wslLinuxRepo = path.join(fakeWslUserHome, "work", "do-yourself");
    await fsp.mkdir(wslLinuxRepo, { recursive: true });

    // 2. Host XDG Claude (`~/.config/claude/projects`) + macOS OpenCode (`~/Library/Application Support/opencode/opencode.db`)
    const hostXdgClaudeDir = path.join(
      fakeHostHome,
      ".config",
      "claude",
      "projects",
      "-Users-mac-checkout",
    );
    await fsp.mkdir(hostXdgClaudeDir, { recursive: true });
    await fsp.writeFile(
      path.join(hostXdgClaudeDir, "xdg-claude-01.jsonl"),
      JSON.stringify({
        type: "user",
        sessionId: "xdg-claude-01",
        cwd: "/Users/mac/checkout",
        timestamp: "2026-12-01T10:00:00.000Z",
        message: { role: "user", content: "验证 macOS/Linux XDG Claude 会话发现" },
      }) + "\n",
      "utf8",
    );

    const macAppSupportOpenCode = path.join(
      fakeHostHome,
      "Library",
      "Application Support",
      "opencode",
    );
    await fsp.mkdir(macAppSupportOpenCode, { recursive: true });
    const macOcDbPath = path.join(macAppSupportOpenCode, "opencode.db");
    const macDb = new DatabaseSync(macOcDbPath);
    macDb.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, time_created INTEGER);
    `);
    macDb
      .prepare("INSERT INTO session VALUES (?, ?, ?, ?, ?)")
      .run("ses_macos_app_support", "macOS Application Support OpenCode 会话", "/Users/mac/api", 1764580000000, 1764580100000);
    macDb
      .prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)")
      .run("m_mac_1", "ses_macos_app_support", "user", "检查 macOS Library/Application Support 存储扫描", 1764580000000);
    macDb.close();

    // 3. WSL sessions across DSH (.jsonl.zstd), Claude (-home-alice-work-do-yourself), Codex (/mnt/c/...), and OpenCode SQLite
    const wslDshSessDir = path.join(
      fakeWslUserHome,
      ".dsh",
      "sessions",
      "--home-alice-work-do~002dyourself--",
      "session~003awsl-dsh-01",
    );
    await fsp.mkdir(wslDshSessDir, { recursive: true });
    const dshFrame0 = zstdCompressSync(
      Buffer.from(
        JSON.stringify({
          v: 1,
          type: "session",
          id: "session:wsl-dsh-01",
          cwd: "/home/alice/work/do-yourself",
          createdAt: 1764581000000,
        }) + "\n",
        "utf8",
      ),
    );
    const dshFrame1 = zstdCompressSync(
      Buffer.from(
        [
          JSON.stringify({
            v: 1,
            seq: 1,
            time: 1764581005000,
            type: "user/message",
            data: { id: "u1", role: "user", content: "排查 WSL 内 DSH 会话抓取与路径映射" },
          }),
          JSON.stringify({
            v: 1,
            seq: 2,
            time: 1764581010000,
            type: "assistant/message",
            data: {
              message: {
                id: "a1",
                role: "assistant",
                content: [{ type: "text", text: "WSL DSH 会话已正常解压并还原。" }],
              },
            },
          }),
        ].join("\n") + "\n",
        "utf8",
      ),
    );
    await fsp.writeFile(
      path.join(wslDshSessDir, "session.v1.jsonl.zstd"),
      Buffer.concat([dshFrame0, dshFrame1]),
    );

    const wslClaudeProj = path.join(
      fakeWslUserHome,
      ".claude",
      "projects",
      "-home-alice-work-do-yourself",
    );
    await fsp.mkdir(wslClaudeProj, { recursive: true });
    await fsp.writeFile(
      path.join(wslClaudeProj, "wsl-claude-01.jsonl"),
      JSON.stringify({
        type: "user",
        sessionId: "wsl-claude-01",
        timestamp: "2026-12-01T11:00:00.000Z",
        message: { role: "user", content: "WSL Claude 无显式 cwd 时的连字符目录反解" },
      }) + "\n",
      "utf8",
    );

    const wslCodexDir = path.join(fakeWslUserHome, ".codex", "sessions", "2026", "12", "01");
    await fsp.mkdir(wslCodexDir, { recursive: true });
    await fsp.writeFile(
      path.join(wslCodexDir, "rollout-wsl-codex.jsonl"),
      [
        JSON.stringify({
          timestamp: "2026-12-01T12:00:00.000Z",
          type: "session_meta",
          payload: { id: "wsl-codex-mnt", cwd: "/mnt/c/Codes/ai/do-yourself", model: "gpt-5-codex" },
        }),
        JSON.stringify({
          timestamp: "2026-12-01T12:00:02.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "WSL /mnt/c 挂载盘路径归一化验证" }],
          },
        }),
      ].join("\n"),
      "utf8",
    );

    const wslOcDir = path.join(fakeWslUserHome, ".local", "share", "opencode");
    await fsp.mkdir(wslOcDir, { recursive: true });
    const wslOcDb = new DatabaseSync(path.join(wslOcDir, "opencode.db"));
    wslOcDb.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, time_created INTEGER);
    `);
    wslOcDb
      .prepare("INSERT INTO session VALUES (?, ?, ?, ?, ?)")
      .run("ses_wsl_opencode", "WSL OpenCode 与宿主机双库并存", "/home/alice/work/do-yourself", 1764582000000, 1764582100000);
    wslOcDb
      .prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)")
      .run("m_wsl_1", "ses_wsl_opencode", "user", "同时扫描宿主机与 WSL 的 opencode.db", 1764582000000);
    wslOcDb.close();

    // 4. Populate WSL nvm + fnm + .opencode/bin binaries to verify semver ordering & WSL CLI probe
    const wslNvmOld = path.join(fakeWslUserHome, ".nvm", "versions", "node", "v22.2.0", "bin");
    const wslNvmNew = path.join(fakeWslUserHome, ".nvm", "versions", "node", "v22.14.0", "bin");
    const macFnmDir = path.join(
      fakeHostHome,
      "Library",
      "Application Support",
      "fnm",
      "node-versions",
      "v23.1.0",
      "installation",
      "bin",
    );
    await fsp.mkdir(wslNvmOld, { recursive: true });
    await fsp.mkdir(wslNvmNew, { recursive: true });
    await fsp.mkdir(macFnmDir, { recursive: true });
    await fsp.writeFile(path.join(wslNvmOld, "dsh"), "#!/usr/bin/env node\n", "utf8");
    await fsp.writeFile(path.join(wslNvmNew, "dsh"), "#!/usr/bin/env node\n", "utf8");

    const posixCandidates = buildPosixCandidateBinDirsForHome(fakeHostHome, "dsh");
    expect(posixCandidates).toContain(macFnmDir);
    expect(posixCandidates).toContain("/opt/homebrew/bin");
    expect(posixCandidates).toContain(path.join(fakeHostHome, "Library", "pnpm"));

    const prevHome = process.env.CYF_HOME_OVERRIDE;
    const prevWslRoots = process.env.CYF_WSL_ROOTS;
    const prevClaudeDir = process.env.CLAUDE_CONFIG_DIR;
    const prevCodexHome = process.env.CODEX_HOME;
    const prevDshHome = process.env.DSH_HOME;
    const prevXdgData = process.env.XDG_DATA_HOME;

    process.env.CYF_HOME_OVERRIDE = fakeHostHome;
    process.env.CYF_WSL_ROOTS = `Ubuntu-24.04=${fakeWslRoot}`;
    delete process.env.CLAUDE_CONFIG_DIR;
    delete process.env.CODEX_HOME;
    delete process.env.DSH_HOME;
    delete process.env.XDG_DATA_HOME;

    try {
      // Semver-numeric sort must pick v22.14.0 ahead of v22.2.0!
      const wslDshBin = detectWslCliBinary("dsh", "Ubuntu-24.04");
      expect(wslDshBin).not.toBeNull();
      expect(wslDshBin?.distro).toBe("Ubuntu-24.04");
      expect(wslDshBin?.posixPath).toBe("/home/alice/.nvm/versions/node/v22.14.0/bin/dsh");
      expect(wslDshBin?.formatted).toBe(
        "wsl:Ubuntu-24.04:/home/alice/.nvm/versions/node/v22.14.0/bin/dsh",
      );

      // Pure UNC path normalization check
      expect(
        normalizeSessionWorkspacePath(
          "/home/alice/repo",
          "\\\\wsl.localhost\\Ubuntu-24.04\\home\\alice\\.dsh\\sessions\\s1\\session.jsonl.zstd",
        ),
      ).toBe(path.join("\\\\wsl.localhost\\Ubuntu-24.04", "home", "alice", "repo"));

      const multiRegistry = createDiscoveryRegistry({
        includeSamples: false,
        cacheFilePath: false,
      });
      const overview = await multiRegistry.scanOverview({ refresh: true });

      const dshSess = overview.sessions.find((s) => s.rawSessionId === "session:wsl-dsh-01");
      expect(dshSess).toBeDefined();
      expect(dshSess?.workspacePath).toBe(wslLinuxRepo);
      expect(dshSess?.workspaceName).toBe("do-yourself");

      const claudeWsl = overview.sessions.find((s) => s.rawSessionId === "wsl-claude-01");
      expect(claudeWsl).toBeDefined();
      // Must preserve hyphenated `do-yourself` rather than splitting into `do/yourself`!
      expect(claudeWsl?.workspacePath).toBe(wslLinuxRepo);
      expect(claudeWsl?.workspaceName).toBe("do-yourself");

      const claudeXdg = overview.sessions.find((s) => s.rawSessionId === "xdg-claude-01");
      expect(claudeXdg).toBeDefined();

      const codexWsl = overview.sessions.find((s) => s.rawSessionId === "wsl-codex-mnt");
      expect(codexWsl).toBeDefined();
      expect(codexWsl?.workspacePath).toBe("C:/Codes/ai/do-yourself");

      // Both host macOS Application Support DB AND WSL `.local/share/opencode/opencode.db` must be merged!
      const ocMac = overview.sessions.find((s) => s.rawSessionId === "ses_macos_app_support");
      const ocWsl = overview.sessions.find((s) => s.rawSessionId === "ses_wsl_opencode");
      expect(ocMac).toBeDefined();
      expect(ocWsl).toBeDefined();
      expect(ocWsl?.workspacePath).toBe(wslLinuxRepo);
    } finally {
      if (prevHome === undefined) delete process.env.CYF_HOME_OVERRIDE;
      else process.env.CYF_HOME_OVERRIDE = prevHome;
      if (prevWslRoots === undefined) delete process.env.CYF_WSL_ROOTS;
      else process.env.CYF_WSL_ROOTS = prevWslRoots;
      if (prevClaudeDir !== undefined) process.env.CLAUDE_CONFIG_DIR = prevClaudeDir;
      if (prevCodexHome !== undefined) process.env.CODEX_HOME = prevCodexHome;
      if (prevDshHome !== undefined) process.env.DSH_HOME = prevDshHome;
      if (prevXdgData !== undefined) process.env.XDG_DATA_HOME = prevXdgData;
    }
  });
});
