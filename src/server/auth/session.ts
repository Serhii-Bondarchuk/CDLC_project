import { jwtVerify, SignJWT } from "jose";
import { getEnv } from "@/server/env";
import { USER_ROLES, type Role } from "@/shared/roles";

export const SESSION_COOKIE = "vc_session";
/** Session lifetime (BE-4): 8 hours. */
export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;
const ALGORITHM = "HS256";

export interface SessionClaims {
  userId: string;
  /** A hint for `proxy.ts` redirects only. Authorisation always re-reads the role from the database. */
  role: Role;
}

export interface SignOptions {
  /** Issue time, defaults to now. */
  now?: Date;
  ttlSeconds?: number;
  secret?: string;
}

function keyOf(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/** Signs an HS256 JWT: `sub` is the user id, `role` a hint, `exp` 8 hours after `iat`. */
export function signSession(claims: SessionClaims, options: SignOptions = {}): Promise<string> {
  const { now = new Date(), ttlSeconds = SESSION_MAX_AGE_SECONDS, secret = getEnv().AUTH_SECRET } = options;
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({ role: claims.role })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(claims.userId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + ttlSeconds)
    .sign(keyOf(secret));
}

/** The verified claims, or `null` for a tampered, expired, wrongly signed or malformed token. */
export async function verifySession(
  token: string,
  options: { secret?: string; now?: Date } = {},
): Promise<SessionClaims | null> {
  const { secret = getEnv().AUTH_SECRET, now } = options;
  try {
    const { payload } = await jwtVerify(token, keyOf(secret), {
      algorithms: [ALGORITHM],
      requiredClaims: ["sub", "exp"],
      ...(now ? { currentDate: now } : {}),
    });
    const role = payload.role;
    if (typeof payload.sub !== "string" || typeof role !== "string") return null;
    if (!USER_ROLES.includes(role as Role)) return null;
    return { userId: payload.sub, role: role as Role };
  } catch {
    return null;
  }
}

/** Value of the `Set-Cookie` header that starts a session. */
export function sessionCookie(token: string): string {
  return serialize(token, SESSION_MAX_AGE_SECONDS);
}

/** Value of the `Set-Cookie` header that ends a session (expires immediately). */
export function clearedSessionCookie(): string {
  return `${serialize("", 0)}; Expires=${new Date(0).toUTCString()}`;
}

function serialize(value: string, maxAge: number): string {
  const parts = [`${SESSION_COOKIE}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
  if (process.env.NODE_ENV === "production") parts.push("Secure");
  return parts.join("; ");
}

/** The raw session token from the `Cookie` header of a request, if any. */
export function readSessionToken(req: Request): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === SESSION_COOKIE) {
      return part.slice(separator + 1).trim() || undefined;
    }
  }
  return undefined;
}
