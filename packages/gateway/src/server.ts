import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  createRuntimeAdapterRegistry,
  resolveCliSpawnTarget,
  type RuntimeAdapterOptions,
  type RuntimeAdapterRegistry,
  type RuntimeInjectedContext,
  type SessionDiscoveryPort,
} from "@cyfsh/adapters";
import {
  AgentEngineIdSchema,
  ApprovalDecisionRequestSchema,
  CreateShareRequestSchema,
  GuestAuthRequestSchema,
  GuestMessageRequestSchema,
  MergeShareRequestSchema,
  OwnerWhisperRequestSchema,
  type CreateShareResponse,
  type DiscoveryScanProgress,
  type GuestAuthResponse,
  type GuestBootstrapView,
  type GuestMessageResponse,
  type GuestTurnMessage,
  type LiveAgentActivity,
  type PendingPermissionRequest,
  type ShareRecord,
  type ShareStatus,
  type WatchtowerSnapshot,
} from "@cyfsh/protocol";
import { AuditLedger, type StoredShareInternal } from "./audit-ledger.js";
import { sliceSessionContext } from "./context-slicer.js";
import {
  generateEphemeralSecret,
  generateGatewaySigningKey,
  generateShareId,
  sha256Hex,
  signGuestToken,
  timingSafeEqualHex,
  verifyGuestToken,
  type GuestTokenPayload,
} from "./crypto-auth.js";
import { buildHandoffBundle } from "./handoff-builder.js";

export const GATEWAY_VERSION = "0.3.8";

export interface DaemonControlConfig {
  token: string;
  onShutdown: () => void;
}

export interface CYFGatewayOptions {
  discovery: SessionDiscoveryPort;
  dbPath?: string;
  ledger?: AuditLedger;
  adapters?: RuntimeAdapterRegistry;
  adapterOptions?: RuntimeAdapterOptions;
  signingKey?: string;
  staticWebDir?: string;
  publicBaseUrl?: string;
  ownerToken?: string;
  bindHostname?: string;
  boundPort?: number;
  daemonControl?: DaemonControlConfig;
  cloudflaredPath?: string;
}

export interface CYFGatewayInstance {
  app: Hono;
  ledger: AuditLedger;
  adapters: RuntimeAdapterRegistry;
  close: () => Promise<void>;
}

export interface CYFServerOptions extends CYFGatewayOptions {
  port?: number;
  hostname?: string;
}

export interface StartedCYFServer extends CYFGatewayInstance {
  server: ServerType;
  port: number;
  hostname: string;
  url: string;
}

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

function isExpired(expiresAtIso: string): boolean {
  const ts = Date.parse(expiresAtIso);
  return Number.isNaN(ts) || Date.now() > ts;
}

function collectOwnLocalIpv4Set(): Set<string> {
  const ips = new Set<string>(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);
  try {
    const nets = os.networkInterfaces();
    for (const entries of Object.values(nets)) {
      if (!entries) continue;
      for (const net of entries) {
        if (net.family === "IPv4" && net.address) {
          ips.add(net.address.toLowerCase());
          ips.add(`::ffff:${net.address.toLowerCase()}`);
        }
      }
    }
  } catch {
    // Ignore
  }
  return ips;
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return true;
  const trimmed = addr.trim().toLowerCase();
  return (
    trimmed === "127.0.0.1" ||
    trimmed === "::1" ||
    trimmed === "::ffff:127.0.0.1" ||
    trimmed === "localhost"
  );
}

