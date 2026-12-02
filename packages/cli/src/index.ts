import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AGENT_ENGINE_CATALOG,
  AgentEngineIdSchema,
  type AgentEngineId,
  type DiscoveryScanProgress,
} from "@cyfsh/protocol";
import type { SessionDiscoveryPort } from "@cyfsh/gateway";
import {
  buildDisplayUrl,
  getDaemonLogFilePath,
  getDaemonStateFilePath,
  isPidAlive,
  probeGatewayHealth,
  readDaemonState,
  resolveCyfStateDir,
  runDaemonWorker,
  runLogsCommand,
  runStatusCommand,
  runStopCommand,
  startDaemonBackground,
  stopDaemonIfRunning,
  type DaemonStateRecord,
} from "./daemon.js";
import {
  BuiltinFallbackDiscovery,
  resolveDiscoveryService,
} from "./discovery-bridge.js";

export const CLI_VERSION = "0.3.7";

export {
  BuiltinFallbackDiscovery,
  getDaemonLogFilePath,
  getDaemonStateFilePath,
  isPidAlive,
  probeGatewayHealth,
  readDaemonState,
  resolveCyfStateDir,
  resolveDiscoveryService,
  stopDaemonIfRunning,
  type DaemonStateRecord,
};

export interface CliIoStreams {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const defaultIo: CliIoStreams = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

function padCell(text: string, width: number): string {
  if (text.length >= width) {
    return `${text.slice(0, Math.max(1, width - 1))}…`;
  }
  return text.padEnd(width, " ");
}

function detectDefaultStaticWebDir(): string | undefined {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), "apps/web/dist"),
    path.resolve(thisDir, "../../../apps/web/dist"),
    path.resolve(thisDir, "../web-dist"),
  ];
  let bestDir: string | undefined;
  let bestMtime = -1;
  for (const candidate of candidates) {
    const indexHtml = path.join(candidate, "index.html");
    try {
      const stat = fs.statSync(indexHtml);
      if (stat.isFile() && stat.mtimeMs > bestMtime) {
        bestMtime = stat.mtimeMs;
        bestDir = candidate;
      }
    } catch {
      // Candidate does not exist
    }
  }
  return bestDir;
}

function printHelp(io: CliIoStreams): void {
  io.stdout(`CYF v${CLI_VERSION} — Chat Yourself: stop playing human middleman with your AI`);
  io.stdout("");
  io.stdout("Usage:");
  io.stdout("  npx cyfsh [start] [--port 4780] [--host 0.0.0.0] [--public-url <url>]    Start CYF in background");
  io.stdout("  cyf start [--port 4780] [--host 0.0.0.0] [--public-url <url>] [-f]       Start background or foreground service");
  io.stdout("  cyf status [--json]                                       Show running status, PID, URL & active shares");
  io.stdout("  cyf stop                                                  Gracefully stop the background CYF service");
  io.stdout("  cyf restart [--port 4780] [--host 0.0.0.0]                Restart the background CYF service");
  io.stdout("  cyf logs [-n 40] [-f|--follow]                            View or tail background daemon logs");
  io.stdout("  cyf ls [--engine <id>] [--query <text>]                   List discovered local Coding Agent sessions");
  io.stdout("  cyf doctor                                                Inspect installed Agent CLIs & session storage");
  io.stdout("");
}

function readFlagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  const prefixed = args.find((a) => a.startsWith(`${flag}=`));
  if (prefixed) {
    return prefixed.slice(flag.length + 1);
  }
  return undefined;
}

function hasBooleanFlag(args: readonly string[], ...flags: string[]): boolean {
  return args.some((a) => flags.includes(a));
}

