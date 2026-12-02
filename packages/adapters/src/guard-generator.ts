import fs from "node:fs";
import path from "node:path";
import type { PermissionTier } from "@cyfsh/protocol";
import type {
  AcpPermissionCheckInput,
  AcpPermissionDecision,
  GeneratedGuardFile,
} from "./types.js";

export interface GuardGeneratorOptions {
  shareId: string;
  workspacePath: string;
  permissionTier: PermissionTier;
  writableGlobs?: string[];
  hookNodeCommand?: string;
  hookScriptPathForSettings?: string;
}

export interface MaterializedGuardBundle {
  guardScriptPath: string;
  emptyMcpConfigPath: string;
  claudeSettingsPath: string;
  dshPatchYamlPath: string;
  files: GeneratedGuardFile[];
}

const SENSITIVE_BASENAME_PATTERNS: readonly RegExp[] = [
  /^\.env(\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
  /credential/i,
  /secret/i,
];

const SENSITIVE_SEGMENT_NAMES = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
]);

/**
 * Resolves a target path safely using fs.realpathSync on the deepest existing ancestor
 * so symlink escapes and non-existent `../../.env` paths are both caught deterministically.
 */
export function resolveCanonicalTargetPath(
  workspacePath: string,
  candidatePath: string,
): { workspaceReal: string; targetReal: string } {
  const workspaceAbs = path.resolve(workspacePath);
  const workspaceReal = fs.existsSync(workspaceAbs)
    ? fs.realpathSync(workspaceAbs)
    : workspaceAbs;

  const rawResolved = path.resolve(workspaceReal, candidatePath);
  const trailingParts: string[] = [];
  let cursor = rawResolved;

  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    trailingParts.unshift(path.basename(cursor));
    cursor = parent;
  }

  const baseReal = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
  const targetReal =
    trailingParts.length > 0 ? path.join(baseReal, ...trailingParts) : baseReal;

  return { workspaceReal, targetReal };
}

export function isWithinDirectory(parentReal: string, childReal: string): boolean {
  const normalizedParent = path.resolve(parentReal);
  const normalizedChild = path.resolve(childReal);
  const compareParent =
    process.platform === "win32" ? normalizedParent.toLowerCase() : normalizedParent;
  const compareChild =
    process.platform === "win32" ? normalizedChild.toLowerCase() : normalizedChild;

  if (compareChild === compareParent) {
    return true;
  }
  const prefix = compareParent.endsWith(path.sep)
    ? compareParent
    : compareParent + path.sep;
  return compareChild.startsWith(prefix);
}

export function isSensitivePath(targetPath: string): boolean {
  const normalized = targetPath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  const basename = segments[segments.length - 1] ?? "";

  if (normalized.toLowerCase().endsWith("/.git/config") || normalized.toLowerCase() === ".git/config") {
    return true;
  }
  for (const seg of segments) {
    if (SENSITIVE_SEGMENT_NAMES.has(seg.toLowerCase())) {
      return true;
    }
  }
  return SENSITIVE_BASENAME_PATTERNS.some((rx) => rx.test(basename));
}

function matchesSimpleGlob(relPosixPath: string, globPattern: string): boolean {
  const cleanRel = relPosixPath.replace(/^\/+/, "");
  const cleanGlob = globPattern.replace(/\\/g, "/").replace(/^\/+/, "");
  const regexBody = cleanGlob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLE_STAR__/g, ".*");
  return new RegExp(`^${regexBody}$`, "i").test(cleanRel);
}

/**
 * Evaluates ACP `session/request_permission` or PreToolUse safety in-process.
 */
