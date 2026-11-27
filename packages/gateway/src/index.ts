export type { DiscoveryScanOverview, SessionDiscoveryPort } from "@cyfsh/adapters";

export {
  AuditLedger,
  computeAuditEventHash,
  GENESIS_AUDIT_PREV_HASH,
  type AppendAuditEventInput,
  type InsertShareInput,
  type StoredShareInternal,
} from "./audit-ledger.js";

export {
  redactSensitiveInlineText,
  sliceSessionContext,
  type SlicedShareContext,
} from "./context-slicer.js";

export {
  generateEphemeralSecret,
  generateGatewaySigningKey,
  generateShareId,
  sha256Hex,
  signGuestToken,
  timingSafeEqualHex,
  verifyGuestToken,
  type GuestTokenPayload,
} from "./crypto-auth.js";

export {
  buildHandoffBundle,
  type BuildHandoffInput,
} from "./handoff-builder.js";

export {
  createCYFGateway,
  GATEWAY_VERSION,
  listLocalLanUrls,
  startCyfGatewayServer,
  type CYFGatewayInstance,
  type CYFGatewayOptions,
  type CYFServerOptions,
  type DaemonControlConfig,
  type StartedCYFServer,
} from "./server.js";
