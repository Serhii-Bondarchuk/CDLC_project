import mongoose from "mongoose";
import { SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";
import { GET as meRoute } from "@/app/api/auth/me/route";
import { requireActor } from "@/server/auth/actor";
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS } from "@/server/auth/session";
import { bootstrapDb, getRegisteredModels } from "@/server/db/models";
import { getEnv } from "@/server/env";
import { UnauthorizedError } from "@/server/http/errors";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Employee } from "@/server/models/employee";
import { User } from "@/server/models/user";
import { ROLES } from "@/shared/roles";
import { closeTestDb, connectTestDb, dropTestDb, resetDb } from "../helpers/db";
import { invoke } from "../helpers/invoke";
import { createUser, loginCookie, type TestUser } from "../helpers/users";

beforeAll(async () => {
  await connectTestDb();
});

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await closeTestDb();
});

const login = (email: string, password: string) =>
  invoke(loginRoute, { method: "POST", path: "/api/auth/login", body: { email, password } });

const me = (cookie?: string) => invoke(meRoute, { path: "/api/auth/me", cookie });

/** The `name=value` pair of a `Set-Cookie` header, as a browser would send it back. */
function cookieFrom(headers: Headers): string {
  const setCookie = headers.get("set-cookie");
  if (!setCookie) throw new Error("no Set-Cookie header");
  return setCookie.split(";")[0];
}

describe("POST /api/auth/login", () => {
  it("sets an HttpOnly SameSite=Lax session cookie and returns the user without secrets", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR, { fullName: "Alex Admin" });

    const res = await login(admin.email, admin.password);

    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain(`Max-Age=${SESSION_MAX_AGE_SECONDS}`);
    expect(res.json).toEqual({
      id: admin.id,
      email: admin.email,
      role: ROLES.ADMINISTRATOR,
      fullName: "Alex Admin",
      employeeId: admin.employeeId,
    });
    expect(res.text).not.toMatch(/passwordHash|\$2[aby]\$/);
  });

  it("matches the e-mail case-insensitively", async () => {
    const vet = await createUser(ROLES.VETERINARIAN, { email: "vet@clinic.test" });
    expect((await login("  VET@Clinic.Test ", vet.password)).status).toBe(200);
  });

  it("logs a Pet Owner in with ownerId and no fullName", async () => {
    const owner = await createUser(ROLES.PET_OWNER);
    const res = await login(owner.email, owner.password);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ id: owner.id, email: owner.email, role: ROLES.PET_OWNER, ownerId: owner.ownerId });
  });

  it("gives the same generic 401 for an unknown e-mail and a wrong password", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR);

    const unknown = await login("nobody@clinic.test", "whatever-1");
    const wrong = await login(admin.email, "wrong-password");

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE);
    expect(unknown.text).toBe(wrong.text);
    expect(unknown.headers.get("set-cookie")).toBeNull();
    expect(wrong.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a deactivated user with the same generic 401", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR);
    const inactive = await createUser(ROLES.ADMINISTRATOR, { active: false });

    const res = await login(inactive.email, inactive.password);
    const reference = await login(admin.email, "wrong-password");

    expect(res.status).toBe(401);
    expect(res.text).toBe(reference.text);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a user whose employee is deactivated", async () => {
    const vet = await createUser(ROLES.VETERINARIAN, { employeeActive: false });
    const res = await login(vet.email, vet.password);
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it.each([
    ["a malformed e-mail", { email: "nope", password: "x" }, "email"],
    ["a missing password", { email: "a@b.co" }, "password"],
    ["an empty password", { email: "a@b.co", password: "" }, "password"],
  ])("answers 400 with per-field errors for %s", async (_label, body, field) => {
    const res = await invoke(loginRoute, { method: "POST", path: "/api/auth/login", body });
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE);
    expect((res.json as { errors: Record<string, string[]> }).errors[field]).toBeDefined();
  });

  it("answers 400 for malformed JSON and for unknown keys", async () => {
    const malformed = await invoke(loginRoute, { method: "POST", path: "/api/auth/login", rawBody: "{nope" });
    const extra = await invoke(loginRoute, {
      method: "POST",
      path: "/api/auth/login",
      body: { email: "a@b.co", password: "x", role: "Administrator" },
    });
    expect(malformed.status).toBe(400);
    expect(extra.status).toBe(400);
  });
});