function createTerminalProgressBar(): {
  onProgress: (p: DiscoveryScanProgress) => void;
  clear: () => void;
} {
  const isTty = Boolean(process.stderr.isTTY);
  if (!isTty) {
    return {
      onProgress: () => undefined,
      clear: () => undefined,
    };
  }

  let hasPrinted = false;
  return {
    onProgress(p) {
      const width = 20;
      const clamped = Math.max(0, Math.min(100, p.percent));
      const filled = Math.round((clamped / 100) * width);
      const bar = `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`;
      const engLabel = p.currentEngine
        ? AGENT_ENGINE_CATALOG[p.currentEngine]?.displayName ?? p.currentEngine
        : "Indexing";
      const countText =
        p.totalItems > 0 ? `${p.scannedItems}/${p.totalItems} items` : "preparing";
      process.stderr.write(
        `\r\x1b[K  [${bar}] ${String(clamped).padStart(3, " ")}% · ${engLabel} (${countText} · ${p.discoveredSessions} sessions · ${p.elapsedMs}ms)`,
      );
      hasPrinted = true;
    },
    clear() {
      if (hasPrinted) {
        process.stderr.write("\r\x1b[K");
        hasPrinted = false;
      }
    },
  };
}

export async function runDoctorCommand(
  discovery: SessionDiscoveryPort,
  io: CliIoStreams = defaultIo,
): Promise<number> {
  const useTtyBar = io === defaultIo;
  const bar = useTtyBar ? createTerminalProgressBar() : null;
  let elapsedNote = "";

  let statuses;
  try {
    if (discovery.scanOverview) {
      const overview = await discovery.scanOverview({
        onProgress: bar ? (p) => bar.onProgress(p) : undefined,
      });
      statuses = overview.engines;
      elapsedNote = ` (${overview.elapsedMs}ms${overview.fromCache ? ", cached" : ""})`;
    } else {
      statuses = await discovery.getEngineHealth();
    }
  } finally {
    bar?.clear();
  }

  io.stdout(`CYF Engine Health Check (v${CLI_VERSION})${elapsedNote}`);
  io.stdout("-".repeat(94));
  io.stdout(
    `${padCell("ENGINE", 14)} ${padCell("DISPLAY NAME", 24)} ${padCell("CLI BINARY", 14)} ${padCell("STORAGE", 12)} ${padCell("SESSIONS", 10)} ROOT`,
  );
  io.stdout("-".repeat(94));

  for (const st of statuses) {
    const cliState = st.binaryInstalled
      ? st.binaryPath?.toLowerCase().startsWith("wsl:")
        ? "INSTALLED(WSL)"
        : "INSTALLED"
      : "MISSING";
    const storageState = st.storageDetected ? "DETECTED" : "EMPTY";
    io.stdout(
      `${padCell(st.engine, 14)} ${padCell(st.displayName, 24)} ${padCell(cliState, 14)} ${padCell(storageState, 12)} ${padCell(String(st.discoveredSessionCount), 10)} ${st.storageRoot}`,
    );
  }
  io.stdout("-".repeat(94));
  return 0;
}

