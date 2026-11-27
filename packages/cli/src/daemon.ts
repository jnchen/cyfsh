import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionDiscoveryPort } from "@cyfsh/gateway";

export interface DaemonStateRecord {
  pid: number;
  port: number;
  hostname: string;
  url: string;
  probeUrl: string;
  publicBaseUrl?: string;
  dbPath: string;
  staticWebDir?: string;
  logPath: string;
  startedAt: string;
  version: string;
  controlToken: string;
}

export interface DaemonCliStreams {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const MAX_LOG_BYTES = 5 * 1024 * 1024;

export function resolveProbeHost(hostname: string): string {
  const trimmed = hostname.trim();
  if (trimmed === "0.0.0.0" || trimmed === "") {
    return "127.0.0.1";
  }
  if (trimmed === "::" || trimmed === "[::]") {
    return "[::1]";
  }
  return trimmed.includes(":") && !trimmed.startsWith("[")
    ? `[${trimmed}]`
    : trimmed;
}

export function buildDisplayUrl(hostname: string, port: number): string {
  const displayHost =
    hostname.trim() === "0.0.0.0" ? "127.0.0.1" : hostname.trim();
  const formattedHost =
    displayHost.includes(":") && !displayHost.startsWith("[")
      ? `[${displayHost}]`
      : displayHost;
  return `http://${formattedHost}:${port}`;
}

const VIRTUAL_NIC_NAME_RE =
  /(?:wsl|hyper-v|vethernet|docker|br-|veth|vmware|vmnet|vbox|virtualbox|utun|tun|tap|loopback|clash|mihomo|sing-box)/i;

export function detectPrimaryLanShareUrl(port: number): string | null {
  if (!port || port <= 0) return null;
  const primaryLan: string[] = [];
  const sdWanTailscale: string[] = [];
  const fallbackOther: string[] = [];

  try {
    const nets = os.networkInterfaces();
    for (const [nicName, entries] of Object.entries(nets)) {
      if (!entries) continue;
      const isVirtualNic = VIRTUAL_NIC_NAME_RE.test(nicName);
      for (const net of entries) {
        if (net.internal || net.family !== "IPv4") continue;
        const ip = net.address.trim();
        if (
          ip.startsWith("127.") ||
          ip.startsWith("169.254.") ||
          ip.startsWith("198.18.") ||
          ip.startsWith("198.19.")
        ) {
          continue;
        }
        const url = `http://${ip}:${port}`;
        const m172 = /^172\.(\d{1,3})\./.exec(ip);
        const isPrivate =
          (ip.startsWith("192.168.") && ip !== "192.168.56.1") ||
          ip.startsWith("10.") ||
          (m172?.[1] ? Number(m172[1]) >= 16 && Number(m172[1]) <= 31 : false);
        const m100 = /^100\.(\d{1,3})\./.exec(ip);
        const isTailscale = m100?.[1]
          ? Number(m100[1]) >= 64 && Number(m100[1]) <= 127
          : false;

        if (!isVirtualNic && isPrivate) {
          primaryLan.push(url);
        } else if (isTailscale) {
          sdWanTailscale.push(url);
        } else if (!isVirtualNic) {
          fallbackOther.push(url);
        }
      }
    }
  } catch {
    // Best-effort NIC inspection
  }

  return primaryLan[0] ?? sdWanTailscale[0] ?? fallbackOther[0] ?? null;
}

export function resolveCyfStateDir(explicitStateDir?: string): string {
  if (explicitStateDir && explicitStateDir.trim().length > 0) {
    return path.resolve(explicitStateDir.trim());
  }
  const envHome = process.env["CYF_HOME"]?.trim();
  if (envHome) {
    return path.resolve(envHome);
  }
  return path.join(os.homedir(), ".cyf");
}

export function getDaemonStateFilePath(stateDir: string): string {
  return path.join(stateDir, "daemon.json");
}

export function getDaemonLogFilePath(stateDir: string): string {
  return path.join(stateDir, "cyf.log");
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export function readDaemonState(stateDir: string): DaemonStateRecord | null {
  const statePath = getDaemonStateFilePath(stateDir);
  try {
    if (!fs.existsSync(statePath)) {
      return null;
    }
    const raw = fs.readFileSync(statePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<DaemonStateRecord>;
    if (
      typeof parsed.pid !== "number" ||
      typeof parsed.port !== "number" ||
      typeof parsed.hostname !== "string" ||
      typeof parsed.url !== "string" ||
      typeof parsed.probeUrl !== "string" ||
      typeof parsed.dbPath !== "string" ||
      typeof parsed.logPath !== "string" ||
      typeof parsed.startedAt !== "string" ||
      typeof parsed.version !== "string" ||
      typeof parsed.controlToken !== "string"
    ) {
      return null;
    }
    return parsed as DaemonStateRecord;
  } catch {
    return null;
  }
}

export function writeDaemonState(
  stateDir: string,
  record: DaemonStateRecord,
): void {
  fs.mkdirSync(stateDir, { recursive: true });
  const statePath = getDaemonStateFilePath(stateDir);
  const tmpPath = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(record, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, statePath);
}

export function removeDaemonStateIfMatchesPid(
  stateDir: string,
  expectedPid?: number,
): void {
  const statePath = getDaemonStateFilePath(stateDir);
  try {
    if (!fs.existsSync(statePath)) {
      return;
    }
    if (expectedPid !== undefined) {
      const current = readDaemonState(stateDir);
      if (current && current.pid !== expectedPid) {
        return;
      }
    }
    fs.rmSync(statePath, { force: true });
  } catch {
    // Best-effort cleanup
  }
}

function rotateLogIfLarge(logPath: string): void {
  try {
    if (!fs.existsSync(logPath)) {
      return;
    }
    const stat = fs.statSync(logPath);
    if (stat.size >= MAX_LOG_BYTES) {
      const rotated = `${logPath}.1`;
      fs.rmSync(rotated, { force: true });
      fs.renameSync(logPath, rotated);
    }
  } catch {
    // Ignore rotation errors
  }
}

function httpJsonRequest(params: {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const timeoutMs = params.timeoutMs ?? 1200;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: number, body: Record<string, unknown> | null) => {
      if (!settled) {
        settled = true;
        resolve({ status, body });
      }
    };

    try {
      const target = new URL(params.url);
      const req = http.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          method: params.method,
          agent: false,
          headers: {
            Connection: "close",
            ...(params.headers ?? {}),
          },
          timeout: timeoutMs,
        },
        (res) => {
          let raw = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            if (raw.length < 65_536) {
              raw += chunk;
            }
          });
          res.on("end", () => {
            try {
              const parsed: unknown = JSON.parse(raw);
              finish(
                res.statusCode ?? 0,
                typeof parsed === "object" && parsed !== null
                  ? (parsed as Record<string, unknown>)
                  : null,
              );
            } catch {
              finish(res.statusCode ?? 0, null);
            }
          });
        },
      );

