import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isPidAlive,
  probeGatewayHealth,
  readDaemonState,
  runCli,
  stopDaemonIfRunning,
} from "../src/index.js";

const stateDirs: string[] = [];

function createTempStateDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyf-cli-daemon-test-"));
  stateDirs.push(dir);
  return dir;
}

function captureIo() {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  return {
    stdoutLines,
    stderrLines,
    io: {
      stdout: (l: string) => stdoutLines.push(l),
      stderr: (l: string) => stderrLines.push(l),
    },
  };
}

afterEach(async () => {
  while (stateDirs.length > 0) {
    const dir = stateDirs.pop();
    if (dir) {
      await stopDaemonIfRunning(dir);
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore Windows transient file lock on immediate log cleanup
      }
    }
  }
});

describe("cyfsh CLI — Background Daemon Lifecycle (start / status / logs / restart / stop)", () => {
  it("starts detached background daemon with port=0, releases immediately, supports idempotent start, status, logs, restart, and graceful stop", async () => {
    const stateDir = createTempStateDir();

    // 0. Initial status when not running
    const initCap = captureIo();
    expect(
      await runCli(["status", "--state-dir", stateDir], undefined, initCap.io),
    ).toBe(0);
    expect(initCap.stdoutLines.join("\n")).toContain("STOPPED");

    // 1. Background `cyf start --port 0` must spawn detached process, verify /api/health, and return 0 quickly
    const startCap = captureIo();
    const startCode = await runCli(
      ["start", "--port", "0", "--state-dir", stateDir],
      undefined,
      startCap.io,
    );
    expect(startCode).toBe(0);
    expect(startCap.stdoutLines.join("\n")).toContain("started in background");

    const firstState = readDaemonState(stateDir);
    expect(firstState).not.toBeNull();
    expect(firstState!.port).toBeGreaterThan(0);
    expect(isPidAlive(firstState!.pid)).toBe(true);
    expect((await probeGatewayHealth(firstState!.probeUrl)).healthy).toBe(true);

    // 2. Second `cyf start` is idempotent (does NOT fail with EADDRINUSE or spawn duplicate)
    const secondStartCap = captureIo();
    expect(
      await runCli(["start", "--state-dir", stateDir], undefined, secondStartCap.io),
    ).toBe(0);
    expect(secondStartCap.stdoutLines.join("\n")).toContain("already running in background");
    expect(readDaemonState(stateDir)?.pid).toBe(firstState!.pid);

    // 3. `cyf status` and `cyf status --json`
    const statusCap = captureIo();
    expect(
      await runCli(["status", "--state-dir", stateDir], undefined, statusCap.io),
    ).toBe(0);
    expect(statusCap.stdoutLines.join("\n")).toContain("RUNNING");
    expect(statusCap.stdoutLines.join("\n")).toContain(String(firstState!.pid));

    const jsonStatusCap = captureIo();
    expect(
      await runCli(
        ["status", "--json", "--state-dir", stateDir],
        undefined,
        jsonStatusCap.io,
      ),
    ).toBe(0);
    const parsedStatus = JSON.parse(jsonStatusCap.stdoutLines.join("\n")) as {
      running: boolean;
      pid: number;
      port: number;
    };
    expect(parsedStatus.running).toBe(true);
    expect(parsedStatus.pid).toBe(firstState!.pid);
    expect(parsedStatus.port).toBe(firstState!.port);

    // 4. `cyf logs` reads background daemon log lines
    const logsCap = captureIo();
    expect(
      await runCli(["logs", "-n", "10", "--state-dir", stateDir], undefined, logsCap.io),
    ).toBe(0);
    expect(logsCap.stdoutLines.join("\n")).toContain("CYF Daemon");

    // 5. Unauthorized shutdown attempt without token must be rejected with 401
    const unauthRes = await fetch(`${firstState!.probeUrl}/api/owner/daemon/shutdown`, {
      method: "POST",
    });
    expect(unauthRes.status).toBe(401);
    expect(isPidAlive(firstState!.pid)).toBe(true);

    // 6. `cyf restart` stops old PID and launches a fresh background daemon
    const restartCap = captureIo();
    expect(
      await runCli(
        ["restart", "--port", "0", "--state-dir", stateDir],
        undefined,
        restartCap.io,
      ),
    ).toBe(0);
    const restartedState = readDaemonState(stateDir);
    expect(restartedState).not.toBeNull();
    expect(restartedState!.pid).not.toBe(firstState!.pid);
    expect(isPidAlive(firstState!.pid)).toBe(false);
    expect(isPidAlive(restartedState!.pid)).toBe(true);

    // 7. `cyf stop` cleanly shuts down the background daemon and removes state file
    const stopCap = captureIo();
    expect(
      await runCli(["stop", "--state-dir", stateDir], undefined, stopCap.io),
    ).toBe(0);
    expect(stopCap.stdoutLines.join("\n")).toContain("stopped");
    expect(isPidAlive(restartedState!.pid)).toBe(false);
    expect(readDaemonState(stateDir)).toBeNull();

    // 8. Stopping again when already stopped is a clean no-op
    const stopAgainCap = captureIo();
    expect(
      await runCli(["stop", "--state-dir", stateDir], undefined, stopAgainCap.io),
    ).toBe(0);
    expect(stopAgainCap.stdoutLines.join("\n")).toContain("not running");
  }, 25_000);
});
