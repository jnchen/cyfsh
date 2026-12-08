import type {
  ApprovalDecisionRequest,
  CreateShareRequest,
  CreateShareResponse,
  DiscoveredSession,
  DiscoveredSessionDetail,
  DiscoveryScanProgress,
  EngineHealthStatus,
  GuestAuthRequest,
  GuestAuthResponse,
  GuestBootstrapView,
  GuestMessageRequest,
  GuestMessageResponse,
  MergeShareRequest,
  OwnerWhisperRequest,
  ShareRecord,
  WatchtowerSnapshot,
} from "@cyfsh/protocol";
import { normalizeEngineHealthList, saveOwnerShareSecret } from "./format";
import { offlineSandbox } from "./demoFallback";

export class ApiHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
  }
}

class GatewayUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayUnreachableError";
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractErrorMessage(payload: unknown, status: number): string {
  if (isObjectRecord(payload)) {
    if (typeof payload.error === "string" && payload.error.trim().length > 0) {
      return payload.error;
    }
    if (isObjectRecord(payload.error) && typeof payload.error.message === "string") {
      return payload.error.message;
    }
    if (typeof payload.message === "string" && payload.message.trim().length > 0) {
      return payload.message;
    }
  }
  return `Request failed with status ${status}`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    throw new GatewayUnreachableError(
      err instanceof Error ? err.message : "Gateway network connection failed",
    );
  }

  const contentType = res.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");

  if (!isJson && (res.status === 502 || res.status === 503 || res.status === 504)) {
    throw new GatewayUnreachableError(`Gateway proxy unreachable (${res.status})`);
  }

  let body: unknown = null;
  if (isJson) {
    try {
      body = await res.json();
    } catch {
      body = null;
    }
  } else {
    const text = await res.text();
    if (
      res.status >= 500 &&
      (text.includes("ECONNREFUSED") || text.includes("proxy error") || text.trim().length === 0)
    ) {
      throw new GatewayUnreachableError("Gateway service is not running on 127.0.0.1:4780");
    }
  }

  if (!res.ok) {
    throw new ApiHttpError(res.status, extractErrorMessage(body, res.status));
  }

  return body as T;
}

export interface DiscoveryOverviewResult {
  engines: EngineHealthStatus[];
  sessions: DiscoveredSession[];
  offlineFallback: boolean;
  remoteRestricted?: boolean;
  elapsedMs?: number;
  fromCache?: boolean;
}

export interface OwnerNetworkInfo {
  publicBaseUrl?: string;
  preferredOrigin?: string;
  bindHostname?: string;
  port?: number;
  lanUrls: string[];
  cloudflaredAvailable?: boolean;
}

export async function fetchOwnerNetworkInfo(): Promise<OwnerNetworkInfo> {
  try {
    const raw = await requestJson<unknown>("/api/owner/network-info");
    if (isObjectRecord(raw)) {
      return {
        publicBaseUrl:
          typeof raw.publicBaseUrl === "string" && raw.publicBaseUrl.trim().length > 0
            ? raw.publicBaseUrl.trim()
            : undefined,
        preferredOrigin:
          typeof raw.preferredOrigin === "string" && raw.preferredOrigin.trim().length > 0
            ? raw.preferredOrigin.trim()
            : undefined,
        bindHostname: typeof raw.bindHostname === "string" ? raw.bindHostname : undefined,
        port: typeof raw.port === "number" ? raw.port : undefined,
        lanUrls: Array.isArray(raw.lanUrls)
          ? raw.lanUrls.filter((u): u is string => typeof u === "string")
          : [],
        cloudflaredAvailable: raw.cloudflaredAvailable === true,
      };
    }
  } catch {
    // Ignore in offline demo mode
  }
  return { lanUrls: [] };
}