describe("password storage", () => {
  it("stores a bcrypt hash, never the password, and never selects it by default", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR);

    const raw = await User.collection.findOne({ _id: new mongoose.Types.ObjectId(admin.id) });
    expect(raw?.passwordHash).toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(JSON.stringify(raw)).not.toContain(admin.password);

    const loaded = await User.findById(admin.id).lean();
    expect(loaded).not.toHaveProperty("passwordHash");
  });
});

describe("GET /api/auth/me", () => {
  it("returns the role and identity for a valid session cookie", async () => {
    const vet = await createUser(ROLES.VETERINARIAN, { fullName: "Vera Vet" });

    const res = await me(await loginCookie(vet));

    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      id: vet.id,
      email: vet.email,
      role: ROLES.VETERINARIAN,
      fullName: "Vera Vet",
      employeeId: vet.employeeId,
    });
    expect(res.text).not.toMatch(/passwordHash|\$2[aby]\$/);
  });

  it("accepts the cookie handed out by login", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR);
    const loggedIn = await login(admin.email, admin.password);

    const res = await me(cookieFrom(loggedIn.headers));

    expect(res.status).toBe(200);
    expect((res.json as { role: string }).role).toBe(ROLES.ADMINISTRATOR);
  });

  it("answers 401 problem+json without a cookie", async () => {
    const res = await me();
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE);
    expect(res.json).toMatchObject({ status: 401, title: "Unauthorized" });
  });

  it("answers 401 for a tampered cookie", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR);
    const cookie = await loginCookie(admin);
    const [name, token] = [cookie.slice(0, cookie.indexOf("=")), cookie.slice(cookie.indexOf("=") + 1)];
    const [header, , signature] = token.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: admin.id, role: ROLES.ADMINISTRATOR, exp: 9_999_999_999 }),
    ).toString("base64url");

    expect((await me(`${name}=${header}.${forgedPayload}.${signature}`)).status).toBe(401);
    expect((await me(`${name}=${token}x`)).status).toBe(401);
    expect((await me(`${name}=garbage`)).status).toBe(401);
  });

  it("answers 401 for a cookie signed with another secret", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR);
    const token = await new SignJWT({ role: admin.role })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(admin.id)
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode(`${getEnv().AUTH_SECRET}-other`));
    expect((await me(`${SESSION_COOKIE}=${token}`)).status).toBe(401);
  });

  it("answers 401 for an expired cookie", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR);
    const expired = await loginCookie(admin, { now: new Date(Date.now() - 9 * 3600 * 1000) });
    const fresh = await loginCookie(admin);

    expect((await me(expired)).status).toBe(401);
    expect((await me(fresh)).status).toBe(200);
  });

  it("answers 401 for a valid signature whose user does not exist or whose id is not an ObjectId", async () => {
    const ghost = { id: String(new mongoose.Types.ObjectId()), role: ROLES.ADMINISTRATOR };
    const malformed = { id: "not-an-object-id", role: ROLES.ADMINISTRATOR };

    expect((await me(await loginCookie(ghost))).status).toBe(401);
    expect((await me(await loginCookie(malformed))).status).toBe(401);
  });

  it("takes the role from the database, not from the token", async () => {
    const vet = await createUser(ROLES.VETERINARIAN);
    const cookie = await loginCookie({ id: vet.id, role: ROLES.ADMINISTRATOR });

    const res = await me(cookie);

    expect(res.status).toBe(200);
    expect((res.json as { role: string }).role).toBe(ROLES.VETERINARIAN);
  });
});