export async function runListSessionsCommand(
  discovery: SessionDiscoveryPort,
  args: readonly string[],
  io: CliIoStreams = defaultIo,
): Promise<number> {
  const rawEngine = readFlagValue(args, "--engine");
  const query = readFlagValue(args, "--query") ?? readFlagValue(args, "-q");

  let engineFilter: AgentEngineId | undefined;
  if (rawEngine) {
    const parsed = AgentEngineIdSchema.safeParse(rawEngine);
    if (!parsed.success) {
      io.stderr(`Unknown engine "${rawEngine}". Expected one of: claude-code, codex, opencode, dsh, codebuddy.`);
      return 1;
    }
    engineFilter = parsed.data;
  }

  const useTtyBar = io === defaultIo;
  const bar = useTtyBar ? createTerminalProgressBar() : null;
  const t0 = performance.now();
  let sessions;
  try {
    if (discovery.scanOverview && !engineFilter && !query) {
      const overview = await discovery.scanOverview({
        onProgress: bar ? (p) => bar.onProgress(p) : undefined,
      });
      sessions = overview.sessions;
    } else {
      if (discovery.scanOverview && bar) {
        await discovery.scanOverview({
          onProgress: (p) => bar.onProgress(p),
        });
      }
      sessions = await discovery.listSessions({
        ...(engineFilter ? { engine: engineFilter } : {}),
        ...(query ? { query } : {}),
      });
    }
  } finally {
    bar?.clear();
  }
  const elapsedMs = Math.max(1, Math.round(performance.now() - t0));

  io.stdout(`Discovered Local Coding Agent Sessions (${sessions.length} in ${elapsedMs}ms)`);
  io.stdout("-".repeat(100));
  io.stdout(
    `${padCell("SESSION ID", 26)} ${padCell("ENGINE", 13)} ${padCell("WORKSPACE", 18)} ${padCell("MSGS", 6)} TITLE`,
  );
  io.stdout("-".repeat(100));

  for (const s of sessions) {
    io.stdout(
      `${padCell(s.id, 26)} ${padCell(s.engine, 13)} ${padCell(s.workspaceName, 18)} ${padCell(String(s.messageCount), 6)} ${s.title}`,
    );
  }
  io.stdout("-".repeat(100));
  return 0;
}

function parseServerLaunchFlags(
  rest: readonly string[],
  stateDir: string,
  fallback?: Partial<{
    port: number;
    hostname: string;
    publicBaseUrl?: string;
    dbPath: string;
    staticWebDir?: string;
  }>,
): {
  ok: true;
  port: number;
  hostname: string;
  publicBaseUrl?: string;
  dbPath: string;
  staticWebDir?: string;
} | {
  ok: false;
  error: string;
} {
  const explicitPort = readFlagValue(rest, "--port");
  const rawPort =
    explicitPort ??
    process.env["CYF_PORT"] ??
    (fallback?.port !== undefined ? String(fallback.port) : "4780");
  const port = Number.parseInt(rawPort, 10);
  if (Number.isNaN(port) || port < 0 || port > 65535) {
    return { ok: false, error: `Invalid --port value: ${rawPort}` };
  }

  const isTestEnv =
    process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test";
  const hostname =
    readFlagValue(rest, "--host") ??
    process.env["CYF_HOST"] ??
    fallback?.hostname ??
    (isTestEnv ? "127.0.0.1" : "0.0.0.0");

  const rawPublicUrl =
    readFlagValue(rest, "--public-url") ??
    process.env["CYF_PUBLIC_URL"] ??
    fallback?.publicBaseUrl;
  const publicBaseUrl = rawPublicUrl ? rawPublicUrl.trim().replace(/\/+$/, "") : undefined;

  const dbPath =
    readFlagValue(rest, "--db") ??
    process.env["CYF_DB_PATH"] ??
    fallback?.dbPath ??
    path.join(stateDir, "cyf-audit.db");

  const staticWebDir =
    readFlagValue(rest, "--static-dir") ??
    fallback?.staticWebDir ??
    detectDefaultStaticWebDir();

  return {
    ok: true,
    port,
    hostname,
    ...(publicBaseUrl ? { publicBaseUrl } : {}),
    dbPath,
    staticWebDir,
  };
}

