import crypto from "node:crypto";
import { env } from "../env.js";
import type { AuthContext } from "../services/types.js";

const TICKET_PREFIX = "wst_";
const DEFAULT_WS_TICKET_TTL_MS = 60 * 1000;

interface WsTicketPayload {
  userId: string;
  isAdmin: boolean;
  userName?: string;
  userEmail?: string;
  authType: "session" | "mcp-token";
  actorType: "human" | "agent";
  tokenId?: string;
  tokenName?: string;
  tokenExpiresAt?: string | null;
  tokenScopes?: AuthContext["tokenScopes"];
  exp: number;
}

function signPayload(encodedPayload: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`merak-ws-ticket:${encodedPayload}`)
    .digest("base64url");
}

export function createWsTicket(
  ctx: AuthContext,
  ttlMs = DEFAULT_WS_TICKET_TTL_MS,
  secret = env.BETTER_AUTH_SECRET,
): { ticket: string; expiresAt: string } {
  const exp = Date.now() + ttlMs;
  const payload: WsTicketPayload = {
    userId: ctx.userId,
    isAdmin: ctx.isAdmin,
    ...(ctx.userName !== undefined ? { userName: ctx.userName } : {}),
    ...(ctx.userEmail !== undefined ? { userEmail: ctx.userEmail } : {}),
    authType: ctx.authType,
    actorType: ctx.actorType,
    ...(ctx.tokenId !== undefined ? { tokenId: ctx.tokenId } : {}),
    ...(ctx.tokenName !== undefined ? { tokenName: ctx.tokenName } : {}),
    ...(ctx.tokenExpiresAt !== undefined ? { tokenExpiresAt: ctx.tokenExpiresAt } : {}),
    ...(ctx.tokenScopes !== undefined ? { tokenScopes: ctx.tokenScopes } : {}),
    exp,
  };

  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signPayload(encoded, secret);
  return {
    ticket: `${TICKET_PREFIX}${encoded}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyWsTicket(
  rawTicket: string,
  secret = env.BETTER_AUTH_SECRET,
): AuthContext | null {
  if (!rawTicket || !rawTicket.startsWith(TICKET_PREFIX)) {
    return null;
  }

  const body = rawTicket.slice(TICKET_PREFIX.length);
  const dotIdx = body.indexOf(".");
  if (dotIdx <= 0) {
    return null;
  }

  const encoded = body.slice(0, dotIdx);
  const providedSig = body.slice(dotIdx + 1);
  if (!encoded || !providedSig) {
    return null;
  }

  const expectedSig = signPayload(encoded, secret);
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as Partial<WsTicketPayload>;
    if (
      typeof parsed.exp !== "number" ||
      parsed.exp <= Date.now() ||
      typeof parsed.userId !== "string"
    ) {
      return null;
    }

    return {
      userId: parsed.userId,
      isAdmin: Boolean(parsed.isAdmin),
      ...(parsed.userName !== undefined ? { userName: parsed.userName } : {}),
      ...(parsed.userEmail !== undefined ? { userEmail: parsed.userEmail } : {}),
      authType: parsed.authType === "mcp-token" ? "mcp-token" : "session",
      actorType: parsed.actorType === "agent" ? "agent" : "human",
      ...(parsed.tokenId !== undefined ? { tokenId: parsed.tokenId } : {}),
      ...(parsed.tokenName !== undefined ? { tokenName: parsed.tokenName } : {}),
      ...(parsed.tokenExpiresAt !== undefined ? { tokenExpiresAt: parsed.tokenExpiresAt } : {}),
      ...(parsed.tokenScopes !== undefined ? { tokenScopes: parsed.tokenScopes } : {}),
    };
  } catch {
    return null;
  }
}
