export const ADAPTERS_VERSION = "0.3.7";

export type {
  AcpPermissionCheckInput,
  AcpPermissionDecision,
  AgentRuntimeAdapter,
  DiscoveryScanOverview,
  EngineLaunchSpec,
  GeneratedGuardFile,
  GuardInterceptionDetail,
  HttpEndpointDescriptor,
  JsonRpcRequestFrame,
  PendingGreyZoneEscalation,
  ResolvedSpawnTarget,
  RuntimeInjectedContext,
  RuntimeStreamEvent,
  RuntimeTurnRequest,
  RuntimeTurnResult,
  SessionDiscoveryPort,
} from "./types.js";

export {
  buildGuardArtifactBundle,
  evaluateAcpPermissionRequest,
  generateDshCordisGuardPatchYaml,
  generateFailClosedHookScript,
  generateManagedHookSettingsJson,
  generateStrictEmptyMcpJson,
  isSensitivePath,
  isWithinDirectory,
  resolveCanonicalTargetPath,
  type GuardGeneratorOptions,
  type MaterializedGuardBundle,
} from "./guard-generator.js";

export {
  buildRuntimeSystemEnvelope,
  runSandboxResponder,
} from "./sandbox-responder.js";

export {
  ClaudeCodeAdapter,
  CodeBuddyAdapter,
  CodexAdapter,
  createRuntimeAdapterRegistry,
  DshAdapter,
  OpenCodeAdapter,
  parseClaudeJsonOutput,
  resolveCliSpawnTarget,
  resolveSafeWorkingDir,
  RuntimeAdapterRegistry,
  windowsPathToWslPath,
  type RuntimeAdapterOptions,
} from "./adapters.js";