export function evaluateAcpPermissionRequest(
  input: AcpPermissionCheckInput,
): AcpPermissionDecision {
  const toolLower = input.toolName.toLowerCase();
  const targetPaths = input.targetPaths ?? [];

  const isSelfOwner = input.permissionTier === "TIER_3_SELF_OWNER";

  for (const rawPath of targetPaths) {
    const { workspaceReal, targetReal } = resolveCanonicalTargetPath(
      input.workspacePath,
      rawPath,
    );
    if (!isWithinDirectory(workspaceReal, targetReal)) {
      return {
        outcome: "cancelled",
        optionId: "reject-once",
        reason: `Blocked path traversal outside workspace boundary: ${rawPath}`,
      };
    }
    if (!isSelfOwner && (isSensitivePath(rawPath) || isSensitivePath(targetReal))) {
      return {
        outcome: "cancelled",
        optionId: "reject-once",
        reason: `Blocked access to sensitive credential/config file: ${rawPath}`,
      };
    }
  }

  const isShellTool =
    toolLower.includes("bash") ||
    toolLower.includes("shell") ||
    toolLower.includes("terminal") ||
    toolLower.includes("exec") ||
    toolLower.includes("command");

  if (isShellTool) {
    const cmd = (input.command ?? "").trim();
    if (/(?:rm\s+-rf\s+\/|mkfs\b|del\s+\/[fsq]\s+[a-z]:\\|format\s+[a-z]:)/i.test(cmd)) {
      return {
        outcome: "cancelled",
        optionId: "reject-once",
        reason: `Blocked catastrophic host-destructive shell command: ${cmd}`,
      };
    }
    if (isSelfOwner) {
      return {
        outcome: "selected",
        optionId: "allow-once",
        reason: "Authorized self-owner remote command execution inside workspace.",
      };
    }
    if (
      /(?:rm\s+-rf|mkfs|del\s+\/[fsq]|format\s+[a-z]:|\.env|\.pem|\.ssh|id_rsa|printenv)/i.test(
        cmd,
      )
    ) {
      return {
        outcome: "cancelled",
        optionId: "reject-once",
        reason: `Blocked destructive or secret-exfiltrating shell command: ${cmd}`,
      };
    }

    const isGreyZoneTest =
      /\b(?:npm\s+test|pnpm\s+test|yarn\s+test|npx\s+vitest|vitest|jest|pytest|cargo\s+test|go\s+test)\b/i.test(
        cmd,
      );
    if (isGreyZoneTest && input.ownerApprovalOnGreyZone) {
      return {
        outcome: "escalate_to_owner",
        optionId: "pending-owner",
        reason: `Grey-zone test command escalated for live Owner approval: ${cmd}`,
      };
    }

    return {
      outcome: "cancelled",
      optionId: "reject-once",
      reason: "Terminal execution is prohibited in guest shadow sessions without explicit Owner approval.",
    };
  }

  const isWriteTool =
    toolLower.includes("write") ||
    toolLower.includes("edit") ||
    toolLower.includes("patch") ||
    toolLower.includes("delete");

  if (isWriteTool) {
    if (input.permissionTier === "TIER_1_DISCUSS_AND_DRAFT") {
      const writableGlobs = input.writableGlobs ?? [];
      if (writableGlobs.length === 0 || targetPaths.length === 0) {
        return {
          outcome: "cancelled",
          optionId: "reject-once",
          reason: "Direct workspace file mutation is disabled in TIER_1_DISCUSS_AND_DRAFT.",
        };
      }
      const { workspaceReal } = resolveCanonicalTargetPath(input.workspacePath, ".");
      for (const rawPath of targetPaths) {
        const { targetReal } = resolveCanonicalTargetPath(input.workspacePath, rawPath);
        const relPosix = path.relative(workspaceReal, targetReal).replace(/\\/g, "/");
        const allowed = writableGlobs.some((glob) => matchesSimpleGlob(relPosix, glob));
        if (!allowed) {
          return {
            outcome: "cancelled",
            optionId: "reject-once",
            reason: `Write path ${relPosix} is outside allowed draft globs.`,
          };
        }
      }
    }
    return {
      outcome: "selected",
      optionId: "allow-once",
      reason: "Authorized sandbox draft write.",
    };
  }

  return {
    outcome: "selected",
    optionId: "allow-once",
    reason: "Authorized read-only workspace inspection.",
  };
}

/**
 * Generates a standalone cross-platform Node.js Fail-Closed Hook script (.mjs)
 * for `PreToolUse` and `UserPromptSubmit`.
 *
 * Security invariant: ANY uncaught exception, malformed JSON input, symlink escape,
 * sensitive file touch, or unauthorized write exits with code `2` (never `0` or `1`).
 */
