import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AgentEngineIdSchema, type AgentEngineId } from "@cyfsh/protocol";
import {
  startCyfGatewayServer,
  type SessionDiscoveryPort,
} from "@cyfsh/gateway";
import {
  BuiltinFallbackDiscovery,
  resolveDiscoveryService,
} from "./discovery-bridge.js";

export const CLI_VERSION = "0.1.0";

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
    path.resolve(thisDir, "../web-dist"),
    path.resolve(process.cwd(), "apps/web/dist"),
    path.resolve(thisDir, "../../../apps/web/dist"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "index.html"))) {
      return candidate;
    }
  }
  return undefined;
}

function printHelp(io: CliIoStreams): void {
  io.stdout(`CYF (Chat Yourself · cyf.sh) CLI v${CLI_VERSION} — Zero-Trust Ephemeral Collaboration Gateway`);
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

export async function runDoctorCommand(
  discovery: SessionDiscoveryPort,
  io: CliIoStreams = defaultIo,
): Promise<number> {
  const statuses = await discovery.getEngineHealth();
  io.stdout(`CYF Engine Health Check (v${CLI_VERSION})`);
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

  const sessions = await discovery.listSessions({
    ...(engineFilter ? { engine: engineFilter } : {}),
    ...(query ? { query } : {}),
  });

  io.stdout(`Discovered Local Coding Agent Sessions (${sessions.length})`);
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
