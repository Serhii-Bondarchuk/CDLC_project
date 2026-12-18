import { SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvCache } from "@/server/env";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  clearedSessionCookie,
  readSessionToken,
  sessionCookie,
  signSession,
  verifySession,
} from "./session";

const SECRET = "unit-test-secret-0123456789abcdefghij";
const OTHER_SECRET = "another-secret-0123456789abcdefghijkl";
const claims = { userId: "64b000000000000000000001", role: "Administrator" } as const;
const key = new TextEncoder().encode(SECRET);

const decodePart = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
const encodePart = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  resetEnvCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe("signSession / verifySession", () => {
  it("round-trips the claims", async () => {
    const token = await signSession(claims);
    expect(await verifySession(token)).toEqual(claims);
  });

  it("uses HS256 and an 8 hour lifetime", async () => {
    const token = await signSession(claims, { now: new Date("2026-12-18T10:00:00Z") });
    const [header, payload] = token.split(".").slice(0, 2).map(decodePart);
    expect(header.alg).toBe("HS256");
    expect(payload.sub).toBe(claims.userId);
    expect(payload.exp - payload.iat).toBe(SESSION_MAX_AGE_SECONDS);
    expect(SESSION_MAX_AGE_SECONDS).toBe(8 * 3600);
  });

  it("rejects an expired token", async () => {
    const token = await signSession(claims, { now: new Date(Date.now() - 9 * 3600 * 1000) });
    expect(await verifySession(token)).toBeNull();
  });

  it("accepts a token that is still inside its lifetime", async () => {
    const token = await signSession(claims, { now: new Date(Date.now() - 7 * 3600 * 1000) });
    expect(await verifySession(token)).toEqual(claims);
  });

  it("rejects a tampered payload", async () => {
    const token = await signSession(claims);
    const [header, , signature] = token.split(".");
    const forged = encodePart({ sub: claims.userId, role: "Administrator", exp: 9999999999 });
    expect(await verifySession(`${header}.${forged}.${signature}`)).toBeNull();
  });

  it("rejects a flipped signature", async () => {
    const token = await signSession(claims);
    const [header, payload, signature] = token.split(".");
    const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
    expect(await verifySession(`${header}.${payload}.${flipped}`)).toBeNull();
  });

  it("rejects a token signed with another secret", async () => {
    const token = await signSession(claims, { secret: OTHER_SECRET });
    expect(await verifySession(token)).toBeNull();
  });

  it("rejects an unsigned (alg none) token", async () => {
    const token = `${encodePart({ alg: "none", typ: "JWT" })}.${encodePart({ sub: claims.userId, role: "Administrator", exp: 9999999999 })}.`;
    expect(await verifySession(token)).toBeNull();
  });

  it("rejects a token signed with another algorithm", async () => {
    const token = await new SignJWT({ role: "Administrator" })
      .setProtectedHeader({ alg: "HS512" })
      .setSubject(claims.userId)
      .setExpirationTime("1h")
      .sign(key);
    expect(await verifySession(token)).toBeNull();
  });

  it("rejects a token without expiry, subject or a known role", async () => {
    const header = { alg: "HS256" };
    const noExp = await new SignJWT({ role: "Administrator" }).setProtectedHeader(header).setSubject(claims.userId).sign(key);
    const noSub = await new SignJWT({ role: "Administrator" }).setProtectedHeader(header).setExpirationTime("1h").sign(key);
    const badRole = await new SignJWT({ role: "Root" }).setProtectedHeader(header).setSubject(claims.userId).setExpirationTime("1h").sign(key);
    expect(await verifySession(noExp)).toBeNull();
    expect(await verifySession(noSub)).toBeNull();
    expect(await verifySession(badRole)).toBeNull();
  });

  it.each(["", "not-a-jwt", "a.b.c", "....", "x".repeat(2000)])("rejects garbage %j", async (token) => {
    expect(await verifySession(token)).toBeNull();
  });
});

describe("session cookie", () => {
  it("is HttpOnly, SameSite=Lax, path / and lives 8 hours", () => {
    const cookie = sessionCookie("tok");
    expect(cookie).toContain(`${SESSION_COOKIE}=tok`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain(`Max-Age=${SESSION_MAX_AGE_SECONDS}`);
  });

  it("is Secure in production only", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(sessionCookie("tok")).not.toContain("Secure");
    vi.stubEnv("NODE_ENV", "production");
    expect(sessionCookie("tok")).toContain("Secure");
    expect(clearedSessionCookie()).toContain("Secure");
  });

  it("is cleared by an empty value that expires at once", () => {
    const cookie = clearedSessionCookie();
    expect(cookie).toContain(`${SESSION_COOKIE}=;`);
    expect(cookie).toContain("Max-Age=0");
    expect(cookie).toContain("Expires=Thu, 01 Jan 1970");
    expect(cookie).toContain("HttpOnly");
  });
});

describe("readSessionToken", () => {
  const withCookie = (cookie?: string) =>
    new Request("http://localhost/", cookie ? { headers: { cookie } } : undefined);

  it("finds the token among other cookies", () => {
    expect(readSessionToken(withCookie(`a=1; ${SESSION_COOKIE}=abc.def.ghi; b=2`))).toBe("abc.def.ghi");
  });

  it("returns undefined without a cookie, without the session cookie or with an empty one", () => {
    expect(readSessionToken(withCookie())).toBeUndefined();
    expect(readSessionToken(withCookie("a=1; b=2"))).toBeUndefined();
    expect(readSessionToken(withCookie(`${SESSION_COOKIE}=`))).toBeUndefined();
    expect(readSessionToken(withCookie("garbage"))).toBeUndefined();
  });

  it("does not match a cookie whose name merely ends with the session name", () => {
    expect(readSessionToken(withCookie(`x${SESSION_COOKIE}=nope`))).toBeUndefined();
  });
});