export async function streamDiscoveryOverview(
  rescan = false,
  onProgress?: (progress: DiscoveryScanProgress) => void,
): Promise<DiscoveryOverviewResult> {
  const query = rescan ? "?refresh=1" : "";
  try {
    const res = await fetch(`/api/owner/discovery/stream${query}`, {
      headers: { Accept: "text/event-stream" },
    });

    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !contentType.includes("text/event-stream") || !res.body) {
      return await fetchDiscoveryOverview(rescan);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let completedPayload: DiscoveryScanProgress | null = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      let boundaryIdx = buffer.indexOf("\n\n");
      while (boundaryIdx >= 0) {
        const rawBlock = buffer.slice(0, boundaryIdx);
        buffer = buffer.slice(boundaryIdx + 2);

        let eventType = "message";
        const dataLines: string[] = [];
        for (const line of rawBlock.split(/\r?\n/)) {
          if (line.startsWith("event:")) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }

        if (dataLines.length > 0) {
          try {
            const parsed = JSON.parse(dataLines.join("\n")) as DiscoveryScanProgress;
            onProgress?.(parsed);
            if (eventType === "complete" || parsed.phase === "completed") {
              completedPayload = parsed;
            }
          } catch {
            // Ignore malformed SSE frame
          }
        }

        boundaryIdx = buffer.indexOf("\n\n");
      }
    }

    if (completedPayload && Array.isArray(completedPayload.sessions)) {
      const sessions = completedPayload.sessions;
      const rawEngines = Array.isArray(completedPayload.engines)
        ? completedPayload.engines
        : [];
      return {
        engines: normalizeEngineHealthList(rawEngines, sessions),
        sessions,
        offlineFallback: false,
        elapsedMs: completedPayload.elapsedMs,
        fromCache: Boolean(completedPayload.fromCache),
      };
    }

    return await fetchDiscoveryOverview(rescan);
  } catch {
    return await fetchDiscoveryOverview(rescan);
  }
}

export async function fetchDiscoveryOverview(rescan = false): Promise<DiscoveryOverviewResult> {
  try {
    const query = rescan ? "?refresh=1" : "";
    let sessions: DiscoveredSession[] = [];
    let engines: EngineHealthStatus[] = [];

    let elapsedMs: number | undefined;
    let fromCache: boolean | undefined;

    try {
      const discoveryRaw = await requestJson<unknown>(`/api/owner/discovery${query}`);
      if (isObjectRecord(discoveryRaw)) {
        if (Array.isArray(discoveryRaw.sessions)) {
          sessions = discoveryRaw.sessions as DiscoveredSession[];
        }
        if (Array.isArray(discoveryRaw.engines)) {
          engines = discoveryRaw.engines as EngineHealthStatus[];
        }
        if (typeof discoveryRaw.elapsedMs === "number") {
          elapsedMs = discoveryRaw.elapsedMs;
        }
        if (typeof discoveryRaw.fromCache === "boolean") {
          fromCache = discoveryRaw.fromCache;
        }
      }
    } catch (discErr) {
      if (discErr instanceof GatewayUnreachableError) throw discErr;
      if (discErr instanceof ApiHttpError && discErr.status === 403) {
        return {
          engines: [],
          sessions: [],
          offlineFallback: false,
          remoteRestricted: true,
        };
      }
      const rawSessionsResp = await requestJson<unknown>(`/api/owner/sessions${query}`);
      if (Array.isArray(rawSessionsResp)) {
        sessions = rawSessionsResp as DiscoveredSession[];
      } else if (isObjectRecord(rawSessionsResp)) {
        if (Array.isArray(rawSessionsResp.sessions)) {
          sessions = rawSessionsResp.sessions as DiscoveredSession[];
        }
        if (Array.isArray(rawSessionsResp.engines)) {
          engines = rawSessionsResp.engines as EngineHealthStatus[];
        }
      }
    }

    if (engines.length === 0) {
      try {
        const rawEnginesResp = await requestJson<unknown>(`/api/owner/engines${query}`);
        if (Array.isArray(rawEnginesResp)) {
          engines = rawEnginesResp as EngineHealthStatus[];
        } else if (isObjectRecord(rawEnginesResp) && Array.isArray(rawEnginesResp.engines)) {
          engines = rawEnginesResp.engines as EngineHealthStatus[];
        }
      } catch (innerErr) {
        if (innerErr instanceof GatewayUnreachableError) throw innerErr;
      }
    }

    return {
      engines: normalizeEngineHealthList(engines, sessions),
      sessions,
      offlineFallback: false,
      ...(elapsedMs !== undefined ? { elapsedMs } : {}),
      ...(fromCache !== undefined ? { fromCache } : {}),
    };
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      const demo = offlineSandbox.getDiscovery();
      return {
        engines: demo.engines,
        sessions: demo.sessions,
        offlineFallback: true,
      };
    }
    throw err;
  }
}