      req.on("timeout", () => {
        req.destroy();
        finish(0, null);
      });
      req.on("error", () => {
        finish(0, null);
      });
      req.end();
    } catch {
      finish(0, null);
    }
  });
}

export async function probeGatewayHealth(
  probeUrl: string,
  timeoutMs = 1000,
): Promise<{ healthy: boolean; version?: string; pid?: number }> {
  const { status, body } = await httpJsonRequest({
    method: "GET",
    url: `${probeUrl}/api/health`,
    timeoutMs,
  });
  if (status === 200 && body && body["ok"] === true) {
    return {
      healthy: true,
      ...(typeof body["version"] === "string" ? { version: body["version"] } : {}),
      ...(typeof body["pid"] === "number" ? { pid: body["pid"] } : {}),
    };
  }
  return { healthy: false };
}

async function fetchShareStats(
  probeUrl: string,
): Promise<{ active: number; total: number } | null> {
  const { status, body } = await httpJsonRequest({
    method: "GET",
    url: `${probeUrl}/api/owner/shares`,
    timeoutMs: 1200,
  });
  if (status !== 200 || !body || !Array.isArray(body["shares"])) {
    return null;
  }
  const shares = body["shares"] as Array<Record<string, unknown>>;
  const active = shares.filter(
    (s) => s["status"] === "ACTIVE" || s["status"] === "AWAITING_APPROVAL",
  ).length;
  return { active, total: shares.length };
}

