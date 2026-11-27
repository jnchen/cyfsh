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
import {
  startCyfGatewayServer,
  type SessionDiscoveryPort,
} from "@cyfsh/gateway";
import {
  BuiltinFallbackDiscovery,
  resolveDiscoveryService,
} from "./discovery-bridge.js";

export const CLI_VERSION = "0.2.0";

export { BuiltinFallbackDiscovery, resolveDiscoveryService };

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
  io.stdout("  npx cyfsh [start] [--port 4780] [--host 127.0.0.1] [--db <path>] [--static-dir <dir>]");
  io.stdout("  cyf start [--port 4780] [--host 127.0.0.1] [--db <path>] [--static-dir <dir>]");
  io.stdout("  cyf ls [--engine <claude-code|codex|opencode|dsh|codebuddy>] [--query <text>]");
  io.stdout("  cyf doctor");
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
    const cliState = st.binaryInstalled ? "INSTALLED" : "MISSING";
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

  const implicitStart = firstArg === undefined || firstArg.startsWith("--");
  const command = implicitStart ? "start" : firstArg;

  const discovery = customDiscovery ?? (await resolveDiscoveryService());

  if (command === "doctor") {
    return runDoctorCommand(discovery, io);
  }

  if (command === "ls" || command === "list") {
    return runListSessionsCommand(discovery, argv.slice(1), io);
  }

  if (command === "start") {
    const rest = implicitStart ? argv : argv.slice(1);
    const rawPort = readFlagValue(rest, "--port") ?? process.env["CYF_PORT"] ?? "4780";
    const port = Number.parseInt(rawPort, 10);
    if (Number.isNaN(port) || port < 0 || port > 65535) {
      io.stderr(`Invalid --port value: ${rawPort}`);
      return 1;
    }
    const hostname =
      readFlagValue(rest, "--host") ?? process.env["CYF_HOST"] ?? "127.0.0.1";
    const dbPath =
      readFlagValue(rest, "--db") ??
      process.env["CYF_DB_PATH"] ??
      path.join(os.homedir(), ".cyf", "cyf-audit.db");
    const staticWebDir =
      readFlagValue(rest, "--static-dir") ?? detectDefaultStaticWebDir();

    const started = await startCyfGatewayServer({
      discovery,
      port,
      hostname,
      dbPath,
      staticWebDir,
    });

    io.stdout(`CYF (Chat Yourself) Zero-Trust Collaboration Gateway v${CLI_VERSION}`);
    io.stdout(`  Owner Studio & API : ${started.url}`);
    io.stdout(`  SQLite Audit Ledger: ${dbPath}`);
    if (staticWebDir) {
      io.stdout(`  Static Web Assets  : ${staticWebDir}`);
    }

    const shutdown = async () => {
      io.stdout("\nShutting down CYF Gateway...");
      await started.close();
      process.exit(0);
    };
    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
    return 0;
  }

  io.stderr(`Unknown command "${command}". Run "cyf --help" for usage.`);
  return 1;
}