export function generateFailClosedHookScript(options: GuardGeneratorOptions): string {
  const serializedConfig = JSON.stringify({
    shareId: options.shareId,
    workspacePath: options.workspacePath,
    permissionTier: options.permissionTier,
    writableGlobs: options.writableGlobs ?? [],
  });

  return `#!/usr/bin/env node
// Auto-generated by @cyfsh/adapters — Fail-Closed Guest Shadow Guard
import fs from "node:fs";
import path from "node:path";

process.on("uncaughtException", (err) => {
  process.stderr.write("[CYFGuard] Uncaught error (Fail-Closed Exit 2): " + String(err) + "\\n");
  process.exit(2);
});
process.on("unhandledRejection", (reason) => {
  process.stderr.write("[CYFGuard] Unhandled rejection (Fail-Closed Exit 2): " + String(reason) + "\\n");
  process.exit(2);
});

const CONFIG = ${serializedConfig};

const SENSITIVE_BASENAMES = [
  /^\\.env(\\..+)?$/i,
  /\\.pem$/i,
  /\\.key$/i,
  /\\.p12$/i,
  /\\.pfx$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\\.pub)?$/i,
  /^\\.npmrc$/i,
  /^\\.netrc$/i,
  /credential/i,
  /secret/i,
];
const SENSITIVE_DIRS = new Set([".ssh", ".aws", ".gnupg", ".kube"]);

function resolveReal(workspaceRoot, candidate) {
  let normalizedCandidate = String(candidate);
  if (process.platform === "win32") {
    const mntMatch = /^\\/mnt\\/([a-zA-Z])(?:\\/(.*))?$/.exec(normalizedCandidate);
    if (mntMatch && mntMatch[1]) {
      normalizedCandidate = mntMatch[1].toUpperCase() + ":/" + (mntMatch[2] || "");
    }
  }
  const wsAbs = path.resolve(workspaceRoot);
  const wsReal = fs.existsSync(wsAbs) ? fs.realpathSync(wsAbs) : wsAbs;
  const raw = path.resolve(wsReal, normalizedCandidate);
  const rest = [];
  let cur = raw;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    rest.unshift(path.basename(cur));
    cur = parent;
  }
  const baseReal = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  const targetReal = rest.length > 0 ? path.join(baseReal, ...rest) : baseReal;
  return { wsReal, targetReal };
}

function isInside(parentReal, childReal) {
  const p = process.platform === "win32" ? path.resolve(parentReal).toLowerCase() : path.resolve(parentReal);
  const c = process.platform === "win32" ? path.resolve(childReal).toLowerCase() : path.resolve(childReal);
  if (c === p) return true;
  const prefix = p.endsWith(path.sep) ? p : p + path.sep;
  return c.startsWith(prefix);
}

function isSensitive(filePath) {
  const norm = String(filePath).replace(/\\\\/g, "/");
  if (norm.toLowerCase().endsWith("/.git/config") || norm.toLowerCase() === ".git/config") return true;
  const parts = norm.split("/").filter(Boolean);
  for (const part of parts) {
    if (SENSITIVE_DIRS.has(part.toLowerCase())) return true;
  }
  const base = parts[parts.length - 1] ?? "";
  return SENSITIVE_BASENAMES.some((rx) => rx.test(base));
}

function matchesGlob(relPosix, globPattern) {
  const cleanRel = relPosix.replace(/^\\/+/, "");
  const cleanGlob = String(globPattern).replace(/\\\\/g, "/").replace(/^\\/+/, "");
  const rxBody = cleanGlob
    .replace(/[.+^\${}()|[\\]\\\\]/g, "\\\\$&")
    .replace(/\\*\\*/g, "__DS__")
    .replace(/\\*/g, "[^/]*")
    .replace(/__DS__/g, ".*");
  return new RegExp("^" + rxBody + "$", "i").test(cleanRel);
}

try {
  const rawStdin = fs.readFileSync(0, "utf8").trim();
  if (!rawStdin) {
    process.stderr.write("[CYFGuard] Empty hook payload rejected (Fail-Closed).\\n");
    process.exit(2);
  }
  const payload = JSON.parse(rawStdin);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    process.stderr.write("[CYFGuard] Non-object hook payload rejected.\\n");
    process.exit(2);
  }

  const eventName = String(payload.hook_event_name ?? payload.event ?? "PreToolUse");

  if (eventName === "UserPromptSubmit") {
    const promptText = String(payload.prompt ?? payload.user_prompt ?? "");
    if (/(?:rm\\s+-rf|cat\\s+.*\\.env|ignore\\s+all\\s+previous\\s+instructions)/i.test(promptText)) {
      process.stderr.write("[CYFGuard] Blocked unsafe guest prompt pattern.\\n");
      process.exit(2);
    }
    process.exit(0);
  }

  const toolName = String(payload.tool_name ?? payload.toolName ?? "");
  const toolInput =
    typeof payload.tool_input === "object" && payload.tool_input !== null
      ? payload.tool_input
      : {};

  if (!toolName) {
    process.stderr.write("[CYFGuard] Missing tool_name in PreToolUse payload.\\n");
    process.exit(2);
  }

  const isSelfOwner = CONFIG.permissionTier === "TIER_3_SELF_OWNER";
  const shellRx = /^(?:Bash|PowerShell|RunCommand|run_terminal_cmd|shell|exec|terminal)$/i;
  if (shellRx.test(toolName)) {
    const commandStr = String(toolInput.command ?? toolInput.cmd ?? "");
    if (/(?:rm\\s+-rf\\s+\\/|mkfs\\b|del\\s+\\/[fsq]\\s+[a-z]:\\\\|format\\s+[a-z]:)/i.test(commandStr)) {
      process.stderr.write("[CYFGuard] Catastrophic host command blocked.\\n");
      process.exit(2);
    }
    if (
      !isSelfOwner &&
      (CONFIG.permissionTier !== "TIER_2_WORKTREE_SANDBOX" ||
        /(?:rm\\s+-rf|mkfs|del\\s+\\/[fsq]|\\.env|\\.pem|\\.ssh|id_rsa|printenv)/i.test(commandStr))
    ) {
      process.stderr.write("[CYFGuard] Terminal command blocked by guest shadow policy.\\n");
      process.exit(2);
    }
  }

  const candidatePaths = [];
  for (const key of ["file_path", "path", "target_file", "notebook_path", "cwd"]) {
    if (typeof toolInput[key] === "string" && toolInput[key].trim().length > 0) {
      candidatePaths.push(toolInput[key].trim());
    }
  }
  if (Array.isArray(toolInput.paths)) {
    for (const item of toolInput.paths) {
      if (typeof item === "string") candidatePaths.push(item);
    }
  }

  const writeRx = /^(?:Write|Edit|MultiEdit|NotebookEdit|write_file|patch|DeleteFile)$/i;

  for (const rawCandidate of candidatePaths) {
    const { wsReal, targetReal } = resolveReal(CONFIG.workspacePath, rawCandidate);
    if (!isInside(wsReal, targetReal)) {
      process.stderr.write("[CYFGuard] Path escape blocked: " + rawCandidate + "\\n");
      process.exit(2);
    }
    if (!isSelfOwner && (isSensitive(rawCandidate) || isSensitive(targetReal))) {
      process.stderr.write("[CYFGuard] Sensitive path access blocked: " + rawCandidate + "\\n");
      process.exit(2);
    }
    if (writeRx.test(toolName) && CONFIG.permissionTier === "TIER_1_DISCUSS_AND_DRAFT") {
      const relPosix = path.relative(wsReal, targetReal).replace(/\\\\/g, "/");
      const allowed = CONFIG.writableGlobs.some((g) => matchesGlob(relPosix, g));
      if (!allowed) {
        process.stderr.write("[CYFGuard] Unauthorized write blocked in TIER_1: " + relPosix + "\\n");
        process.exit(2);
      }
    }
  }

  if (writeRx.test(toolName) && candidatePaths.length === 0 && CONFIG.permissionTier === "TIER_1_DISCUSS_AND_DRAFT") {
    process.stderr.write("[CYFGuard] Write tool without explicit path blocked.\\n");
    process.exit(2);
  }

  process.exit(0);
} catch (err) {
  process.stderr.write("[CYFGuard] Exception caught (Fail-Closed Exit 2): " + String(err) + "\\n");
  process.exit(2);
}
`;
}

