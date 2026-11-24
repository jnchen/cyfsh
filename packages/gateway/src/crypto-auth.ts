import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface GuestTokenPayload {
  shareId: string;
  guestName: string;
  iat: number;
  exp: number;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function generateShareId(): string {
  return `shr_${randomBytes(6).toString("hex")}`;
}

export function generateEphemeralSecret(): string {
  return randomBytes(24).toString("base64url");
}

export function generateGatewaySigningKey(): string {
  return randomBytes(32).toString("hex");
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function signGuestToken(
  payload: GuestTokenPayload,
  signingKey: string,
): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = createHmac("sha256", signingKey)
    .update(encodedPayload, "utf8")
    .digest("base64url");
  return `spg.${encodedPayload}.${signature}`;
}

export function verifyGuestToken(
  token: string,
  signingKey: string,
): GuestTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "spg") {
    return null;
  }
  const encodedPayload = parts[1];
  const providedSig = parts[2];
  if (!encodedPayload || !providedSig) {
    return null;
  }

  const expectedSig = createHmac("sha256", signingKey)
    .update(encodedPayload, "utf8")
    .digest("base64url");

  const bufProvided = Buffer.from(providedSig, "utf8");
  const bufExpected = Buffer.from(expectedSig, "utf8");
  if (
    bufProvided.length !== bufExpected.length ||
    !timingSafeEqual(bufProvided, bufExpected)
  ) {
    return null;
  }

  try {
    const rawJson = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(rawJson);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const shareId = typeof obj["shareId"] === "string" ? obj["shareId"] : "";
    const guestName = typeof obj["guestName"] === "string" ? obj["guestName"] : "";
    const iat = typeof obj["iat"] === "number" ? obj["iat"] : 0;
    const exp = typeof obj["exp"] === "number" ? obj["exp"] : 0;

    if (!shareId || !guestName || exp <= Date.now()) {
      return null;
    }
    return { shareId, guestName, iat, exp };
  } catch {
    return null;
  }
}