export async function fetchSessionDetail(sessionId: string): Promise<DiscoveredSessionDetail> {
  try {
    const raw = await requestJson<unknown>(`/api/owner/sessions/${encodeURIComponent(sessionId)}`);
    if (isObjectRecord(raw) && isObjectRecord(raw.session)) {
      return raw.session as unknown as DiscoveredSessionDetail;
    }
    return raw as DiscoveredSessionDetail;
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.getSessionDetail(sessionId);
    }
    throw err;
  }
}

export async function fetchOwnerShares(): Promise<ShareRecord[]> {
  try {
    const raw = await requestJson<unknown>("/api/owner/shares");
    if (Array.isArray(raw)) {
      return raw as ShareRecord[];
    }
    if (isObjectRecord(raw) && Array.isArray(raw.shares)) {
      return raw.shares as ShareRecord[];
    }
    return [];
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.listShares();
    }
    if (err instanceof ApiHttpError && (err.status === 404 || err.status === 403)) {
      return [];
    }
    throw err;
  }
}

export async function createOwnerShare(payload: CreateShareRequest): Promise<CreateShareResponse> {
  try {
    const created = await requestJson<CreateShareResponse>("/api/owner/shares", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    saveOwnerShareSecret(created.share.shareId, created.ephemeralSecret);
    return created;
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      const created = offlineSandbox.createShare(payload);
      saveOwnerShareSecret(created.share.shareId, created.ephemeralSecret);
      return created;
    }
    throw err;
  }
}

function isWatchtowerSnapshot(val: unknown): val is WatchtowerSnapshot {
  return (
    isObjectRecord(val) &&
    isObjectRecord(val.share) &&
    Array.isArray(val.auditEvents) &&
    Array.isArray(val.pendingApprovals)
  );
}

export async function fetchWatchtowerSnapshot(shareId: string): Promise<WatchtowerSnapshot> {
  try {
    const encoded = encodeURIComponent(shareId);
    const raw = await requestJson<unknown>(`/api/owner/shares/${encoded}`);
    if (isWatchtowerSnapshot(raw)) {
      return raw;
    }
    if (isObjectRecord(raw) && isWatchtowerSnapshot(raw.snapshot)) {
      return raw.snapshot;
    }
    const watchtowerRaw = await requestJson<unknown>(`/api/owner/shares/${encoded}/watchtower`);
    if (isWatchtowerSnapshot(watchtowerRaw)) {
      return watchtowerRaw;
    }
    if (isObjectRecord(watchtowerRaw) && isWatchtowerSnapshot(watchtowerRaw.snapshot)) {
      return watchtowerRaw.snapshot;
    }
    throw new Error("Unexpected Watchtower snapshot payload format");
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.getWatchtower(shareId);
    }
    throw err;
  }
}

export function subscribeWatchtowerStream(
  shareId: string,
  onSnapshot: (snapshot: WatchtowerSnapshot) => void,
  onSignalRefresh: () => void,
): () => void {
  if (typeof window === "undefined" || typeof window.EventSource === "undefined") {
    return () => {};
  }

  let closed = false;
  const es = new EventSource(`/api/owner/shares/${encodeURIComponent(shareId)}/stream`);

  const handlePayload = (ev: MessageEvent<unknown>): void => {
    if (closed) return;
    if (typeof ev.data !== "string" || ev.data.trim().length === 0) return;
    try {
      const parsed: unknown = JSON.parse(ev.data);
      if (isWatchtowerSnapshot(parsed)) {
        onSnapshot(parsed);
        return;
      }
      if (isObjectRecord(parsed) && isWatchtowerSnapshot(parsed.snapshot)) {
        onSnapshot(parsed.snapshot);
        return;
      }
      onSignalRefresh();
    } catch {
      onSignalRefresh();
    }
  };

  es.onmessage = handlePayload;
  const namedEvents = ["snapshot", "watchtower", "audit", "approval", "update", "state"];
  for (const eventName of namedEvents) {
    es.addEventListener(eventName, handlePayload as EventListener);
  }

  return () => {
    closed = true;
    es.close();
  };
}