export function formatUptime(startedAtIso: string): string {
  const startMs = Date.parse(startedAtIso);
  if (Number.isNaN(startMs)) {
    return "unknown";
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
  if (diffSec < 60) {
    return `${diffSec}s`;
  }
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) {
    return `${mins}m ${secs}s`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return `${hours}h ${remMins}m`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readLastLines(filePath: string, lineCount: number): string[] {
  try {
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const stat = fs.statSync(filePath);
    if (stat.size === 0) {
      return [];
    }
    const readSize = Math.min(stat.size, 131_072);
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(readSize);
      fs.readSync(fd, buf, 0, readSize, stat.size - readSize);
      const lines = buf
        .toString("utf8")
        .split(/\r?\n/)
        .filter((l, idx, arr) => !(idx === arr.length - 1 && l === ""));
      return lines.slice(-Math.max(1, lineCount));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}

function resolveWorkerEntryScript(): { execArgs: string[] } {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const distBin = path.join(thisDir, "bin.js");
  if (fs.existsSync(distBin)) {
    return { execArgs: [distBin] };
  }
  const siblingDistBin = path.resolve(thisDir, "../dist/bin.js");
  if (fs.existsSync(siblingDistBin)) {
    return { execArgs: [siblingDistBin] };
  }
  const srcBin = path.join(thisDir, "bin.ts");
  return { execArgs: ["--import", "tsx", srcBin] };
}

export interface StartDaemonOptions {
  port: number;
  hostname: string;
  publicBaseUrl?: string;
  dbPath: string;
  staticWebDir?: string;
  stateDir: string;
  version: string;
}

export async function startDaemonBackground(
  options: StartDaemonOptions,
  io: DaemonCliStreams,
): Promise<number> {
  const existing = readDaemonState(options.stateDir);
  if (existing && isPidAlive(existing.pid)) {
    const health = await probeGatewayHealth(existing.probeUrl);
    if (health.healthy) {
      const existingLanUrl =
        existing.hostname === "0.0.0.0" || existing.hostname === "::"
          ? detectPrimaryLanShareUrl(existing.port)
          : null;
      io.stdout(`● CYF v${health.version ?? existing.version} is already running in background (PID ${existing.pid})`);
      io.stdout(`  Web Studio : ${existing.url}`);
      if (existingLanUrl) {
        io.stdout(`  LAN Share  : ${existingLanUrl}`);
      }
      if (existing.publicBaseUrl) {
        io.stdout(`  Public URL : ${existing.publicBaseUrl}`);
      }
      io.stdout(`  Log File   : ${existing.logPath}`);
      io.stdout(`  Manage     : cyf status | cyf logs | cyf restart | cyf stop`);
      return 0;
    }
  }
  if (existing) {
    removeDaemonStateIfMatchesPid(options.stateDir, existing.pid);
  }

  fs.mkdirSync(options.stateDir, { recursive: true });
  const logPath = getDaemonLogFilePath(options.stateDir);
  rotateLogIfLarge(logPath);

  const controlToken = randomBytes(24).toString("hex");
  const { execArgs } = resolveWorkerEntryScript();

  const workerCliArgs: string[] = [
    "--no-warnings=ExperimentalWarning",
    ...execArgs,
    "__daemon_worker__",
    "--port",
    String(options.port),
    "--host",
    options.hostname,
    "--db",
    options.dbPath,
    "--state-dir",
    options.stateDir,
    "--control-token",
    controlToken,
  ];
  if (options.staticWebDir) {
    workerCliArgs.push("--static-dir", options.staticWebDir);
  }
  if (options.publicBaseUrl) {
    workerCliArgs.push("--public-url", options.publicBaseUrl);
  }

  const logFd = fs.openSync(logPath, "a");
  let childExitedCode: number | null = null;

  const child = spawn(process.execPath, workerCliArgs, {
    cwd: process.cwd(),
    detached: true,
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
    env: {
      ...process.env,
      CYF_HOME: options.stateDir,
    },
  });

  fs.closeSync(logFd);

  child.on("exit", (code) => {
    childExitedCode = code ?? 1;
  });
  child.unref();

  const childPid = child.pid;
  if (!childPid) {
    io.stderr("Failed to spawn CYF background daemon process.");
    return 1;
  }

  const deadline = Date.now() + 8500;
  while (Date.now() < deadline) {
    if (childExitedCode !== null) {
      break;
    }
    const state = readDaemonState(options.stateDir);
    if (state && state.pid === childPid) {
      const health = await probeGatewayHealth(state.probeUrl, 800);
      if (health.healthy) {
        const lanUrl =
          state.hostname === "0.0.0.0" || state.hostname === "::"
            ? detectPrimaryLanShareUrl(state.port)
            : null;
        io.stdout(`✓ CYF v${options.version} started in background (PID ${state.pid})`);
        io.stdout(`  Web Studio : ${state.url}`);
        if (lanUrl) {
          io.stdout(`  LAN Share  : ${lanUrl}`);
        }
        if (state.publicBaseUrl) {
          io.stdout(`  Public URL : ${state.publicBaseUrl}`);
        }
        io.stdout(`  Log File   : ${state.logPath}`);
        io.stdout(`  Manage     : cyf status | cyf logs | cyf restart | cyf stop`);
        return 0;
      }
    }
    await sleep(90);
  }

  const tailLines = readLastLines(logPath, 12);
  io.stderr(
    `CYF background daemon failed to start${childExitedCode !== null ? ` (exit code ${childExitedCode})` : " (startup timed out)"}.`,
  );
  if (tailLines.length > 0) {
    io.stderr("Recent daemon log output:");
    for (const line of tailLines) {
      io.stderr(`  ${line}`);
    }
  }
  return 1;
}

export interface RunDaemonWorkerOptions extends StartDaemonOptions {
  controlToken: string;
  discovery: SessionDiscoveryPort;
}

export async function runDaemonWorker(
  options: RunDaemonWorkerOptions,
  io: DaemonCliStreams,
): Promise<number> {
  const startedAt = new Date().toISOString();
  const logPath = getDaemonLogFilePath(options.stateDir);

  let shuttingDown = false;
  let closeServerFn: (() => Promise<void>) | null = null;

  const performGracefulShutdown = async (reason: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    io.stdout(`[${new Date().toISOString()}] [CYF Daemon] Stopping (${reason})...`);
    removeDaemonStateIfMatchesPid(options.stateDir, process.pid);
    try {
      if (closeServerFn) {
        await closeServerFn();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      io.stderr(`[${new Date().toISOString()}] [CYF Daemon] Close warning: ${msg}`);
    }
    io.stdout(`[${new Date().toISOString()}] [CYF Daemon] Stopped cleanly.`);
    process.exit(0);
  };

  try {
    const { startCyfGatewayServer } = await import("@cyfsh/gateway");
    const started = await startCyfGatewayServer({
      discovery: options.discovery,
      port: options.port,
      hostname: options.hostname,
      publicBaseUrl: options.publicBaseUrl,
      dbPath: options.dbPath,
      staticWebDir: options.staticWebDir,
      daemonControl: {
        token: options.controlToken,
        onShutdown: () => {
          void performGracefulShutdown("cyf stop command");
        },
      },
    });

    closeServerFn = started.close;

    const probeHost = resolveProbeHost(started.hostname);
    const probeUrl = `http://${probeHost}:${started.port}`;
    const displayUrl = buildDisplayUrl(started.hostname, started.port);

    const record: DaemonStateRecord = {
      pid: process.pid,
      port: started.port,
      hostname: started.hostname,
      url: displayUrl,
      probeUrl,
      ...(options.publicBaseUrl ? { publicBaseUrl: options.publicBaseUrl } : {}),
      dbPath: options.dbPath,
      ...(options.staticWebDir ? { staticWebDir: options.staticWebDir } : {}),
      logPath,
      startedAt,
      version: options.version,
      controlToken: options.controlToken,
    };
    writeDaemonState(options.stateDir, record);

    io.stdout(
      `[${startedAt}] [CYF Daemon v${options.version}] Listening on ${started.url} (PID ${process.pid}, db=${options.dbPath})`,
    );

    process.once("SIGINT", () => void performGracefulShutdown("SIGINT"));
    process.once("SIGTERM", () => void performGracefulShutdown("SIGTERM"));

    // Keep background worker event loop anchored until explicit shutdown
    await new Promise<void>(() => undefined);
    return 0;
  } catch (err) {
    removeDaemonStateIfMatchesPid(options.stateDir, process.pid);
    const code = (err as NodeJS.ErrnoException).code;
    const msg = err instanceof Error ? err.message : String(err);
    if (code === "EADDRINUSE") {
      io.stderr(
        `[${new Date().toISOString()}] Port ${options.port} on ${options.hostname} is already in use. Try "cyf start --port ${options.port + 1}".`,
      );
    } else {
      io.stderr(`[${new Date().toISOString()}] Failed to start CYF daemon: ${msg}`);
    }
    return 1;
  }
}

export async function runStatusCommand(
  stateDir: string,
  jsonOutput: boolean,
  io: DaemonCliStreams,
): Promise<number> {
  const state = readDaemonState(stateDir);
  const logPath = getDaemonLogFilePath(stateDir);

  if (!state || !isPidAlive(state.pid)) {
    if (state) {
      removeDaemonStateIfMatchesPid(stateDir, state.pid);
    }
    if (jsonOutput) {
      io.stdout(JSON.stringify({ running: false, stateDir, logPath }));
    } else {
      io.stdout("○ CYF Status : STOPPED");
      io.stdout(`  Start with : cyf start`);
      if (fs.existsSync(logPath)) {
        io.stdout(`  Last Log   : ${logPath}`);
      }
    }
    return 0;
  }

  const [health, shareStats] = await Promise.all([
    probeGatewayHealth(state.probeUrl, 1200),
    fetchShareStats(state.probeUrl),
  ]);

  if (!health.healthy) {
    if (jsonOutput) {
      io.stdout(
        JSON.stringify({
          running: false,
          unresponsivePid: state.pid,
          url: state.url,
          logPath: state.logPath,
        }),
      );
    } else {
      io.stdout(`! CYF Status : UNRESPONSIVE (PID ${state.pid})`);
      io.stdout(`  Endpoint   : ${state.url}`);
      io.stdout(`  Recover    : cyf restart`);
    }
    return 1;
  }

  const uptime = formatUptime(state.startedAt);
  const lanUrl =
    state.hostname === "0.0.0.0" || state.hostname === "::"
      ? detectPrimaryLanShareUrl(state.port)
      : null;
  if (jsonOutput) {
    io.stdout(
      JSON.stringify({
        running: true,
        pid: state.pid,
        version: health.version ?? state.version,
        uptime,
        startedAt: state.startedAt,
        url: state.url,
        ...(lanUrl ? { lanUrl } : {}),
        ...(state.publicBaseUrl ? { publicBaseUrl: state.publicBaseUrl } : {}),
        hostname: state.hostname,
        port: state.port,
        activeShares: shareStats?.active ?? 0,
        totalShares: shareStats?.total ?? 0,
        dbPath: state.dbPath,
        logPath: state.logPath,
      }),
    );
    return 0;
  }

  io.stdout(`● CYF Status : RUNNING (v${health.version ?? state.version})`);
  io.stdout(`  PID        : ${state.pid} (uptime ${uptime})`);
  io.stdout(`  Web Studio : ${state.url}`);
  if (lanUrl) {
    io.stdout(`  LAN Share  : ${lanUrl}`);
  }
  if (state.publicBaseUrl) {
    io.stdout(`  Public URL : ${state.publicBaseUrl}`);
  }
  if (shareStats) {
    io.stdout(
      `  Shares     : ${shareStats.active} active / ${shareStats.total} total`,
    );
  }
  io.stdout(`  Audit DB   : ${state.dbPath}`);
  io.stdout(`  Log File   : ${state.logPath}`);
  return 0;
}

export async function stopDaemonIfRunning(
  stateDir: string,
): Promise<{ wasRunning: boolean; stoppedPid?: number }> {
  const state = readDaemonState(stateDir);
  if (!state) {
    return { wasRunning: false };
  }

  if (!isPidAlive(state.pid)) {
    removeDaemonStateIfMatchesPid(stateDir, state.pid);
    return { wasRunning: false };
  }

  // 1. Trigger authenticated graceful HTTP shutdown (closes SQLite WAL & active shares cleanly on Windows & Unix)
  await httpJsonRequest({
    method: "POST",
    url: `${state.probeUrl}/api/owner/daemon/shutdown`,
    headers: {
      "X-CYF-Daemon-Token": state.controlToken,
    },
    timeoutMs: 1500,
  });

  const gracefulDeadline = Date.now() + 2800;
  while (Date.now() < gracefulDeadline) {
    if (!isPidAlive(state.pid)) {
      removeDaemonStateIfMatchesPid(stateDir, state.pid);
      return { wasRunning: true, stoppedPid: state.pid };
    }
    await sleep(70);
  }

  // 2. Fallback OS signal termination if process is still alive
  try {
    process.kill(state.pid, "SIGTERM");
  } catch {
    // Ignore if already exited
  }

  const killDeadline = Date.now() + 1500;
  while (Date.now() < killDeadline) {
    if (!isPidAlive(state.pid)) {
      break;
    }
    await sleep(70);
  }

  if (isPidAlive(state.pid)) {
    try {
      process.kill(state.pid, "SIGKILL");
    } catch {
      // Ignore
    }
  }

  removeDaemonStateIfMatchesPid(stateDir, state.pid);
  return { wasRunning: true, stoppedPid: state.pid };
}

export async function runStopCommand(
  stateDir: string,
  io: DaemonCliStreams,
): Promise<number> {
  const res = await stopDaemonIfRunning(stateDir);
  if (!res.wasRunning) {
    io.stdout("CYF background service is not running.");
    return 0;
  }
  io.stdout(`✓ CYF background service stopped (PID ${res.stoppedPid}).`);
  return 0;
}

export async function runLogsCommand(
  stateDir: string,
  lineCount: number,
  follow: boolean,
  io: DaemonCliStreams,
): Promise<number> {
  const logPath = getDaemonLogFilePath(stateDir);
  if (!fs.existsSync(logPath)) {
    io.stdout(`No daemon log file found yet at ${logPath}. Run "cyf start" first.`);
    return 0;
  }

  const initialLines = readLastLines(logPath, lineCount);
  for (const line of initialLines) {
    io.stdout(line);
  }

  if (!follow) {
    return 0;
  }

  let offset = fs.statSync(logPath).size;
  await new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      try {
        if (!fs.existsSync(logPath)) {
          return;
        }
        const stat = fs.statSync(logPath);
        if (stat.size < offset) {
          offset = 0;
        }
        if (stat.size > offset) {
          const len = stat.size - offset;
          const fd = fs.openSync(logPath, "r");
          try {
            const buf = Buffer.allocUnsafe(len);
            fs.readSync(fd, buf, 0, len, offset);
            offset = stat.size;
            const chunk = buf.toString("utf8");
            for (const line of chunk.split(/\r?\n/)) {
              if (line.length > 0) {
                io.stdout(line);
              }
            }
          } finally {
            fs.closeSync(fd);
          }
        }
      } catch {
        // Ignore transient read error
      }
    }, 350);

    const stopFollow = () => {
      clearInterval(timer);
      resolve();
    };
    process.once("SIGINT", stopFollow);
    process.once("SIGTERM", stopFollow);
  });

  return 0;
}