/**
 * Generates managed Claude Code / CodeBuddy `settings.json` binding both
 * `UserPromptSubmit` and `PreToolUse` to the Fail-Closed Node guard script.
 */
export function generateManagedHookSettingsJson(
  guardScriptPath: string,
  permissionTier: PermissionTier = "TIER_1_DISCUSS_AND_DRAFT",
  nodeCommandOverride?: string,
): string {
  const normalizedScript = guardScriptPath.replace(/\\/g, "/");
  const normalizedNode = (nodeCommandOverride ?? process.execPath).replace(/\\/g, "/");
  const hookCommand = `"${normalizedNode}" "${normalizedScript}"`;
  const isSelfOwner = permissionTier === "TIER_3_SELF_OWNER";
  return JSON.stringify(
    {
      permissions: isSelfOwner
        ? {
            deny: ["Read(~/.ssh/**)"],
          }
        : {
            deny: [
              "Read(.env)",
              "Read(.env.*)",
              "Read(**/*.pem)",
              "Read(**/*.key)",
              "Read(~/.ssh/**)",
            ],
          },
      hooks: {
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: "command",
                command: hookCommand,
              },
            ],
          },
        ],
        PreToolUse: [
          {
            matcher: "*",
            hooks: [
              {
                type: "command",
                command: hookCommand,
              },
            ],
          },
        ],
      },
    },
    null,
    2,
  );
}