export async function startOwnerCloudflareTunnel(shareId: string): Promise<{ running: boolean; url: string | null }> {
  const endpoint = `/api/owner/shares/${encodeURIComponent(shareId)}/tunnel`;
  const start = () => requestJson<{ running: boolean; url: string | null }>(endpoint, { method: "POST", body: JSON.stringify({}) });
  let result = await start();
  for (let attempt = 0; attempt < 20 && result.running && !result.url; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    result = await start();
  }
  return result;
}

export async function stopOwnerCloudflareTunnel(shareId: string): Promise<void> {
  await requestJson(`/api/owner/shares/${encodeURIComponent(shareId)}/tunnel`, { method: "DELETE" });
}

export async function revokeOwnerShare(shareId: string): Promise<WatchtowerSnapshot> {
  try {
    const raw = await requestJson<unknown>(
      `/api/owner/shares/${encodeURIComponent(shareId)}/revoke`,
      { method: "POST", body: JSON.stringify({}) },
    );
    if (isWatchtowerSnapshot(raw)) return raw;
    return await fetchWatchtowerSnapshot(shareId);
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.revokeShare(shareId);
    }
    throw err;
  }
}

export async function decidePendingApproval(
  shareId: string,
  requestId: string,
  payload: ApprovalDecisionRequest,
): Promise<WatchtowerSnapshot> {
  try {
    const raw = await requestJson<unknown>(
      `/api/owner/shares/${encodeURIComponent(shareId)}/approvals/${encodeURIComponent(requestId)}`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    if (isWatchtowerSnapshot(raw)) return raw;
    return await fetchWatchtowerSnapshot(shareId);
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.resolveApproval(shareId, requestId, payload);
    }
    throw err;
  }
}

export async function postOwnerWhisper(
  shareId: string,
  payload: OwnerWhisperRequest,
): Promise<WatchtowerSnapshot> {
  try {
    const raw = await requestJson<unknown>(
      `/api/owner/shares/${encodeURIComponent(shareId)}/whisper`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    if (isWatchtowerSnapshot(raw)) return raw;
    return await fetchWatchtowerSnapshot(shareId);
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.sendWhisper(shareId, payload);
    }
    throw err;
  }
}

export async function mergeOwnerShare(
  shareId: string,
  payload: MergeShareRequest,
): Promise<WatchtowerSnapshot> {
  try {
    const raw = await requestJson<unknown>(
      `/api/owner/shares/${encodeURIComponent(shareId)}/merge`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    if (isWatchtowerSnapshot(raw)) return raw;
    return await fetchWatchtowerSnapshot(shareId);
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.mergeShare(shareId, payload);
    }
    throw err;
  }
}

export async function deleteOwnerShare(shareId: string): Promise<ShareRecord[]> {
  try {
    const raw = await requestJson<{ ok?: boolean; shares?: ShareRecord[] }>(
      `/api/owner/shares/${encodeURIComponent(shareId)}`,
      { method: "DELETE" },
    );
    if (Array.isArray(raw.shares)) {
      return raw.shares;
    }
    return await fetchOwnerShares();
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.deleteShare(shareId);
    }
    throw err;
  }
}

export async function clearEndedOwnerShares(): Promise<ShareRecord[]> {
  try {
    const raw = await requestJson<{ ok?: boolean; shares?: ShareRecord[] }>(
      "/api/owner/shares/clear-ended",
      { method: "POST", body: JSON.stringify({}) },
    );
    if (Array.isArray(raw.shares)) {
      return raw.shares;
    }
    return await fetchOwnerShares();
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.clearEndedShares();
    }
    throw err;
  }
}

export interface GuestSharePublicMeta {
  topic?: string;
  hostDisplayName?: string;
  audience?: ShareRecord["audience"];
  workspaceName?: string;
  contextMode?: ShareRecord["contextMode"];
  requirePasscode?: boolean;
  engine?: ShareRecord["engine"];
  permissionTier?: ShareRecord["permissionTier"];
  status?: ShareRecord["status"];
  maxTurns?: number;
  usedTurns?: number;
  expiresAt?: string;
}