describe("POST /api/auth/logout", () => {
  it("clears the cookie", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR);

    const res = await invoke(logoutRoute, { method: "POST", path: "/api/auth/logout", cookie: await loginCookie(admin) });

    expect(res.status).toBe(204);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE}=;`);
    expect(setCookie).toContain("Max-Age=0");
    expect(setCookie).toContain("HttpOnly");
  });

  it("works without a session", async () => {
    const res = await invoke(logoutRoute, { method: "POST", path: "/api/auth/logout" });
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});

describe("deactivation ends access (BE-4)", () => {
  async function expectSessionAndLoginRefused(user: TestUser, cookie: string) {
    const session = await me(cookie);
    expect(session.status).toBe(401);
    expect(session.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE);
    expect((await login(user.email, user.password)).status).toBe(401);
  }

  it("deactivating the employee after login makes the existing session answer 401 and blocks a new login", async () => {
    const vet = await createUser(ROLES.VETERINARIAN);
    const cookie = cookieFrom((await login(vet.email, vet.password)).headers);
    expect((await me(cookie)).status).toBe(200);

    await Employee.updateOne({ _id: vet.employeeId }, { $set: { active: false } });

    await expectSessionAndLoginRefused(vet, cookie);
  });

  it("deactivating the user does the same", async () => {
    const admin = await createUser(ROLES.ADMINISTRATOR);
    const cookie = cookieFrom((await login(admin.email, admin.password)).headers);
    expect((await me(cookie)).status).toBe(200);

    await User.updateOne({ _id: admin.id }, { $set: { active: false } });

    await expectSessionAndLoginRefused(admin, cookie);
  });

  it("reactivating restores access", async () => {
    const vet = await createUser(ROLES.VETERINARIAN);
    const cookie = await loginCookie(vet);
    await Employee.updateOne({ _id: vet.employeeId }, { $set: { active: false } });
    expect((await me(cookie)).status).toBe(401);

    await Employee.updateOne({ _id: vet.employeeId }, { $set: { active: true } });

    expect((await me(cookie)).status).toBe(200);
  });

  it("answers 401 when the linked employee no longer exists", async () => {
    const vet = await createUser(ROLES.VETERINARIAN);
    await Employee.deleteOne({ _id: vet.employeeId });
    expect((await me(await loginCookie(vet))).status).toBe(401);
  });
});

describe("requireActor", () => {
  it("returns the actor of staff and of a Pet Owner", async () => {
    const vet = await createUser(ROLES.VETERINARIAN);
    const owner = await createUser(ROLES.PET_OWNER);
    const request = async (user: TestUser) =>
      new Request("http://localhost/api/x", { headers: { cookie: await loginCookie(user) } });

    expect(await requireActor(await request(vet))).toEqual({
      userId: vet.id,
      role: ROLES.VETERINARIAN,
      employeeId: vet.employeeId,
    });
    expect(await requireActor(await request(owner))).toEqual({
      userId: owner.id,
      role: ROLES.PET_OWNER,
      ownerId: owner.ownerId,
    });
  });

  it("throws UnauthorizedError without a session", async () => {
    await expect(requireActor(new Request("http://localhost/api/x"))).rejects.toBeInstanceOf(UnauthorizedError);
  });
});

describe("models", () => {
  it("rejects a staff user without an employee and a Pet Owner with an employee", async () => {
    const hash = "$2b$04$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234";
    await expect(
      User.create({ email: "a@clinic.test", passwordHash: hash, role: ROLES.ADMINISTRATOR }),
    ).rejects.toThrow(/employeeId/);
    await expect(
      User.create({ email: "b@clinic.test", passwordHash: hash, role: ROLES.PET_OWNER }),
    ).rejects.toThrow(/ownerId/);
    await expect(
      User.create({
        email: "c@clinic.test",
        passwordHash: hash,
        role: ROLES.PET_OWNER,
        ownerId: new mongoose.Types.ObjectId(),
        employeeId: new mongoose.Types.ObjectId(),
      }),
    ).rejects.toThrow(/employeeId/);
  });

  it("rejects a specialization on an Administrator and a non-integer rate", async () => {
    await expect(
      Employee.create({ fullName: "A", role: ROLES.ADMINISTRATOR, specialization: "surgeon" }),
    ).rejects.toThrow(/specialization/);
    await expect(Employee.create({ fullName: "B", role: ROLES.VETERINARIAN, rate: 12.5 })).rejects.toThrow(/rate/);
  });
});

describe("start-up indexes", () => {
  it("registers Employee and User, and neither disables autoIndex", () => {
    const names = getRegisteredModels().map((model) => model.modelName);
    expect(names).toEqual(expect.arrayContaining(["Employee", "User"]));
    expect(User.schema.get("autoIndex")).not.toBe(false);
    expect(Employee.schema.get("autoIndex")).not.toBe(false);
  });

  it("creates the unique User.email index with bootstrapDb() on a database that was never seeded", async () => {
    await dropTestDb();
    expect(await mongoose.connection.db?.listCollections({ name: "users" }).toArray()).toEqual([]);

    await bootstrapDb();

    const indexes = await User.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: { email: 1 }, unique: true })]),
    );
    expect(await Employee.collection.indexes()).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: { role: 1, active: 1 } })]),
    );

    // The index is real: the second user with the same e-mail is refused by MongoDB.
    await createUser(ROLES.ADMINISTRATOR, { email: "dup@clinic.test" });
    await expect(createUser(ROLES.ADMINISTRATOR, { email: "DUP@clinic.test" })).rejects.toMatchObject({
      code: 11000,
    });
  });
});
