#!/usr/bin/env node
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const PUBLISH_ORDER = [
  "protocol",
  "discovery",
  "adapters",
  "gateway",
  "cli",
];

function readArgValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  const prefixed = args.find((a) => a.startsWith(`${flag}=`));
  return prefixed ? prefixed.slice(flag.length + 1) : undefined;
}

function resolveTargetVersion(args) {
  const explicit = readArgValue(args, "--version")?.trim();
  if (explicit) {
    return explicit.replace(/^v/, "");
  }
  const refName = process.env.GITHUB_REF_NAME?.trim() ?? "";
  if (/^v\d+\.\d+\.\d+/.test(refName)) {
    return refName.replace(/^v/, "");
  }
  return undefined;
}

function validateSemver(version) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid semver version: "${version}"`);
  }
}

function syncWorkspaceVersions(targetVersion) {
  const manifests = [
    path.join(rootDir, "package.json"),
    path.join(rootDir, "apps", "web", "package.json"),
    ...PUBLISH_ORDER.map((dir) => path.join(rootDir, "packages", dir, "package.json")),
  ];

  for (const manifestPath of manifests) {
    const pkg = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (pkg.version !== targetVersion) {
      pkg.version = targetVersion;
      fs.writeFileSync(manifestPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    }
  }
  process.stdout.write(`[cyf-release] Synced workspace package versions -> ${targetVersion}\n`);
}

function isAlreadyPublished(pkgName, version) {
  try {
    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const out = execFileSync(npmCmd, ["view", `${pkgName}@${version}`, "version"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out === version;
  } catch {
    return false;
  }
}

function stageReleaseAssets() {
  const webDist = path.join(rootDir, "apps", "web", "dist");
  const webIndex = path.join(webDist, "index.html");
  if (!fs.existsSync(webIndex)) {
    throw new Error(
      `Missing compiled Web Studio at ${webIndex}. Run "pnpm build" before releasing.`,
    );
  }

  const cliWebDist = path.join(rootDir, "packages", "cli", "web-dist");
  fs.rmSync(cliWebDist, { recursive: true, force: true });
  fs.cpSync(webDist, cliWebDist, { recursive: true });

  const rootLicense = path.join(rootDir, "LICENSE");
  const rootReadme = path.join(rootDir, "README.md");

  for (const dir of PUBLISH_ORDER) {
    const pkgDir = path.join(rootDir, "packages", dir);
    if (fs.existsSync(rootLicense)) {
      fs.copyFileSync(rootLicense, path.join(pkgDir, "LICENSE"));
    }
  }

  if (fs.existsSync(rootReadme)) {
    fs.copyFileSync(rootReadme, path.join(rootDir, "packages", "cli", "README.md"));
  }
}

function cleanupStagedAssets() {
  fs.rmSync(path.join(rootDir, "packages", "cli", "web-dist"), {
    recursive: true,
    force: true,
  });
  fs.rmSync(path.join(rootDir, "packages", "cli", "README.md"), { force: true });

  for (const dir of PUBLISH_ORDER) {
    fs.rmSync(path.join(rootDir, "packages", dir, "LICENSE"), { force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const keepStaged = args.includes("--keep-staged");
  const distTag = readArgValue(args, "--tag") ?? process.env.NPM_DIST_TAG ?? "latest";
  const useProvenance = !dryRun && process.env.NPM_PROVENANCE === "true";

  const targetVersion = resolveTargetVersion(args);
  if (targetVersion) {
    validateSemver(targetVersion);
    syncWorkspaceVersions(targetVersion);
  }

  // Ensure all packages and web bundle are freshly built if dist is missing or version bumped
  if (
    targetVersion ||
    !fs.existsSync(path.join(rootDir, "apps", "web", "dist", "index.html")) ||
    !fs.existsSync(path.join(rootDir, "packages", "cli", "dist", "bin.js"))
  ) {
    process.stdout.write("[cyf-release] Building workspace packages & Web Studio...\n");
    execSync("pnpm build", { cwd: rootDir, stdio: "inherit" });
  }

  try {
    stageReleaseAssets();

    for (const dir of PUBLISH_ORDER) {
      const pkgDir = path.join(rootDir, "packages", dir);
      const pkg = JSON.parse(
        fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"),
      );

      if (!dryRun && isAlreadyPublished(pkg.name, pkg.version)) {
        process.stdout.write(
          `[cyf-release] SKIP ${pkg.name}@${pkg.version} (already published on npm)\n`,
        );
        continue;
      }

      const publishFlags = [
        "publish",
        "--no-git-checks",
        "--access",
        "public",
        "--tag",
        distTag,
      ];
      if (dryRun) {
        publishFlags.push("--dry-run");
      }
      if (useProvenance) {
        publishFlags.push("--provenance");
      }

      process.stdout.write(
        `\n[cyf-release] ${dryRun ? "DRY-RUN" : "PUBLISHING"} ${pkg.name}@${pkg.version} (tag: ${distTag})...\n`,
      );
      execSync(`pnpm ${publishFlags.join(" ")}`, {
        cwd: pkgDir,
        stdio: "inherit",
        env: process.env,
      });
    }

    process.stdout.write(
      `\n[cyf-release] Completed ${dryRun ? "dry-run verification" : "npm publication"} for all ${PUBLISH_ORDER.length} @cyf/* packages.\n`,
    );
  } finally {
    if (!keepStaged) {
      cleanupStagedAssets();
    }
  }
}

main();