function parseGuestMetaObject(target: Record<string, unknown>): GuestSharePublicMeta {
  return {
    topic: typeof target.topic === "string" ? target.topic : undefined,
    hostDisplayName:
      typeof target.hostDisplayName === "string" ? target.hostDisplayName : undefined,
    audience:
      target.audience === "SELF_REMOTE" || target.audience === "TEAMMATE"
        ? target.audience
        : undefined,
    workspaceName: typeof target.workspaceName === "string" ? target.workspaceName : undefined,
    contextMode:
      typeof target.contextMode === "string"
        ? (target.contextMode as ShareRecord["contextMode"])
        : undefined,
    requirePasscode:
      typeof target.requirePasscode === "boolean" ? target.requirePasscode : undefined,
    engine: typeof target.engine === "string" ? (target.engine as ShareRecord["engine"]) : undefined,
    permissionTier:
      typeof target.permissionTier === "string"
        ? (target.permissionTier as ShareRecord["permissionTier"])
        : undefined,
    status: typeof target.status === "string" ? (target.status as ShareRecord["status"]) : undefined,
    maxTurns: typeof target.maxTurns === "number" ? target.maxTurns : undefined,
    usedTurns: typeof target.usedTurns === "number" ? target.usedTurns : undefined,
    expiresAt: typeof target.expiresAt === "string" ? target.expiresAt : undefined,
  };
}

export async function fetchGuestPublicMeta(shareId: string): Promise<GuestSharePublicMeta | null> {
  const encoded = encodeURIComponent(shareId);
  try {
    const raw = await requestJson<unknown>(`/api/guest/shares/${encoded}/meta`);
    if (isObjectRecord(raw)) {
      const target = isObjectRecord(raw.share) ? raw.share : raw;
      return parseGuestMetaObject(target);
    }
    return null;
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.getGuestPreview(shareId);
    }
    try {
      const fallbackRaw = await requestJson<unknown>(`/api/guest/shares/${encoded}`);
      if (isObjectRecord(fallbackRaw)) {
        const target = isObjectRecord(fallbackRaw.share) ? fallbackRaw.share : fallbackRaw;
        return parseGuestMetaObject(target);
      }
    } catch {
      // Pre-auth meta endpoint is optional; guest auth form works cleanly without it
    }
    return null;
  }
}

export async function authenticateGuestShare(
  shareId: string,
  payload: GuestAuthRequest,
): Promise<GuestAuthResponse> {
  try {
    return await requestJson<GuestAuthResponse>(
      `/api/guest/shares/${encodeURIComponent(shareId)}/auth`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.authGuest(shareId, payload);
    }
    throw err;
  }
}

export async function fetchGuestBootstrapState(
  shareId: string,
  guestToken: string,
): Promise<GuestBootstrapView | null> {
  const encoded = encodeURIComponent(shareId);
  const authHeaders = {
    Authorization: `Bearer ${guestToken}`,
    "X-Guest-Token": guestToken,
  };
  try {
    const raw = await requestJson<unknown>(`/api/guest/shares/${encoded}`, {
      headers: authHeaders,
    });
    if (isObjectRecord(raw) && isObjectRecord(raw.bootstrap)) {
      return raw.bootstrap as unknown as GuestBootstrapView;
    }
    if (isObjectRecord(raw) && Array.isArray(raw.guestMessages)) {
      return raw as unknown as GuestBootstrapView;
    }
    const rawBoot = await requestJson<unknown>(`/api/guest/shares/${encoded}/bootstrap`, {
      headers: authHeaders,
    });
    if (isObjectRecord(rawBoot) && isObjectRecord(rawBoot.bootstrap)) {
      return rawBoot.bootstrap as unknown as GuestBootstrapView;
    }
    if (isObjectRecord(rawBoot) && Array.isArray(rawBoot.guestMessages)) {
      return rawBoot as unknown as GuestBootstrapView;
    }
    return null;
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.getGuestBootstrap(shareId, guestToken);
    }
    if (err instanceof ApiHttpError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

export async function sendGuestTurnMessage(
  shareId: string,
  guestToken: string,
  payload: GuestMessageRequest,
): Promise<GuestMessageResponse> {
  try {
    return await requestJson<GuestMessageResponse>(
      `/api/guest/shares/${encodeURIComponent(shareId)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${guestToken}`,
          "X-Guest-Token": guestToken,
        },
        body: JSON.stringify(payload),
      },
    );
  } catch (err) {
    if (err instanceof GatewayUnreachableError) {
      return offlineSandbox.sendGuestMessage(shareId, guestToken, payload);
    }
    throw err;
  }
}
