#!/usr/bin/env node
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliBin = path.join(rootDir, "packages", "cli", "dist", "bin.js");
const webIndex = path.join(rootDir, "apps", "web", "dist", "index.html");

if (!fs.existsSync(cliBin) || !fs.existsSync(webIndex)) {
  process.stdout.write("[CYF] First-time launch detected — building workspace packages & Web Studio...\n");
  execSync("pnpm build", { cwd: rootDir, stdio: "inherit" });
}

const extraArgs = process.argv.slice(2);
const hasSubcommand = extraArgs.length > 0 && !extraArgs[0].startsWith("-");
const finalArgs = hasSubcommand ? extraArgs : ["start", ...extraArgs];

const child = spawn(process.execPath, [cliBin, ...finalArgs], {
  cwd: rootDir,
  stdio: "inherit",
  env: process.env,
});

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