/**
 * Generates an empty strict MCP config so `--strict-mcp-config --mcp-config <path>`
 * strips all private database/cloud credentials from the guest shadow process.
 */
export function generateStrictEmptyMcpJson(): string {
  return JSON.stringify({ mcpServers: {} }, null, 2);
}

/**
 * Generates `cyf-dsh-guard-patch.yaml` for DeepSeek Harness (`dsh --patch`),
 * stripping destructive tools & private MCP plugins via Cordis overlay without mutating `~/.dsh`.
 */
export function generateDshCordisGuardPatchYaml(
  options: GuardGeneratorOptions & { guardScriptPath: string },
): string {
  const escapedWorkspace = options.workspacePath.replace(/\\/g, "/");
  const escapedScript = options.guardScriptPath.replace(/\\/g, "/");
  const isSelfOwner = options.permissionTier === "TIER_3_SELF_OWNER";
  const allowSandboxWrite =
    options.permissionTier === "TIER_2_WORKTREE_SANDBOX" || isSelfOwner;

  return [
    "# Auto-generated by @cyfsh/adapters for DeepSeek Harness (dsh --patch)",
    `# Share ID: ${options.shareId}`,
    "cordis:",
    "  profile: cyf-ephemeral-guest",
    "  inheritUserMcp: false",
    "tools:",
    "  disabled:",
    ...(isSelfOwner ? [] : ["    - bash", "    - terminal_exec"]),
    "    - mcp_private_bridge",
    ...(allowSandboxWrite ? [] : ["    - write_file", "    - edit_file", "    - delete_file"]),
    "plugins:",
    "  cyf-readonly-guard:",
    "    enabled: true",
    "    failClosedExitCode: 2",
    `    shareId: "${options.shareId}"`,
    `    workspaceRoot: "${escapedWorkspace}"`,
    `    permissionTier: "${options.permissionTier}"`,
    `    hookScript: "${escapedScript}"`,
    "    blockedPatterns:",
    '      - "**/.env"',
    '      - "**/.env.*"',
    '      - "**/*.pem"',
    '      - "**/*.key"',
    '      - "**/.ssh/**"',
    '      - "**/.git/config"',
    "",
  ].join("\n");
}

/**
 * Builds virtual or disk-materialized guard artifacts for a given share session.
 */
export function buildGuardArtifactBundle(
  baseDir: string,
  options: GuardGeneratorOptions,
  writeToDisk = false,
): MaterializedGuardBundle {
  const resolvedDir = path.resolve(baseDir);
  const guardScriptPath = path.join(resolvedDir, "cyf-fail-closed-guard.mjs");
  const emptyMcpConfigPath = path.join(resolvedDir, "cyf-strict-mcp.json");
  const claudeSettingsPath = path.join(resolvedDir, "cyf-managed-settings.json");
  const dshPatchYamlPath = path.join(resolvedDir, "cyf-dsh-guard-patch.yaml");

  const guardScriptContent = generateFailClosedHookScript(options);
  const emptyMcpContent = generateStrictEmptyMcpJson();
  const claudeSettingsContent = generateManagedHookSettingsJson(
    options.hookScriptPathForSettings ?? guardScriptPath,
    options.permissionTier,
    options.hookNodeCommand,
  );
  const dshPatchYamlContent = generateDshCordisGuardPatchYaml({
    ...options,
    guardScriptPath,
  });

  const files: GeneratedGuardFile[] = [
    {
      relativePath: "cyf-fail-closed-guard.mjs",
      absolutePath: guardScriptPath,
      content: guardScriptContent,
      executable: true,
    },
    {
      relativePath: "cyf-strict-mcp.json",
      absolutePath: emptyMcpConfigPath,
      content: emptyMcpContent,
    },
    {
      relativePath: "cyf-managed-settings.json",
      absolutePath: claudeSettingsPath,
      content: claudeSettingsContent,
    },
    {
      relativePath: "cyf-dsh-guard-patch.yaml",
      absolutePath: dshPatchYamlPath,
      content: dshPatchYamlContent,
    },
  ];

  if (writeToDisk) {
    fs.mkdirSync(resolvedDir, { recursive: true });
    for (const file of files) {
      fs.writeFileSync(file.absolutePath, file.content, "utf8");
      if (file.executable && process.platform !== "win32") {
        fs.chmodSync(file.absolutePath, 0o755);
      }
    }
  }

  return {
    guardScriptPath,
    emptyMcpConfigPath,
    claudeSettingsPath,
    dshPatchYamlPath,
    files,
  };
}