export async function runCli(
  argv: readonly string[],
  customDiscovery?: SessionDiscoveryPort,
  io: CliIoStreams = defaultIo,
): Promise<number> {
  const firstArg = argv[0];

  if (firstArg === "--help" || firstArg === "-h" || firstArg === "help") {
    printHelp(io);
    return 0;
  }
  if (firstArg === "--version" || firstArg === "-v" || firstArg === "version") {
    io.stdout(CLI_VERSION);
    return 0;
  }

  const implicitStart = firstArg === undefined || firstArg.startsWith("-");
  const command = implicitStart ? "start" : firstArg;
  const rest = implicitStart ? argv : argv.slice(1);
  const stateDir = resolveCyfStateDir(readFlagValue(rest, "--state-dir"));

  // Fast daemon lifecycle commands (do not need full session discovery cold-start!)
  if (command === "status") {
    const jsonOutput = hasBooleanFlag(rest, "--json");
    return runStatusCommand(stateDir, jsonOutput, io);
  }

  if (command === "stop") {
    return runStopCommand(stateDir, io);
  }

  if (command === "logs" || command === "log") {
    const rawLines = readFlagValue(rest, "--lines") ?? readFlagValue(rest, "-n") ?? "40";
    const lineCount = Math.max(1, Number.parseInt(rawLines, 10) || 40);
    const follow = hasBooleanFlag(rest, "--follow", "-f");
    return runLogsCommand(stateDir, lineCount, follow, io);
  }

  if (command === "restart") {
    const prevState = readDaemonState(stateDir);
    await stopDaemonIfRunning(stateDir);
    const flags = parseServerLaunchFlags(rest, stateDir, prevState ?? undefined);
    if (!flags.ok) {
      io.stderr(flags.error);
      return 1;
    }
    return startDaemonBackground(
      {
        ...flags,
        stateDir,
        version: CLI_VERSION,
      },
      io,
    );
  }

  if (command === "__daemon_worker__") {
    const controlToken = readFlagValue(rest, "--control-token") ?? "";
    if (!controlToken) {
      io.stderr("Missing --control-token for internal daemon worker.");
      return 1;
    }
    const flags = parseServerLaunchFlags(rest, stateDir);
    if (!flags.ok) {
      io.stderr(flags.error);
      return 1;
    }
    const discovery = customDiscovery ?? (await resolveDiscoveryService());
    return runDaemonWorker(
      {
        ...flags,
        stateDir,
        version: CLI_VERSION,
        controlToken,
        discovery,
      },
      io,
    );
  }

  if (command === "start") {
    const foreground = hasBooleanFlag(rest, "--foreground", "-f");
    const flags = parseServerLaunchFlags(rest, stateDir);
    if (!flags.ok) {
      io.stderr(flags.error);
      return 1;
    }

    if (!foreground) {
      return startDaemonBackground(
        {
          ...flags,
          stateDir,
          version: CLI_VERSION,
        },
        io,
      );
    }

    const discovery = customDiscovery ?? (await resolveDiscoveryService());
    try {
      const { startCyfGatewayServer } = await import("@cyfsh/gateway");
      const started = await startCyfGatewayServer({
        discovery,
        port: flags.port,
        hostname: flags.hostname,
        publicBaseUrl: flags.publicBaseUrl,
        dbPath: flags.dbPath,
        staticWebDir: flags.staticWebDir,
      });

      io.stdout(`CYF (Chat Yourself) Zero-Trust Collaboration Gateway v${CLI_VERSION} [foreground]`);
      io.stdout(`  Web Studio         : ${buildDisplayUrl(started.hostname, started.port)}`);
      io.stdout(`  SQLite Audit Ledger: ${flags.dbPath}`);
      if (flags.staticWebDir) {
        io.stdout(`  Static Web Assets  : ${flags.staticWebDir}`);
      }
      io.stdout(`  Press Ctrl+C to stop.`);

      const shutdown = async () => {
        io.stdout("\nShutting down CYF Gateway...");
        await started.close();
        process.exit(0);
      };
      process.once("SIGINT", () => void shutdown());
      process.once("SIGTERM", () => void shutdown());
      await new Promise<void>(() => undefined);
      return 0;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      io.stderr(`Failed to start CYF in foreground: ${msg}`);
      return 1;
    }
  }

  const discovery = customDiscovery ?? (await resolveDiscoveryService());

  if (command === "doctor") {
    return runDoctorCommand(discovery, io);
  }

  if (command === "ls" || command === "list") {
    return runListSessionsCommand(discovery, rest, io);
  }

  io.stderr(`Unknown command "${command}". Run "cyf --help" for usage.`);
  return 1;
}
