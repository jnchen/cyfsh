#!/usr/bin/env node
const origEmitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const msg = typeof warning === "string" ? warning : warning?.message ?? "";
  if (msg.includes("SQLite is an experimental feature")) {
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (origEmitWarning as (...args: any[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const { runCli } = await import("./index.js");

const exitCode = await runCli(process.argv.slice(2));
if (exitCode !== 0) {
  process.exitCode = exitCode;
}