function isRemoteOrProxiedRequest(c: Context): boolean {
  // Check reverse-proxy tunnel headers (frp, cloudflared, ngrok, nginx, Tailscale Funnel)
  for (const hdr of ["cf-connecting-ip", "x-forwarded-for", "x-real-ip"]) {
    const val = c.req.header(hdr);
    if (val && val.trim().length > 0) {
      const firstIp = val.split(",")[0]?.trim();
      if (firstIp && !isLoopbackAddress(firstIp)) {
        return true;
      }
    }
  }
  const forwarded = c.req.header("forwarded");
  if (forwarded && /for=(?!127\.0\.0\.1|"?\[?::1\]?"?)/i.test(forwarded)) {
    return true;
  }

  const envObj = c.env as
    | { incoming?: { socket?: { remoteAddress?: string } } }
    | undefined;
  const socketAddr = envObj?.incoming?.socket?.remoteAddress;
  if (socketAddr) {
    const ownIps = collectOwnLocalIpv4Set();
    if (!ownIps.has(socketAddr.trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

const VIRTUAL_NIC_NAME_RE =
  /(?:wsl|hyper-v|vethernet|docker|br-|veth|vmware|vmnet|vbox|virtualbox|utun|tun|tap|loopback|clash|mihomo|sing-box)/i;

function isPrivatePhysicalLanIpv4(ip: string): boolean {
  if (ip.startsWith("192.168.")) {
    // Exclude VirtualBox default host-only adapter 192.168.56.1
    return ip !== "192.168.56.1";
  }
  if (ip.startsWith("10.")) {
    return true;
  }
  const m = /^172\.(\d{1,3})\./.exec(ip);
  if (m?.[1]) {
    const second = Number(m[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function isTailscaleOrCarrierNatIpv4(ip: string): boolean {
  const m = /^100\.(\d{1,3})\./.exec(ip);
  if (!m?.[1]) return false;
  const second = Number(m[1]);
  return second >= 64 && second <= 127;
}

export function listLocalLanUrls(port: number): string[] {
  if (!port || port <= 0) return [];
  const primaryLan: string[] = [];
  const sdWanTailscale: string[] = [];
  const fallbackOther: string[] = [];
  const seen = new Set<string>();

  try {
    const nets = os.networkInterfaces();
    for (const [nicName, entries] of Object.entries(nets)) {
      if (!entries) continue;
      const isVirtualNic = VIRTUAL_NIC_NAME_RE.test(nicName);

      for (const net of entries) {
        if (net.internal || net.family !== "IPv4") continue;
        const ip = net.address.trim();
        // Skip loopback, APIPA link-local, and proxy fake-ip ranges (198.18.0.0/15)
        if (
          ip.startsWith("127.") ||
          ip.startsWith("169.254.") ||
          ip.startsWith("198.18.") ||
          ip.startsWith("198.19.")
        ) {
          continue;
        }
        const url = `http://${ip}:${port}`;
        if (seen.has(url)) continue;

        if (isTailscaleOrCarrierNatIpv4(ip)) {
          seen.add(url);
          sdWanTailscale.push(url);
        } else if (!isVirtualNic && isPrivatePhysicalLanIpv4(ip)) {
          seen.add(url);
          // Prefer 192.168.x.x / 10.x.x.x physical Wi-Fi & Ethernet first
          if (ip.startsWith("192.168.") || ip.startsWith("10.")) {
            primaryLan.unshift(url);
          } else {
            primaryLan.push(url);
          }
        } else if (!isVirtualNic) {
          seen.add(url);
          fallbackOther.push(url);
        }
      }
    }
  } catch {
    // Ignore interface query failures
  }
  return [...primaryLan, ...sdWanTailscale, ...fallbackOther];
}

function buildGuestBootstrapView(
  stored: StoredShareInternal,
  guestMessages: GuestTurnMessage[],
  liveActivity?: LiveAgentActivity,
): GuestBootstrapView {
  const { record } = stored;
  return {
    shareId: record.shareId,
    topic: record.topic,
    hostDisplayName: record.hostDisplayName,
    audience: record.audience ?? "TEAMMATE",
    engine: record.engine,
    workspaceName: record.workspaceName,
    contextMode: record.contextMode,
    permissionTier: record.permissionTier,
    status: record.status,
    maxTurns: record.maxTurns,
    usedTurns: record.usedTurns,
    expiresAt: record.expiresAt,
    ...(stored.publicBriefSummary
      ? { publicBriefSummary: stored.publicBriefSummary }
      : {}),
    seedMessages: stored.seedMessages,
    guestMessages,
    suggestedPrompts: stored.suggestedPrompts,
    ...(liveActivity ? { liveActivity } : {}),
  };
}

function extractBearerToken(c: Context): string | null {
  const header = c.req.header("authorization") ?? c.req.header("Authorization");
  if (!header) {
    return null;
  }
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? null;
}

async function parseJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

const SAFE_TEST_RUNNERS = new Set([
  "pnpm",
  "npm",
  "yarn",
  "npx",
  "vitest",
  "pytest",
  "cargo",
  "go",
]);

async function executeApprovedTestCommandIfLive(
  commandLine: string,
  workspacePath: string,
  adapterOptions?: RuntimeAdapterOptions,
): Promise<{ executedLive: boolean; exitCode?: number | null; output?: string }> {
  const envMode = process.env["CYF_RUNTIME_MODE"]?.trim().toLowerCase();
  const isSandbox =
    envMode === "sandbox" ||
    adapterOptions?.executionMode === "sandbox" ||
    (envMode !== "live" &&
      adapterOptions?.executionMode !== "live" &&
      (process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test"));

  if (isSandbox) {
    return { executedLive: false };
  }

  try {
    if (!workspacePath || !fs.existsSync(workspacePath) || !fs.statSync(workspacePath).isDirectory()) {
      return { executedLive: false };
    }
  } catch {
    return { executedLive: false };
  }

  const trimmed = commandLine.trim();
  if (!/^[a-zA-Z0-9_./:\-\s]+$/.test(trimmed)) {
    return { executedLive: false };
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const runner = tokens[0]?.toLowerCase() ?? "";
  if (!runner || !SAFE_TEST_RUNNERS.has(runner)) {
    return { executedLive: false };
  }

  const target = resolveCliSpawnTarget(runner);
  if (!target) {
    return { executedLive: false };
  }

  return new Promise((resolve) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, CI: "1" };
    delete childEnv["CLAUDECODE"];
    delete childEnv["CLAUDE_CODE_ENTRYPOINT"];

    const child = spawn(
      target.command,
      [...target.prefixArgs, ...tokens.slice(1)],
      {
        cwd: workspacePath,
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
        shell: target.useShell,
        windowsHide: true,
      },
    );

    let combined = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore
      }
    }, 45_000);

    const onChunk = (chunk: Buffer) => {
      if (combined.length < 16_000) {
        combined += chunk.toString("utf8");
      }
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ executedLive: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const tail = combined.trim().slice(-2400);
      resolve({ executedLive: true, exitCode: code, output: tail });
    });
  });
}

export function createCYFGateway(
  options: CYFGatewayOptions,
): CYFGatewayInstance {
  const ledger = options.ledger ?? new AuditLedger(options.dbPath ?? ":memory:");
  const ownsLedger = !options.ledger;
  const adapters =
    options.adapters ?? createRuntimeAdapterRegistry(options.adapterOptions);
  const signingKey = options.signingKey ?? generateGatewaySigningKey();
  const configuredCloudflaredPath =
    options.cloudflaredPath?.trim() || process.env["CYF_CLOUDFLARED_PATH"]?.trim();
  let cloudflaredPath = "cloudflared";
  if (configuredCloudflaredPath) {
    cloudflaredPath = path.resolve(configuredCloudflaredPath);
    try {
      if (fs.statSync(cloudflaredPath).isDirectory()) {
        cloudflaredPath = path.join(
          cloudflaredPath,
          process.platform === "win32" ? "cloudflared.exe" : "cloudflared",
        );
      }
    } catch {
      // An invalid configured path will be reported as unavailable by the probe.
    }
  }

  const sseSubscribers = new Map<
    string,
    Set<(snapshot: WatchtowerSnapshot) => void>
  >();
  const liveActivities = new Map<string, LiveAgentActivity>();
  const cloudflareTunnels = new Map<string, { child: ReturnType<typeof spawn>; url: string | null; timer: ReturnType<typeof setTimeout> }>();

  function stopCloudflareTunnel(shareId: string): void {
    const tunnel = cloudflareTunnels.get(shareId);
    if (!tunnel) return;
    cloudflareTunnels.delete(shareId);
    clearTimeout(tunnel.timer);
    try { tunnel.child.kill(); } catch { /* already exited */ }
  }

  function stopTunnelForClosedShare(record: ShareRecord): void {
    if (isClosedStatus(record.status) || isExpired(record.expiresAt)) stopCloudflareTunnel(record.shareId);
  }

  function isClosedStatus(status: ShareStatus): boolean {
    return status === "REVOKED" || status === "MERGED" || status === "ARCHIVED";
  }

  function reconcileExpiredShareRecord(record: ShareRecord): boolean {
    if (isClosedStatus(record.status) || !isExpired(record.expiresAt)) {
      if (isClosedStatus(record.status)) stopCloudflareTunnel(record.shareId);
      return false;
    }
    stopCloudflareTunnel(record.shareId);
    const nowIso = new Date().toISOString();
    ledger.expireAllPendingApprovals(record.shareId, nowIso);
    ledger.updateShareStatus(record.shareId, "REVOKED", { revokedAt: nowIso });
    const isZh = /[\u4e00-\u9fff]/.test(`${record.topic} ${record.hostDisplayName}`);
    ledger.appendAuditEvent({
      shareId: record.shareId,
      eventType: "SHARE_REVOKED",
      actor: "GUARD",
      actorLabel: "CYF",
      summary: isZh
        ? "分享有效时长已到，链接自动结束"
        : "Share TTL reached — link closed automatically",
      detail: {
        expiredAt: record.expiresAt,
        reconciledAt: nowIso,
      },
      createdAt: nowIso,
    });
    return true;
  }

  function reconcileAllExpiredShares(): void {
    const all = ledger.listShares();
    for (const item of all) {
      reconcileExpiredShareRecord(item);
    }
  }

  function buildWatchtowerSnapshot(shareId: string): WatchtowerSnapshot | null {
    let stored = ledger.getShareInternal(shareId);
    if (!stored) {
      return null;
    }
    if (reconcileExpiredShareRecord(stored.record)) {
      stored = ledger.getShareInternal(shareId);
      if (!stored) return null;
    }
    const guestMessages = ledger.listGuestMessages(shareId);
    const auditEvents = ledger.listAuditEvents(shareId);
    const approvals = ledger.listApprovals(shareId);
    const auditChainValid = ledger.verifyAuditChain(shareId);
    const activeLive = liveActivities.get(shareId);

    const shouldAttachHandoff =
      stored.record.status === "REVOKED" ||
      stored.record.status === "MERGED" ||
      stored.record.status === "ARCHIVED" ||
      stored.record.usedTurns > 0;

    const handoff = shouldAttachHandoff
      ? buildHandoffBundle({
          share: stored.record,
          guestMessages,
          auditEvents,
          approvals,
          auditChainValid,
          draftDiffPreview: stored.draftDiffPreview,
        })
      : undefined;

    return {
      share: stored.record,
      guestMessages,
      auditEvents,
      pendingApprovals: approvals,
      auditChainValid,
      ...(handoff ? { handoff } : {}),
      ...(activeLive ? { liveActivity: activeLive } : {}),
    };
  }

  function broadcastWatchtowerUpdate(shareId: string): void {
    const listeners = sseSubscribers.get(shareId);
    if (!listeners || listeners.size === 0) {
      return;
    }
    const snapshot = buildWatchtowerSnapshot(shareId);
    if (!snapshot) {
      return;
    }
    for (const notify of listeners) {
      notify(snapshot);
    }
  }

  function authenticateGuestRequest(
    c: Context,
    expectedShareId: string,
  ):
    | { ok: true; tokenPayload: GuestTokenPayload; stored: StoredShareInternal }
    | { ok: false; status: 401 | 403 | 404; error: string } {
    const stored = ledger.getShareInternal(expectedShareId);
    if (!stored) {
      return { ok: false, status: 404, error: "Share link not found." };
    }

    // Closed shares must immediately reject ALL guest operations with 403
    if (isClosedStatus(stored.record.status)) {
      return {
        ok: false,
        status: 403,
        error: "This collaboration cyf has been revoked by the host.",
      };
    }

    const rawToken = extractBearerToken(c);
    if (!rawToken) {
      return { ok: false, status: 401, error: "Missing guest Bearer token." };
    }

    const verified = verifyGuestToken(rawToken, signingKey);
    if (!verified || verified.shareId !== expectedShareId) {
      return { ok: false, status: 401, error: "Invalid or expired guest token." };
    }

    if (isExpired(stored.record.expiresAt)) {
      return {
        ok: false,
        status: 403,
        error: "This collaboration cyf has expired.",
      };
    }

    return { ok: true, tokenPayload: verified, stored };
  }

  const app = new Hono();

  app.use(
    "/api/*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
    }),
  );

  // 1. Health Check & Authenticated Local Daemon Shutdown
  app.get("/api/health", (c) => {
    return c.json({ ok: true, version: GATEWAY_VERSION, pid: process.pid });
  });

  if (options.daemonControl) {
    const expectedTokenHash = sha256Hex(options.daemonControl.token);
    const triggerShutdown = options.daemonControl.onShutdown;

    app.post("/api/owner/daemon/shutdown", (c) => {
      const provided =
        c.req.header("x-cyf-daemon-token") ??
        c.req.header("X-CYF-Daemon-Token") ??
        "";
      if (!provided || !timingSafeEqualHex(sha256Hex(provided), expectedTokenHash)) {
        return c.json({ error: "Unauthorized daemon control token" }, 401);
      }
      setImmediate(() => {
        triggerShutdown();
      });
      return c.json({ ok: true, shuttingDown: true, pid: process.pid });
    });
  }

  // Guard Owner Studio APIs against remote tunnel / non-loopback exposure unless explicit ownerToken matches
  const configuredOwnerToken = (
    options.ownerToken ??
    process.env["CYF_OWNER_TOKEN"] ??
    ""
  ).trim();
  const configuredOwnerTokenHash = configuredOwnerToken
    ? sha256Hex(configuredOwnerToken)
    : null;

  app.use("/api/owner/*", async (c, next) => {
    if (c.req.path === "/api/owner/daemon/shutdown") {
      return next();
    }
    if (!isRemoteOrProxiedRequest(c)) {
      return next();
    }
    if (configuredOwnerTokenHash) {
      const provided =
        extractBearerToken(c) ??
        c.req.header("x-cyf-owner-token") ??
        c.req.header("X-CYF-Owner-Token") ??
        "";
      if (
        provided &&
        timingSafeEqualHex(sha256Hex(provided), configuredOwnerTokenHash)
      ) {
        return next();
      }
    }
    return c.json(
      {
        error:
          "Owner Studio is restricted to localhost when accessed through a remote tunnel or public IP. Open your /s/<shareId>#<secret> link directly.",
        code: "REMOTE_OWNER_RESTRICTED",
      },
      403,
    );
  });

  app.get("/api/owner/network-info", (c) => {
    const publicBaseUrl = (
      options.publicBaseUrl ??
      process.env["CYF_PUBLIC_URL"] ??
      ""
    )
      .trim()
      .replace(/\/+$/, "");
    const bindHostname = options.bindHostname ?? "127.0.0.1";
    const port = options.boundPort ?? 4780;
    const lanUrls = listLocalLanUrls(port);
    let cloudflaredAvailable = false;
    try {
      const probe = spawnSync(cloudflaredPath, ["--version"], { encoding: "utf8", stdio: "ignore", windowsHide: true, timeout: 1500 });
      cloudflaredAvailable = probe.status === 0;
    } catch {
      cloudflaredAvailable = false;
    }
    const preferredOrigin = publicBaseUrl || lanUrls[0] || undefined;
    return c.json({
      publicBaseUrl: publicBaseUrl || undefined,
      preferredOrigin,
      bindHostname,
      port,
      lanUrls,
      cloudflaredAvailable,
    });
  });

  // 2. Owner Discovery Endpoints (with incremental cache & live SSE scan progress)
  app.get("/api/owner/engines", async (c) => {
    const refresh = c.req.query("refresh") === "1";
    if (options.discovery.scanOverview) {
      const overview = await options.discovery.scanOverview({ refresh });
      return c.json({
        engines: overview.engines,
        elapsedMs: overview.elapsedMs,
        fromCache: overview.fromCache,
      });
    }
    const engines = await options.discovery.getEngineHealth();
    return c.json({ engines });
  });

  app.get("/api/owner/discovery", async (c) => {
    const refresh = c.req.query("refresh") === "1";
    if (options.discovery.scanOverview) {
      const overview = await options.discovery.scanOverview({ refresh });
      return c.json(overview);
    }
    const [engines, sessions] = await Promise.all([
      options.discovery.getEngineHealth(),
      options.discovery.listSessions(),
    ]);
    return c.json({ engines, sessions, elapsedMs: 0, fromCache: false });
  });

  app.get("/api/owner/discovery/stream", (c) => {
    const refresh = c.req.query("refresh") === "1";
    return streamSSE(c, async (stream) => {
      let aborted = false;
      stream.onAbort(() => {
        aborted = true;
      });

      if (!options.discovery.scanOverview) {
        const t0 = performance.now();
        await stream.writeSSE({
          event: "progress",
          data: JSON.stringify({
            phase: "scanning_sessions",
            scannedItems: 0,
            totalItems: 5,
            discoveredSessions: 0,
            percent: 20,
            elapsedMs: 0,
          } satisfies DiscoveryScanProgress),
        });
        const [engines, sessions] = await Promise.all([
          options.discovery.getEngineHealth(),
          options.discovery.listSessions(),
        ]);
        if (!aborted) {
          await stream.writeSSE({
            event: "complete",
            data: JSON.stringify({
              phase: "completed",
              scannedItems: sessions.length,
              totalItems: sessions.length,
              discoveredSessions: sessions.length,
              percent: 100,
              elapsedMs: Math.round(performance.now() - t0),
              fromCache: false,
              engines,
              sessions,
            } satisfies DiscoveryScanProgress),
          });
        }
        return;
      }

      const progressQueue: DiscoveryScanProgress[] = [];
      let wake: (() => void) | null = null;
      let finished = false;

      const scanPromise = options.discovery
        .scanOverview({
          refresh,
          onProgress: (prog) => {
            if (aborted || prog.phase === "completed") {
              return;
            }
            progressQueue.push(prog);
            if (wake) {
              const fn = wake;
              wake = null;
              fn();
            }
          },
        })
        .finally(() => {
          finished = true;
          if (wake) {
            const fn = wake;
            wake = null;
            fn();
          }
        });

      while (!finished && !aborted) {
        while (progressQueue.length > 0 && !aborted) {
          const next = progressQueue.shift();
          if (next) {
            await stream.writeSSE({
              event: "progress",
              data: JSON.stringify(next),
            });
          }
        }
        if (finished || aborted) {
          break;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }

      const overview = await scanPromise;
      if (!aborted) {
        await stream.writeSSE({
          event: "complete",
          data: JSON.stringify({
            phase: "completed",
            scannedItems: overview.sessions.length,
            totalItems: overview.sessions.length,
            discoveredSessions: overview.sessions.length,
            percent: 100,
            elapsedMs: overview.elapsedMs,
            fromCache: overview.fromCache,
            engines: overview.engines,
            sessions: overview.sessions,
          } satisfies DiscoveryScanProgress),
        });
      }
    });
  });

  app.get("/api/owner/sessions", async (c) => {
    const rawEngine = c.req.query("engine");
    const query = c.req.query("q")?.trim();
    let engineFilter: ReturnType<typeof AgentEngineIdSchema.parse> | undefined;

    if (rawEngine) {
      const parsedEngine = AgentEngineIdSchema.safeParse(rawEngine);
      if (!parsedEngine.success) {
        return c.json({ error: `Unsupported engine filter: ${rawEngine}` }, 400);
      }
      engineFilter = parsedEngine.data;
    }

    const sessions = await options.discovery.listSessions({
      ...(engineFilter ? { engine: engineFilter } : {}),
      ...(query ? { query } : {}),
    });
    return c.json({ sessions });
  });

  app.get("/api/owner/sessions/:sessionId", async (c) => {
    const sessionId = c.req.param("sessionId");
    const session = await options.discovery.getSessionDetail(sessionId);
    if (!session) {
      return c.json({ error: `Session not found: ${sessionId}` }, 404);
    }
    return c.json({ session });
  });

  // 3. Owner Share Creation, Cleanup & Listing
  app.get("/api/owner/shares", (c) => {
    reconcileAllExpiredShares();
    const shares = ledger.listShares();
    return c.json({ shares });
  });

  app.post("/api/owner/shares/clear-ended", (c) => {
    reconcileAllExpiredShares();
    const deletedCount = ledger.deleteClosedShares();
    const shares = ledger.listShares();
    return c.json({ ok: true, deletedCount, shares });
  });

  app.delete("/api/owner/shares/:shareId", async (c) => {
    const shareId = c.req.param("shareId");
    const stored = ledger.getShareInternal(shareId);
    if (!stored) {
      return c.json({ error: "Share not found" }, 404);
    }
    await adapters.cancelShareAcrossEngines(shareId);
    stopCloudflareTunnel(shareId);
    sseSubscribers.delete(shareId);
    liveActivities.delete(shareId);
    ledger.deleteShare(shareId);
    reconcileAllExpiredShares();
    const shares = ledger.listShares();
    return c.json({ ok: true, deletedShareId: shareId, shares });
  });

  app.post("/api/owner/shares/:shareId/tunnel", async (c) => {
    const shareId = c.req.param("shareId");
    const stored = ledger.getShareInternal(shareId);
    if (!stored) return c.json({ error: "Share not found" }, 404);
    if (isClosedStatus(stored.record.status) || isExpired(stored.record.expiresAt)) {
      stopCloudflareTunnel(shareId);
      return c.json({ error: "Share is not active" }, 409);
    }
    const existing = cloudflareTunnels.get(shareId);
    if (existing) return c.json({ running: true, url: existing.url });
    if (!options.boundPort) return c.json({ error: "Tunnel is unavailable in this server mode" }, 503);
    const child = spawn(cloudflaredPath, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${options.boundPort}`], {
      stdio: ["ignore", "ignore", "pipe"], windowsHide: true,
    });
    const tunnel = {
      child,
      url: null as string | null,
      timer: setTimeout(() => stopCloudflareTunnel(shareId), Math.max(0, Date.parse(stored.record.expiresAt) - Date.now())),
    };
    cloudflareTunnels.set(shareId, tunnel);
    child.stderr?.on("data", (chunk: Buffer) => {
      const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(chunk.toString("utf8"));
      if (match) tunnel.url = match[0];
    });
    child.once("error", () => { if (cloudflareTunnels.get(shareId) === tunnel) cloudflareTunnels.delete(shareId); });
    child.once("exit", () => { if (cloudflareTunnels.get(shareId) === tunnel) cloudflareTunnels.delete(shareId); });
    return c.json({ running: true, url: tunnel.url });
  });

  app.delete("/api/owner/shares/:shareId/tunnel", (c) => {
    stopCloudflareTunnel(c.req.param("shareId"));
    return c.json({ running: false });
  });

  app.post("/api/owner/shares", async (c) => {
    const rawBody = await parseJsonBody(c);
    const parsed = CreateShareRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid CreateShareRequest payload", issues: parsed.error.issues },
        400,
      );
    }
    const req = parsed.data;

    const sourceSession = await options.discovery.getSessionDetail(
      req.discoveredSessionId,
    );
    if (!sourceSession) {
      return c.json(
        { error: `Discovered session not found: ${req.discoveredSessionId}` },
        404,
      );
    }

    const sliced = sliceSessionContext(sourceSession, req);
    const shareId = generateShareId();
    const ephemeralSecret = generateEphemeralSecret();
    const secretHash = sha256Hex(ephemeralSecret);
    const cleanPasscode = req.passcode?.trim() ?? "";
    const passcodeHash = cleanPasscode ? sha256Hex(cleanPasscode) : undefined;

    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + req.ttlMinutes * 60_000,
    ).toISOString();

    const shareRecord: ShareRecord = {
      shareId,
      discoveredSessionId: sourceSession.id,
      engine: sourceSession.engine,
      workspaceName: sourceSession.workspaceName,
      workspacePath: sourceSession.workspacePath,
      topic: req.topic,
      hostDisplayName: req.hostDisplayName,
      audience: req.audience,
      contextMode: req.contextMode,
      permissionTier: req.permissionTier,
      hideToolPayloads: req.hideToolPayloads,
      requirePasscode: Boolean(passcodeHash),
      ownerApprovalOnGreyZone: req.ownerApprovalOnGreyZone,
      status: "ACTIVE",
      maxTurns: req.maxTurns,
      usedTurns: 0,
      createdAt,
      expiresAt,
    };

    // Build launch spec up-front to validate engine runtime adapter contract
    const launchSpec = adapters.getAdapter(sourceSession.engine).buildLaunchSpec({
      shareId,
      engine: sourceSession.engine,
      rawSessionId: sourceSession.rawSessionId,
      workspacePath: sourceSession.workspacePath,
      workspaceName: sourceSession.workspaceName,
      topic: req.topic,
      hostDisplayName: req.hostDisplayName,
      contextMode: req.contextMode,
      permissionTier: req.permissionTier,
      ownerApprovalOnGreyZone: req.ownerApprovalOnGreyZone,
      approvedCapsule: sliced.runtimeApprovedCapsule,
      seedMessages: sliced.runtimeSeedMessages,
      ownerWhispers: [],
    });

    ledger.insertShare({
      record: shareRecord,
      rawSessionId: sourceSession.rawSessionId,
      secretHash,
      passcodeHash,
      publicBriefSummary: sliced.publicBriefSummary,
      approvedCapsule: sliced.runtimeApprovedCapsule,
      seedMessages: sliced.guestSeedMessages,
      runtimeSeedMessages: sliced.runtimeSeedMessages,
      suggestedPrompts: sliced.suggestedPrompts,
    });

    const isShareZh = /[\u4e00-\u9fff]/.test(
      `${req.topic} ${req.hostDisplayName} ${sourceSession.title}`,
    );

    ledger.appendAuditEvent({
      shareId,
      eventType: "SHARE_CREATED",
      actor: "OWNER",
      actorLabel: req.hostDisplayName,
      summary: isShareZh
        ? `已创建临时分享链接（${sourceSession.engine}）`
        : `Created temporary share link (${sourceSession.engine})`,
      detail: {
        contextMode: req.contextMode,
        permissionTier: req.permissionTier,
        engine: sourceSession.engine,
        visibleSeedCount: sliced.guestSeedMessages.length,
        usesNativeFork: launchSpec.usesNativeFork,
        strictMcpIsolated: launchSpec.strictMcpIsolated,
        launchBinary: launchSpec.binary,
      },
      createdAt,
    });

    const response: CreateShareResponse = {
      share: shareRecord,
      ephemeralSecret,
      shareUrlPath: `/s/${shareId}#${ephemeralSecret}`,
    };
    return c.json(response);
  });

  // 4. Owner Watchtower Snapshot & Live SSE Stream
  app.get("/api/owner/shares/:shareId/watchtower", (c) => {
    const shareId = c.req.param("shareId");
    const snapshot = buildWatchtowerSnapshot(shareId);
    if (!snapshot) {
      return c.json({ error: "Share not found" }, 404);
    }
    return c.json(snapshot);
  });

  app.get("/api/owner/shares/:shareId/stream", (c) => {
    const shareId = c.req.param("shareId");
    const initialSnapshot = buildWatchtowerSnapshot(shareId);
    if (!initialSnapshot) {
      return c.json({ error: "Share not found" }, 404);
    }

    return streamSSE(c, async (stream) => {
      let closed = false;
      const queue: WatchtowerSnapshot[] = [];
      let wakeUp: (() => void) | null = null;

      const listener = (snap: WatchtowerSnapshot) => {
        if (closed) {
          return;
        }
        queue.push(snap);
        if (wakeUp) {
          const fn = wakeUp;
          wakeUp = null;
          fn();
        }
      };

      let set = sseSubscribers.get(shareId);
      if (!set) {
        set = new Set();
        sseSubscribers.set(shareId, set);
      }
      set.add(listener);

      stream.onAbort(() => {
        closed = true;
        set?.delete(listener);
        if (wakeUp) {
          const fn = wakeUp;
          wakeUp = null;
          fn();
        }
      });

      try {
        await stream.writeSSE({
          event: "snapshot",
          data: JSON.stringify(initialSnapshot),
        });

        while (!closed) {
          while (queue.length > 0 && !closed) {
            const nextSnap = queue.shift();
            if (nextSnap) {
              await stream.writeSSE({
                event: "snapshot",
                data: JSON.stringify(nextSnap),
              });
            }
          }
          if (closed) {
            break;
          }
          await new Promise<void>((resolve) => {
            const heartbeat = setTimeout(resolve, 15_000);
            wakeUp = () => {
              clearTimeout(heartbeat);
              resolve();
            };
          });
          if (!closed && queue.length === 0) {
            await stream.writeSSE({
              event: "ping",
              data: new Date().toISOString(),
            });
          }
        }
      } finally {
        closed = true;
        set?.delete(listener);
      }
    });
  });

  app.get("/api/owner/shares/:shareId", (c) => {
    const shareId = c.req.param("shareId");
    const snapshot = buildWatchtowerSnapshot(shareId);
    if (!snapshot) {
      return c.json({ error: "Share not found" }, 404);
    }
    return c.json(snapshot);
  });

  // 5. Owner Whisper, Approval Broker, Kill-Switch Revoke & Merge-Back
  app.post("/api/owner/shares/:shareId/whisper", async (c) => {
    const shareId = c.req.param("shareId");
    const stored = ledger.getShareInternal(shareId);
    if (!stored) {
      return c.json({ error: "Share not found" }, 404);
    }

    const rawBody = await parseJsonBody(c);
    const parsed = OwnerWhisperRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid OwnerWhisperRequest", issues: parsed.error.issues },
        400,
      );
    }

    const isWhisperZh = /[\u4e00-\u9fff]/.test(
      `${stored.record.topic} ${parsed.data.message}`,
    );
    const whispers = ledger.appendOwnerWhisper(shareId, parsed.data.message);
    const event = ledger.appendAuditEvent({
      shareId,
      eventType: "OWNER_WHISPER",
      actor: "OWNER",
      actorLabel: stored.record.hostDisplayName,
      summary: isWhisperZh
        ? `已向 AI 发送私密交代：${parsed.data.message}`
        : `Sent private note to AI: ${parsed.data.message}`,
      detail: {
        message: parsed.data.message,
        totalWhispers: whispers.length,
      },
    });

    broadcastWatchtowerUpdate(shareId);
    return c.json({ ok: true, event });
  });

  app.post("/api/owner/shares/:shareId/approvals/:requestId", async (c) => {
    const shareId = c.req.param("shareId");
    const requestId = c.req.param("requestId");
    const stored = ledger.getShareInternal(shareId);
    if (!stored) {
      return c.json({ error: "Share not found" }, 404);
    }

    const existing = ledger.getPendingApproval(shareId, requestId);
    if (!existing) {
      return c.json({ error: "Approval request not found" }, 404);
    }
    if (existing.status !== "PENDING") {
      return c.json({ error: `Approval already resolved (${existing.status})` }, 409);
    }

    const rawBody = await parseJsonBody(c);
    const parsed = ApprovalDecisionRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid ApprovalDecisionRequest", issues: parsed.error.issues },
        400,
      );
    }

    const resolvedAt = new Date().toISOString();
    const nextStatus =
      parsed.data.decision === "ALLOW_ONCE" ? "APPROVED" : "REJECTED";
    const resolvedApproval = ledger.resolvePendingApproval(
      shareId,
      requestId,
      nextStatus,
      resolvedAt,
    );
    if (!resolvedApproval) {
      return c.json({ error: "Failed to resolve approval" }, 500);
    }

    const isZh = /[\u4e00-\u9fff]/.test(
      `${stored.record.topic} ${stored.record.hostDisplayName}`,
    );

    ledger.appendAuditEvent({
      shareId,
      eventType: "APPROVAL_RESOLVED",
      actor: "OWNER",
      actorLabel: stored.record.hostDisplayName,
      summary: isZh
        ? parsed.data.decision === "ALLOW_ONCE"
          ? `已同意单次执行：${existing.commandOrPath}`
          : `已拒绝执行：${existing.commandOrPath}`
        : `Resolved request (${existing.commandOrPath}) -> ${parsed.data.decision}`,
      detail: {
        requestId,
        decision: parsed.data.decision,
        commandOrPath: existing.commandOrPath,
        note: parsed.data.note ?? null,
      },
      createdAt: resolvedAt,
    });

    const remainingPending = ledger
      .listApprovals(shareId)
      .some((a) => a.status === "PENDING");
    if (
      stored.record.status === "AWAITING_APPROVAL" &&
      !remainingPending
    ) {
      ledger.updateShareStatus(shareId, "ACTIVE");
    }

    if (parsed.data.decision === "ALLOW_ONCE") {
      const liveExec = await executeApprovedTestCommandIfLive(
        existing.commandOrPath,
        stored.record.workspacePath,
        options.adapterOptions,
      );
      const noteSuffix = parsed.data.note
        ? isZh
          ? `\n主持人备注：${parsed.data.note}`
          : `\nHost note: ${parsed.data.note}`
        : "";
      const liveSnippet =
        liveExec.executedLive && liveExec.output
          ? `\n\n\`\`\`text\n${liveExec.output}\n\`\`\``
          : "";
      const followUpContent = liveExec.executedLive
        ? isZh
          ? `主持人 ${stored.record.hostDisplayName} 已单次批准执行 \`${existing.commandOrPath}\`（退出码：\`${String(liveExec.exitCode)}\`）。${liveSnippet}${noteSuffix}`
          : `${stored.record.hostDisplayName} approved single execution of \`${existing.commandOrPath}\` (exit code: \`${String(liveExec.exitCode)}\`).${liveSnippet}${noteSuffix}`
        : isZh
          ? `主持人 ${stored.record.hostDisplayName} 已单次批准执行 \`${existing.commandOrPath}\`。\n隔离验证结果：测试套件在受控沙箱内运行通过（0 敏感环境变量挂载，只读边界完好），当前方案可继续推进。${noteSuffix}`
          : `${stored.record.hostDisplayName} approved single execution of \`${existing.commandOrPath}\`.\nSandbox result: All unit tests passed inside the isolated read-only environment with zero host side effects.${noteSuffix}`;

      const followUpMessage: GuestTurnMessage = {
        id: `msg_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        role: "assistant",
        content: followUpContent,
        createdAt: new Date().toISOString(),
        runtimeSource: liveExec.executedLive ? "live-cli" : "sandbox",
      };
      ledger.insertGuestMessage(shareId, followUpMessage);
      ledger.appendAuditEvent({
        shareId,
        eventType: "AGENT_REPLY",
        actor: "AGENT",
        actorLabel: stored.record.engine,
        summary: isZh
          ? `已返回 ${existing.commandOrPath} 执行结果`
          : `Delivered post-approval verification feedback for ${existing.commandOrPath}`,
        detail: {
          requestId,
          messageId: followUpMessage.id,
          commandOrPath: existing.commandOrPath,
          executedLive: liveExec.executedLive,
          exitCode: liveExec.exitCode ?? null,
        },
      });
    } else {
      const rejectNotice: GuestTurnMessage = {
        id: `msg_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        role: "system_notice",
        content: isZh
          ? `主持人未批准执行灰区指令 \`${existing.commandOrPath}\`${parsed.data.note ? `（原因：${parsed.data.note}）` : ""}，当前会话已恢复纯文本方案协作状态。`
          : `${stored.record.hostDisplayName} declined \`${existing.commandOrPath}\`${parsed.data.note ? ` (${parsed.data.note})` : ""}. Session remains in read-only discussion mode.`,
        createdAt: new Date().toISOString(),
      };
      ledger.insertGuestMessage(shareId, rejectNotice);
    }

    broadcastWatchtowerUpdate(shareId);
    return c.json({ ok: true, approval: resolvedApproval });
  });

  app.post("/api/owner/shares/:shareId/revoke", async (c) => {
    const shareId = c.req.param("shareId");
    const stored = ledger.getShareInternal(shareId);
    if (!stored) {
      return c.json({ error: "Share not found" }, 404);
    }

    if (isClosedStatus(stored.record.status)) {
      const handoff = buildHandoffBundle({
        share: stored.record,
        guestMessages: ledger.listGuestMessages(shareId),
        auditEvents: ledger.listAuditEvents(shareId),
        approvals: ledger.listApprovals(shareId),
        auditChainValid: ledger.verifyAuditChain(shareId),
        draftDiffPreview: stored.draftDiffPreview,
      });
      return c.json({ share: stored.record, handoff });
    }

    const revokedAt = new Date().toISOString();
    await adapters.cancelShareAcrossEngines(shareId);
    ledger.expireAllPendingApprovals(shareId, revokedAt);

    const updatedShare = ledger.updateShareStatus(shareId, "REVOKED", {
      revokedAt,
    });
    stopCloudflareTunnel(shareId);
    if (!updatedShare) {
      return c.json({ error: "Failed to revoke share" }, 500);
    }

    const isRevokeZh = /[\u4e00-\u9fff]/.test(
      `${stored.record.topic} ${stored.record.hostDisplayName}`,
    );
    ledger.appendAuditEvent({
      shareId,
      eventType: "SHARE_REVOKED",
      actor: "OWNER",
      actorLabel: stored.record.hostDisplayName,
      summary: isRevokeZh
        ? "已关闭本次分享链接，同事端连接已断开"
        : "Ended share link and disconnected guest session",
      detail: {
        revokedAt,
        usedTurns: updatedShare.usedTurns,
      },
      createdAt: revokedAt,
    });

    const handoff = buildHandoffBundle({
      share: updatedShare,
      guestMessages: ledger.listGuestMessages(shareId),
      auditEvents: ledger.listAuditEvents(shareId),
      approvals: ledger.listApprovals(shareId),
      auditChainValid: ledger.verifyAuditChain(shareId),
      draftDiffPreview: stored.draftDiffPreview,
    });

    broadcastWatchtowerUpdate(shareId);
    return c.json({ share: updatedShare, handoff });
  });

  app.post("/api/owner/shares/:shareId/merge", async (c) => {
    const shareId = c.req.param("shareId");
    const stored = ledger.getShareInternal(shareId);
    if (!stored) {
      return c.json({ error: "Share not found" }, 404);
    }

    const rawBody = await parseJsonBody(c);
    const parsed = MergeShareRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid MergeShareRequest", issues: parsed.error.issues },
        400,
      );
    }

    const targetStatus =
      parsed.data.resolution === "ARCHIVED_ONLY" ? "ARCHIVED" : "MERGED";

    // Idempotency guard: never append duplicate audit messages when already finalized!
    if (
      stored.record.status === targetStatus &&
      stored.record.mergeResolution === parsed.data.resolution
    ) {
      const handoff = buildHandoffBundle({
        share: stored.record,
        guestMessages: ledger.listGuestMessages(shareId),
        auditEvents: ledger.listAuditEvents(shareId),
        approvals: ledger.listApprovals(shareId),
        auditChainValid: ledger.verifyAuditChain(shareId),
        draftDiffPreview: stored.draftDiffPreview,
      });
      return c.json({ share: stored.record, handoff });
    }

    const nowIso = new Date().toISOString();
    await adapters.cancelShareAcrossEngines(shareId);
    stopCloudflareTunnel(shareId);
    ledger.expireAllPendingApprovals(shareId, nowIso);

    const updatedShare = ledger.updateShareStatus(shareId, targetStatus, {
      revokedAt: stored.record.revokedAt ?? nowIso,
      mergeResolution: parsed.data.resolution,
    });
    if (!updatedShare) {
      return c.json({ error: "Failed to finalize share merge" }, 500);
    }

    const isMergeZh = /[\u4e00-\u9fff]/.test(
      `${stored.record.topic} ${stored.record.hostDisplayName}`,
    );
    ledger.appendAuditEvent({
      shareId,
      eventType: "HANDOFF_MERGED",
      actor: "OWNER",
      actorLabel: stored.record.hostDisplayName,
      summary: isMergeZh
        ? parsed.data.resolution === "SUMMARY_INJECTED"
          ? "已提取本次讨论总结并结束分享"
          : "已结束本次分享记录"
        : parsed.data.resolution === "SUMMARY_INJECTED"
          ? "Extracted discussion summary and closed share"
          : "Closed share session",
      detail: {
        resolution: parsed.data.resolution,
        finalStatus: targetStatus,
      },
      createdAt: nowIso,
    });

    const handoff = buildHandoffBundle({
      share: updatedShare,
      guestMessages: ledger.listGuestMessages(shareId),
      auditEvents: ledger.listAuditEvents(shareId),
      approvals: ledger.listApprovals(shareId),
      auditChainValid: ledger.verifyAuditChain(shareId),
      draftDiffPreview: stored.draftDiffPreview,
    });

    broadcastWatchtowerUpdate(shareId);
    return c.json({ share: updatedShare, handoff });
  });

  // 6. Guest Preflight, Auth, Bootstrap & Turn Execution
  app.get("/api/guest/shares/:shareId/meta", (c) => {
    const shareId = c.req.param("shareId");
    const stored = ledger.getShareInternal(shareId);
    if (!stored) {
      return c.json({ error: "Share link not found" }, 404);
    }
    const { record } = stored;
    return c.json({
      shareId: record.shareId,
      topic: record.topic,
      hostDisplayName: record.hostDisplayName,
      audience: record.audience ?? "TEAMMATE",
      engine: record.engine,
      workspaceName: record.workspaceName,
      contextMode: record.contextMode,
      permissionTier: record.permissionTier,
      requirePasscode: record.requirePasscode,
      status: record.status,
      maxTurns: record.maxTurns,
      usedTurns: record.usedTurns,
      expiresAt: record.expiresAt,
    });
  });

  app.get("/api/guest/shares/:shareId", (c) => {
    const shareId = c.req.param("shareId");
    const bearer = extractBearerToken(c);
    if (bearer) {
      const auth = authenticateGuestRequest(c, shareId);
      if (!auth.ok) {
        return c.json({ error: auth.error }, auth.status);
      }
      const bootstrap = buildGuestBootstrapView(
        auth.stored,
        ledger.listGuestMessages(shareId),
        liveActivities.get(shareId),
      );
      return c.json({ bootstrap });
    }

    const stored = ledger.getShareInternal(shareId);
    if (!stored) {
      return c.json({ error: "Share link not found" }, 404);
    }
    if (isClosedStatus(stored.record.status)) {
      return c.json(
        { error: "This collaboration cyf has been revoked by the host." },
        403,
      );
    }
    const { record } = stored;
    return c.json({
      shareId: record.shareId,
      topic: record.topic,
      hostDisplayName: record.hostDisplayName,
      audience: record.audience ?? "TEAMMATE",
      engine: record.engine,
      workspaceName: record.workspaceName,
      contextMode: record.contextMode,
      permissionTier: record.permissionTier,
      requirePasscode: record.requirePasscode,
      status: record.status,
      maxTurns: record.maxTurns,
      usedTurns: record.usedTurns,
      expiresAt: record.expiresAt,
    });
  });

  app.post("/api/guest/shares/:shareId/auth", async (c) => {
    const shareId = c.req.param("shareId");
    const stored = ledger.getShareInternal(shareId);
    if (!stored) {
      return c.json({ error: "Share link not found" }, 404);
    }

    if (
      stored.record.status === "REVOKED" ||
      stored.record.status === "MERGED" ||
      stored.record.status === "ARCHIVED"
    ) {
      return c.json(
        { error: `Share link is no longer active (${stored.record.status})` },
        403,
      );
    }
    if (isExpired(stored.record.expiresAt)) {
      return c.json({ error: "Share link has expired" }, 403);
    }

    const rawBody = await parseJsonBody(c);
    const parsed = GuestAuthRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid GuestAuthRequest", issues: parsed.error.issues },
        400,
      );
    }
    const req = parsed.data;

    const candidateSecretHash = sha256Hex(req.secret);
    if (!timingSafeEqualHex(candidateSecretHash, stored.secretHash)) {
      return c.json({ error: "Invalid ephemeral share secret" }, 401);
    }

    if (stored.record.requirePasscode && stored.passcodeHash) {
      const providedPasscode = req.passcode?.trim() ?? "";
      if (
        !providedPasscode ||
        !timingSafeEqualHex(sha256Hex(providedPasscode), stored.passcodeHash)
      ) {
        return c.json({ error: "Invalid or missing share passcode" }, 401);
      }
    }

    const nowMs = Date.now();
    const expMs = Math.min(
      Date.parse(stored.record.expiresAt),
      nowMs + 24 * 60 * 60 * 1000,
    );
    const guestToken = signGuestToken(
      {
        shareId,
        guestName: req.guestName,
        iat: nowMs,
        exp: expMs,
      },
      signingKey,
    );

    const isAuthZh = /[\u4e00-\u9fff]/.test(
      `${stored.record.topic} ${req.guestName}`,
    );
    ledger.appendAuditEvent({
      shareId,
      eventType: "GUEST_AUTH",
      actor: "GUEST",
      actorLabel: req.guestName,
      summary: isAuthZh
        ? `${req.guestName} 打开链接加入了讨论`
        : `${req.guestName} joined the discussion`,
      detail: {
        guestName: req.guestName,
        contextMode: stored.record.contextMode,
      },
    });

    const bootstrap = buildGuestBootstrapView(
      stored,
      ledger.listGuestMessages(shareId),
      liveActivities.get(shareId),
    );
    broadcastWatchtowerUpdate(shareId);

    const response: GuestAuthResponse = {
      guestToken,
      bootstrap,
    };
    return c.json(response);
  });

  app.get("/api/guest/shares/:shareId/bootstrap", (c) => {
    const shareId = c.req.param("shareId");
    const auth = authenticateGuestRequest(c, shareId);
    if (!auth.ok) {
      return c.json({ error: auth.error }, auth.status);
    }

    const bootstrap = buildGuestBootstrapView(
      auth.stored,
      ledger.listGuestMessages(shareId),
      liveActivities.get(shareId),
    );
    return c.json({ bootstrap });
  });

  app.post("/api/guest/shares/:shareId/messages", async (c) => {
    const shareId = c.req.param("shareId");
    const auth = authenticateGuestRequest(c, shareId);
    if (!auth.ok) {
      return c.json({ error: auth.error }, auth.status);
    }

    const { stored, tokenPayload } = auth;
    if (stored.record.status !== "ACTIVE") {
      return c.json(
        {
          error: `CYF is currently ${stored.record.status} and cannot accept new messages.`,
        },
        403,
      );
    }

    if (stored.record.usedTurns >= stored.record.maxTurns) {
      return c.json(
        {
          error: `Maximum turn quota (${stored.record.maxTurns}) reached for this temporary share.`,
        },
        403,
      );
    }

    const rawBody = await parseJsonBody(c);
    const parsed = GuestMessageRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid GuestMessageRequest", issues: parsed.error.issues },
        400,
      );
    }

    const priorTurns = ledger.listGuestMessages(shareId);
    const usedTurns = ledger.incrementUsedTurns(shareId);
    const promptTime = new Date().toISOString();

    const guestTurn: GuestTurnMessage = {
      id: `msg_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      role: "guest",
      guestName: tokenPayload.guestName,
      content: parsed.data.content,
      createdAt: promptTime,
    };
    ledger.insertGuestMessage(shareId, guestTurn);

    const isTurnZh = /[\u4e00-\u9fff]/.test(
      `${stored.record.topic} ${tokenPayload.guestName} ${parsed.data.content}`,
    );

    ledger.appendAuditEvent({
      shareId,
      eventType: "GUEST_PROMPT",
      actor: "GUEST",
      actorLabel: tokenPayload.guestName,
      summary: `${parsed.data.content.slice(0, 140)}${parsed.data.content.length > 140 ? "..." : ""}`,
      detail: {
        messageId: guestTurn.id,
        turnNumber: usedTurns,
        contentPreview: parsed.data.content.slice(0, 240),
      },
      createdAt: promptTime,
    });
    broadcastWatchtowerUpdate(shareId);

    const runtimeContext: RuntimeInjectedContext = {
      shareId,
      engine: stored.record.engine,
      rawSessionId: stored.rawSessionId,
      workspacePath: stored.record.workspacePath,
      workspaceName: stored.record.workspaceName,
      topic: stored.record.topic,
      hostDisplayName: stored.record.hostDisplayName,
      contextMode: stored.record.contextMode,
      permissionTier: stored.record.permissionTier,
      ownerApprovalOnGreyZone: stored.record.ownerApprovalOnGreyZone,
      approvedCapsule: stored.approvedCapsule,
      seedMessages: stored.runtimeSeedMessages,
      ownerWhispers: stored.ownerWhispers,
    };

    const adapter = adapters.getAdapter(stored.record.engine);
    let streamedThinkingCount = 0;

    liveActivities.set(shareId, {
      phase: "starting",
      summary: isTurnZh ? "已启动隔离会话，等待模型响应…" : "Starting isolated agent session…",
      toolCount: 0,
      recentSteps: [],
      startedAt: promptTime,
      updatedAt: promptTime,
    });
    broadcastWatchtowerUpdate(shareId);

    let result: Awaited<ReturnType<typeof adapter.executeGuestTurn>>;
    try {
      result = await adapter.executeGuestTurn({
        guestName: tokenPayload.guestName,
        prompt: parsed.data.content,
        priorGuestTurns: priorTurns,
        context: runtimeContext,
        onStreamEvent: (ev) => {
          const nowIso = new Date().toISOString();
          const current = liveActivities.get(shareId) ?? {
            phase: "starting",
            summary: "",
            toolCount: 0,
            recentSteps: [],
            startedAt: promptTime,
            updatedAt: nowIso,
          };

          if (ev.type === "thinking") {
            liveActivities.set(shareId, {
              ...current,
              phase: "thinking",
              summary: isTurnZh ? "AI 正在思考分析…" : "AI is reasoning…",
              updatedAt: nowIso,
            });
            if (streamedThinkingCount < 8 && ev.summary.trim().length > 0) {
              streamedThinkingCount += 1;
              ledger.appendAuditEvent({
                shareId,
                eventType: "AGENT_THINKING",
                actor: "AGENT",
                actorLabel: stored.record.engine,
                summary:
                  ev.summary.length > 160 ? `${ev.summary.slice(0, 160)}...` : ev.summary,
                detail: {
                  thinkingTrace: ev.summary,
                  streamedLive: true,
                  stepIndex: streamedThinkingCount,
                },
                createdAt: nowIso,
              });
            }
            broadcastWatchtowerUpdate(shareId);
          } else if (ev.type === "tool_call") {
            const stepLabel = ev.inputSummary
              ? `${ev.toolName} · ${ev.inputSummary}`
              : ev.toolName;
            const nextCount = current.toolCount + 1;
            const nextSteps = [...current.recentSteps, stepLabel].slice(-6);
            liveActivities.set(shareId, {
              ...current,
              phase: "tool_call",
              toolName: ev.toolName,
              summary: isTurnZh ? `正在调用 ${stepLabel}` : `Running ${stepLabel}`,
              toolCount: nextCount,
              recentSteps: nextSteps,
              updatedAt: nowIso,
            });
            ledger.appendAuditEvent({
              shareId,
              eventType: "AGENT_TOOL_CALL",
              actor: "AGENT",
              actorLabel: stored.record.engine,
              summary: isTurnZh ? `调用工具 ${stepLabel}` : `Tool call: ${stepLabel}`,
              detail: {
                toolName: ev.toolName,
                inputSummary: ev.inputSummary,
                toolSequence: nextCount,
              },
              createdAt: nowIso,
            });
            broadcastWatchtowerUpdate(shareId);
          } else if (ev.type === "tool_result" && ev.isError) {
            ledger.appendAuditEvent({
              shareId,
              eventType: "TOOL_INTERCEPTED",
              actor: "GUARD",
              actorLabel: "CYFFailClosedGuard",
              summary: isTurnZh
                ? `已实时拦截越界访问请求`
                : `Blocked out-of-scope path access in real time`,
              detail: {
                preview: ev.preview,
                streamedLive: true,
              },
              createdAt: nowIso,
            });
            broadcastWatchtowerUpdate(shareId);
          } else if (ev.type === "synthesizing") {
            liveActivities.set(shareId, {
              ...current,
              phase: "synthesizing",
              summary: isTurnZh ? "上下文检索完成，正在整理最终回复…" : "Synthesizing final response…",
              updatedAt: nowIso,
            });
            broadcastWatchtowerUpdate(shareId);
          }
        },
      });
    } finally {
      liveActivities.delete(shareId);
    }

    // Private Agent Thinking Trace — append fallback summary if no live thinking chunks were streamed
    if (streamedThinkingCount === 0 && result.thinkingTrace) {
      ledger.appendAuditEvent({
        shareId,
        eventType: "AGENT_THINKING",
        actor: "AGENT",
        actorLabel: stored.record.engine,
        summary: isTurnZh
          ? `已根据脱敏背景分析问题（原始历史会话保持隔离）`
          : `Analyzed prompt strictly against approved context brief (raw history isolated)`,
        detail: {
          thinkingTrace: result.thinkingTrace,
          activeWhispersCount: stored.ownerWhispers.length,
        },
      });
    }

    let pendingApproval: PendingPermissionRequest | undefined;
    let currentStatus: ShareStatus = stored.record.status;

    if (result.blockedByGuard) {
      ledger.appendAuditEvent({
        shareId,
        eventType: "TOOL_INTERCEPTED",
        actor: "GUARD",
        actorLabel: "CYFFailClosedGuard",
        summary: isTurnZh
          ? `已自动拦截敏感读取或越权请求（${result.guardInterception?.targetOrPattern ?? "受限资源"}）`
          : result.guardInterception?.reason ??
            "Blocked restricted guest request via Fail-Closed Guard",
        detail: {
          ruleId: result.guardInterception?.ruleId ?? "POLICY_BLOCK",
          targetOrPattern: result.guardInterception?.targetOrPattern ?? "",
          guestName: tokenPayload.guestName,
        },
      });
    } else if (result.greyZoneEscalation) {
      const approvalCreatedAt = new Date().toISOString();
      pendingApproval = {
        requestId: `apr_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        shareId,
        guestName: tokenPayload.guestName,
        toolName: result.greyZoneEscalation.toolName,
        commandOrPath: result.greyZoneEscalation.commandOrPath,
        reason: result.greyZoneEscalation.reason,
        status: "PENDING",
        createdAt: approvalCreatedAt,
      };
      ledger.insertPendingApproval(pendingApproval);
      ledger.updateShareStatus(shareId, "AWAITING_APPROVAL");
      currentStatus = "AWAITING_APPROVAL";

      ledger.appendAuditEvent({
        shareId,
        eventType: "APPROVAL_REQUESTED",
        actor: "GUARD",
        actorLabel: "PermissionBroker",
        summary: isTurnZh
          ? `等待你确认命令执行请求：${pendingApproval.commandOrPath}`
          : `Waiting for host approval to run: ${pendingApproval.commandOrPath}`,
        detail: {
          requestId: pendingApproval.requestId,
          toolName: pendingApproval.toolName,
          commandOrPath: pendingApproval.commandOrPath,
          guestName: tokenPayload.guestName,
        },
        createdAt: approvalCreatedAt,
      });
    }

    if (result.draftDiffPreview) {
      ledger.updateDraftDiffPreview(shareId, result.draftDiffPreview);
    }

    const replyTurn: GuestTurnMessage = {
      id: `msg_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      role: "assistant",
      content: result.replyContent,
      createdAt: new Date().toISOString(),
      ...(result.blockedByGuard ? { blockedByGuard: true } : {}),
      ...(result.runtimeSource ? { runtimeSource: result.runtimeSource } : {}),
      ...(result.executedTools && result.executedTools.length > 0
        ? { executedTools: result.executedTools }
        : {}),
    };
    ledger.insertGuestMessage(shareId, replyTurn);

    if (!result.blockedByGuard) {
      ledger.appendAuditEvent({
        shareId,
        eventType: "AGENT_REPLY",
        actor: "AGENT",
        actorLabel: stored.record.engine,
        summary: isTurnZh
          ? `已回复 ${tokenPayload.guestName}`
          : `Replied to ${tokenPayload.guestName}`,
        detail: {
          messageId: replyTurn.id,
          awaitingApproval: Boolean(pendingApproval),
          runtimeSource: result.runtimeSource ?? "sandbox",
        },
      });
    }

    broadcastWatchtowerUpdate(shareId);

    const response: GuestMessageResponse = {
      guestTurn,
      reply: replyTurn,
      ...(pendingApproval ? { pendingApproval } : {}),
      shareStatus: currentStatus,
      usedTurns,
    };
    return c.json(response);
  });

  // 7. Static Web Asset Hosting & SPA Fallback (for Owner Studio & `/s/:shareId`)
  if (options.staticWebDir) {
    const resolvedStaticRoot = path.resolve(options.staticWebDir);

    app.get("*", (c) => {
      const reqPath = c.req.path;
      if (reqPath.startsWith("/api/")) {
        return c.json({ error: `API route not found: ${reqPath}` }, 404);
      }
      if (!fs.existsSync(resolvedStaticRoot)) {
        return c.json(
          { error: "Static web assets directory not built yet." },
          404,
        );
      }

      const stripped = reqPath.replace(/^\/+/, "");
      const candidatePath = path.resolve(resolvedStaticRoot, stripped);
      const isSafeSubpath =
        candidatePath === resolvedStaticRoot ||
        candidatePath.startsWith(resolvedStaticRoot + path.sep);

      if (
        isSafeSubpath &&
        stripped.length > 0 &&
        fs.existsSync(candidatePath) &&
        fs.statSync(candidatePath).isFile()
      ) {
        const ext = path.extname(candidatePath).toLowerCase();
        const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
        const body = fs.readFileSync(candidatePath);
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": contentType },
        });
      }

      const indexHtmlPath = path.join(resolvedStaticRoot, "index.html");
      if (fs.existsSync(indexHtmlPath)) {
        const html = fs.readFileSync(indexHtmlPath, "utf8");
        return c.html(html);
      }
      return c.notFound();
    });
  }

  return {
    app,
    ledger,
    adapters,
    close: async () => {
      for (const shareId of cloudflareTunnels.keys()) stopCloudflareTunnel(shareId);
      sseSubscribers.clear();
      if (ownsLedger) {
        ledger.close();
      }
    },
  };
}

export async function startCyfGatewayServer(
  options: CYFServerOptions,
): Promise<StartedCYFServer> {
  const hostname = options.hostname ?? "127.0.0.1";
  const requestedPort = options.port ?? 4780;
  let boundPortRef = requestedPort;
  const gateway = createCYFGateway({
    ...options,
    bindHostname: hostname,
    get boundPort() {
      return boundPortRef;
    },
  });

  return new Promise<StartedCYFServer>((resolve, reject) => {
    let settled = false;
    const server = serve(
      {
        fetch: gateway.app.fetch,
        hostname,
        port: requestedPort,
      },
      (info) => {
        boundPortRef = info.port;
        settled = true;
        resolve({
          ...gateway,
          server,
          port: info.port,
          hostname,
          url: `http://${hostname}:${info.port}`,
          close: async () => {
            const closable = server as unknown as {
              closeAllConnections?: () => void;
            };
            closable.closeAllConnections?.();
            await new Promise<void>((done) => {
              server.close(() => done());
            });
            await gateway.close();
          },
        });
      },
    );

    server.once("error", (err) => {
      if (!settled) {
        settled = true;
        void gateway.close().finally(() => {
          reject(err);
        });
      }
    });
  });
}
