#!/usr/bin/env node
import { execFileSync, execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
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

function syncWorkspaceMetadata(targetVersion, githubRepository) {
  const manifests = [
    ["", path.join(rootDir, "package.json")],
    ["apps/web", path.join(rootDir, "apps", "web", "package.json")],
    ...PUBLISH_ORDER.map((dir) => [
      `packages/${dir}`,
      path.join(rootDir, "packages", dir, "package.json"),
    ]),
  ];

  let updated = false;
  for (const [subDir, manifestPath] of manifests) {
    const pkg = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    let dirty = false;

    if (targetVersion && pkg.version !== targetVersion) {
      pkg.version = targetVersion;
      dirty = true;
    }

    if (githubRepository && subDir.startsWith("packages/")) {
      const expectedUrl = `git+https://github.com/${githubRepository}.git`;
      if (pkg.repository?.url !== expectedUrl || pkg.repository?.directory !== subDir) {
        pkg.repository = {
          type: "git",
          url: expectedUrl,
          directory: subDir,
        };
        dirty = true;
      }
    }

    if (dirty) {
      fs.writeFileSync(manifestPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
      updated = true;
    }
  }

  if (updated && targetVersion) {
    process.stdout.write(`[cyfsh-release] Synced workspace package versions -> ${targetVersion}\n`);
  }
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
    const rawReadme = fs.readFileSync(rootReadme, "utf8");
    const npmReadme = rawReadme
      .replace(
        /\(\.\/docs\/assets\//g,
        "(https://raw.githubusercontent.com/jnchen/cyfsh/main/docs/assets/",
      )
      .replace(
        /\(\.\/(README\.en\.md|CONTRIBUTING\.md|LICENSE|docs\/[^)]+)\)/g,
        "(https://github.com/jnchen/cyfsh/blob/main/$1)",
      );
    fs.writeFileSync(path.join(rootDir, "packages", "cli", "README.md"), npmReadme, "utf8");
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

function createEphemeralNpmrcIfNeeded() {
  if (process.env.NPM_CONFIG_USERCONFIG) {
    return undefined;
  }
  const token = (process.env.NPM_TOKEN || process.env.NODE_AUTH_TOKEN || "").trim();
  if (!token) {
    return undefined;
  }
  const tempPath = path.join(
    os.tmpdir(),
    `cyfsh-npmrc-${process.pid}-${crypto.randomBytes(6).toString("hex")}`,
  );
  fs.writeFileSync(
    tempPath,
    `registry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken=${token}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  return tempPath;
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const keepStaged = args.includes("--keep-staged");
  const distTag = readArgValue(args, "--tag") ?? process.env.NPM_DIST_TAG ?? "latest";
  const otp = readArgValue(args, "--otp") ?? process.env.NPM_OTP;
  const useProvenance = !dryRun && process.env.NPM_PROVENANCE === "true";
  const githubRepository = process.env.GITHUB_REPOSITORY?.trim();

  const targetVersion = resolveTargetVersion(args);
  if (targetVersion) {
    validateSemver(targetVersion);
  }
  if (targetVersion || githubRepository) {
    syncWorkspaceMetadata(targetVersion, githubRepository);
  }

  if (
    targetVersion ||
    !fs.existsSync(path.join(rootDir, "apps", "web", "dist", "index.html")) ||
    !fs.existsSync(path.join(rootDir, "packages", "cli", "dist", "bin.js"))
  ) {
    process.stdout.write("[cyfsh-release] Building workspace packages & Web Studio...\n");
    execSync("pnpm build", { cwd: rootDir, stdio: "inherit" });
  }

  const tempNpmrcPath = !dryRun ? createEphemeralNpmrcIfNeeded() : undefined;

  try {
    stageReleaseAssets();

    const publishEnv = { ...process.env };
    if (tempNpmrcPath) {
      publishEnv.NPM_CONFIG_USERCONFIG = tempNpmrcPath;
    }

    for (const dir of PUBLISH_ORDER) {
      const pkgDir = path.join(rootDir, "packages", dir);
      const pkg = JSON.parse(
        fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"),
      );

      if (!dryRun && isAlreadyPublished(pkg.name, pkg.version)) {
        process.stdout.write(
          `[cyfsh-release] SKIP ${pkg.name}@${pkg.version} (already published on npm)\n`,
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
      if (otp) {
        publishFlags.push("--otp", otp);
      }

      process.stdout.write(
        `\n[cyfsh-release] ${dryRun ? "DRY-RUN" : "PUBLISHING"} ${pkg.name}@${pkg.version} (tag: ${distTag})...\n`,
      );
      execSync(`pnpm ${publishFlags.join(" ")}`, {
        cwd: pkgDir,
        stdio: "inherit",
        env: publishEnv,
      });
    }

    process.stdout.write(
      `\n[cyfsh-release] Completed ${dryRun ? "dry-run verification" : "npm publication"} for all ${PUBLISH_ORDER.length} packages (@cyfsh/* + cyfsh).\n`,
    );
  } finally {
    if (tempNpmrcPath) {
      fs.rmSync(tempNpmrcPath, { force: true });
    }
    if (!keepStaged) {
      cleanupStagedAssets();
    }
  }
}

main();
