import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as itemModule from "@/app/api/owners/[id]/route";
import * as collectionModule from "@/app/api/owners/route";
import { bootstrapDb, getRegisteredModels } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Owner } from "@/server/models/owner";
import { ownerService } from "@/server/services/owner-service";
import { ROLES, type Role } from "@/shared/roles";
import { assertSafeDatabaseName, closeTestDb, connectTestDb, DEFAULT_TEST_URI, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createUser, loginCookie } from "../helpers/users";

const { DELETE, GET: getOne, PATCH } = itemModule;
const { GET: listRoute, POST } = collectionModule;

beforeAll(async () => {
  // A never-seeded, empty database: dropped over a separate connection before the app connects.
  const uri = process.env.TEST_MONGODB_URI ?? DEFAULT_TEST_URI;
  assertSafeDatabaseName(uri);
  const cleaner = await mongoose.createConnection(uri).asPromise();
  await cleaner.dropDatabase();
  await cleaner.close();

  await connectTestDb();
});

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await closeTestDb();
});

async function cookieFor(role: Role, ownerId?: string): Promise<string> {
  return loginCookie(await createUser(role, { ownerId }));
}

const list = (cookie?: string, query = "") => invoke(listRoute, { path: `/api/owners${query}`, cookie });
const create = (cookie: string | undefined, body: unknown) =>
  invoke(POST, { method: "POST", path: "/api/owners", cookie, body });
const read = (cookie: string | undefined, id: string) =>
  invoke(getOne, { path: `/api/owners/${id}`, cookie, params: { id } });
const patch = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(PATCH, { method: "PATCH", path: `/api/owners/${id}`, cookie, params: { id }, body });
const remove = (cookie: string | undefined, id: string) =>
  invoke(DELETE, { method: "DELETE", path: `/api/owners/${id}`, cookie, params: { id } });

const missingId = () => String(new mongoose.Types.ObjectId());

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;
const names = (res: InvokeResult) => (res.json as { items: { fullName: string }[] }).items.map((o) => o.fullName);

async function seedOwner(fullName: string, phone: string, extra: Record<string, unknown> = {}): Promise<string> {
  const owner = await Owner.create({ fullName, phone, ...extra });
  return String(owner._id);
}

describe("registration and indexes", () => {
  it("registers Owner and creates its phone and fullName indexes with bootstrapDb() on a never-seeded database", async () => {
    expect(getRegisteredModels().map((model) => model.modelName)).toContain("Owner");

    await bootstrapDb();
    const keys = (await Owner.collection.indexes()).map((index) => Object.keys(index.key).join(","));
    expect(keys).toContain("phone");
    expect(keys).toContain("fullName");
  });
});

describe("Administrator", () => {
  it("creates, reads, lists, updates and soft-deletes an owner", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);

    const created = await create(cookie, { fullName: "  Ada Lovelace ", phone: "(555) 123-4567", email: "Ada@Example.com" });
    expect(created.status).toBe(201);
    const view = created.json as Record<string, unknown>;
    expect(view).toMatchObject({ fullName: "Ada Lovelace", phone: "5551234567", email: "ada@example.com" });
    expect(Object.keys(view).sort()).toEqual(["createdAt", "email", "fullName", "id", "phone", "updatedAt"]);
    const id = view.id as string;

    expect((await read(cookie, id)).json).toEqual(view);
    expect((await list(cookie)).json).toMatchObject({ items: [view], total: 1, page: 1, pageSize: 20 });

    const updated = await patch(cookie, id, { fullName: "Ada King", phone: "+44 20 7946 0958" });
    expect(updated.status).toBe(200);
    expect(updated.json).toMatchObject({ id, fullName: "Ada King", phone: "+442079460958", email: "ada@example.com" });

    const cleared = await patch(cookie, id, { email: null });
    expect(cleared.status).toBe(200);
    expect(cleared.json).not.toHaveProperty("email");
    expect(await Owner.findById(id).lean()).not.toHaveProperty("email");

    const deleted = await remove(cookie, id);
    expect(deleted.status).toBe(204);
    expect(deleted.text).toBe("");
  });

  it("stores the phone normalised, whatever format was sent", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    for (const phone of ["(555) 123-4567", "555.123.4567", "555 123 4567", "5551234567"]) {
      const res = await create(cookie, { fullName: "Same Phone", phone });
      expect(res.status).toBe(201);
      expect(res.json).toMatchObject({ phone: "5551234567" });
    }
    const stored = await Owner.find().lean();
    expect(stored.map((owner) => owner.phone)).toEqual(Array(4).fill("5551234567"));
  });

  it("answers 400 with per-field errors for invalid input", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);

    const badEmail = await create(cookie, { fullName: "Ada", phone: "5551234567", email: "not-an-email" });
    expectProblem(badEmail, 400);
    expect(fieldErrors(badEmail)).toHaveProperty("email");

    const everything = await create(cookie, { fullName: "  ", phone: "12", email: "x" });
    expectProblem(everything, 400);
    expect(Object.keys(fieldErrors(everything)).sort()).toEqual(["email", "fullName", "phone"]);

    const letters = await create(cookie, { fullName: "Ada", phone: "call me" });
    expect(fieldErrors(letters)).toHaveProperty("phone");

    const missing = await create(cookie, {});
    expect(Object.keys(fieldErrors(missing)).sort()).toEqual(["fullName", "phone"]);

    for (const extra of [{ ownerId: missingId() }, { deletedAt: null }, { isDeleted: true }, { id: missingId() }]) {
      expectProblem(await create(cookie, { fullName: "Ada", phone: "5551234567", ...extra }), 400);
    }
    expectProblem(await invoke(POST, { method: "POST", path: "/api/owners", cookie, rawBody: "{nope" }), 400);
    expect(await Owner.countDocuments()).toBe(0);
  });

  it("answers 400 for an invalid update, id or query, and 404 for an unknown id", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const id = await seedOwner("Ada", "5551234567");

    expectProblem(await patch(cookie, id, {}), 400);
    expectProblem(await patch(cookie, id, { email: "nope" }), 400);
    expect(fieldErrors(await patch(cookie, id, { phone: "1" }))).toHaveProperty("phone");
    expectProblem(await patch(cookie, id, { deletedAt: null }), 400);
    expectProblem(await read(cookie, "not-an-id"), 400);
    expectProblem(await list(cookie, "?page=0"), 400);
    expectProblem(await list(cookie, "?includeDeleted=true"), 400);

    expectProblem(await read(cookie, missingId()), 404);
    expectProblem(await patch(cookie, missingId(), { fullName: "X" }), 404);
    expectProblem(await remove(cookie, missingId()), 404);
  });

  it("finds owners by name or phone in any format, matching text literally, and paginates", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    await seedOwner("Ada Lovelace", "5551234567");
    await seedOwner("Grace Hopper", "+442079460958");
    await seedOwner("Alan (Turing)", "5559876543");
    await seedOwner("Zed", "5550000000");

    expect(names(await list(cookie))).toEqual(["Ada Lovelace", "Alan (Turing)", "Grace Hopper", "Zed"]);
    expect(names(await list(cookie, "?q=LOVE"))).toEqual(["Ada Lovelace"]);
    expect(names(await list(cookie, "?q=(555)%20123"))).toEqual(["Ada Lovelace"]);
    expect(names(await list(cookie, "?q=555.987"))).toEqual(["Alan (Turing)"]);
    expect(names(await list(cookie, "?q=%2B44%2020"))).toEqual(["Grace Hopper"]);
    expect(names(await list(cookie, "?q=(Turing)"))).toEqual(["Alan (Turing)"]);
    expect(names(await list(cookie, "?q=.*"))).toEqual([]);

    const page2 = await list(cookie, "?pageSize=2&page=2");
    expect(page2.json).toMatchObject({ total: 4, page: 2, pageSize: 2 });
    expect(names(page2)).toEqual(["Grace Hopper", "Zed"]);
  });
});

describe("soft delete", () => {
  it("hides the owner from lists and GET, keeps the record, and answers 404 afterwards", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const keep = await seedOwner("Keep", "5550000001");
    const gone = await seedOwner("Gone", "5550000002");

    expect((await remove(cookie, gone)).status).toBe(204);

    expect(names(await list(cookie))).toEqual(["Keep"]);
    expect(names(await list(cookie, "?q=Gone"))).toEqual([]);
    expect(names(await list(cookie, "?q=5550000002"))).toEqual([]);
    const unknown = await read(cookie, missingId());
    const hidden = await read(cookie, gone);
    expectProblem(hidden, 404);
    expect(hidden.json).toEqual(unknown.json);
    expect((await read(cookie, keep)).status).toBe(200);

    // Repeated delete, update and delete of a soft-deleted owner are 404 too.
    expectProblem(await remove(cookie, gone), 404);
    expectProblem(await patch(cookie, gone, { fullName: "Back" }), 404);

    // The document is kept, with the marker and its mirror.
    const stored = await Owner.findById(gone).lean();
    expect(stored).toMatchObject({ fullName: "Gone", isDeleted: true });
    expect(stored?.deletedAt).toBeInstanceOf(Date);
    expect(await Owner.findById(keep).lean()).toMatchObject({ isDeleted: false, deletedAt: null });
  });

  it("resolves a soft-deleted owner through getIncludingDeleted, and an active one without a marker", async () => {
    const active = await seedOwner("Active", "5550000001");
    const deleted = await seedOwner("Deleted", "5550000002");
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    await remove(cookie, deleted);

    expect(await ownerService.getIncludingDeleted(active)).toMatchObject({ id: active, fullName: "Active", deletedAt: null });
    const historical = await ownerService.getIncludingDeleted(deleted);
    expect(historical).toMatchObject({ id: deleted, fullName: "Deleted", phone: "5550000002" });
    expect(typeof historical?.deletedAt).toBe("string");
    expect(await ownerService.getIncludingDeleted(missingId())).toBeNull();
    expect(await ownerService.getIncludingDeleted("not-an-id")).toBeNull();
  });
});

describe("Veterinarian", () => {
  it("reads every owner but cannot create, update or delete (403, before the resource is loaded)", async () => {
    const cookie = await cookieFor(ROLES.VETERINARIAN);
    const id = await seedOwner("Ada", "5551234567");
    await seedOwner("Grace", "5559876543");

    expect(names(await list(cookie))).toEqual(["Ada", "Grace"]);
    expect((await read(cookie, id)).status).toBe(200);
    expectProblem(await read(cookie, missingId()), 404);

    expectProblem(await create(cookie, { fullName: "New", phone: "5551112222" }), 403);
    expectProblem(await create(cookie, {}), 403);
    for (const target of [id, missingId(), "not-an-id"]) {
      expectProblem(await patch(cookie, target, { fullName: "Changed" }), 403);
      expectProblem(await remove(cookie, target), 403);
    }
    expect(await Owner.findById(id).lean()).toMatchObject({ fullName: "Ada", isDeleted: false });
    expect(await Owner.countDocuments()).toBe(2);
  });
});

describe("Pet Owner", () => {
  it("reads only the own record: a foreign id is 404 with the same body as an unknown id", async () => {
    const a = await seedOwner("Owner A", "5550000001");
    const b = await seedOwner("Owner B", "5550000002");
    const cookie = await cookieFor(ROLES.PET_OWNER, a);

    const own = await read(cookie, a);
    expect(own.status).toBe(200);
    expect(own.json).toMatchObject({ id: a, fullName: "Owner A", phone: "5550000001" });

    const foreign = await read(cookie, b);
    expectProblem(foreign, 404);
    expect(foreign.json).toEqual((await read(cookie, missingId())).json);
  });

  it("receives only the own record in the list, whatever the query", async () => {
    const a = await seedOwner("Owner A", "5550000001");
    await seedOwner("Owner B", "5550000002");
    const cookie = await cookieFor(ROLES.PET_OWNER, a);

    const all = await list(cookie);
    expect(all.json).toMatchObject({ total: 1, items: [{ id: a }] });
    expect(names(await list(cookie, "?q=Owner"))).toEqual(["Owner A"]);
    expect(names(await list(cookie, "?q=Owner%20B"))).toEqual([]);
    expect(names(await list(cookie, "?q=5550000002"))).toEqual([]);
  });

  it("gets 403 on create, update and delete, for existing and non-existing ids and before validation", async () => {
    const a = await seedOwner("Owner A", "5550000001");
    const b = await seedOwner("Owner B", "5550000002");
    const cookie = await cookieFor(ROLES.PET_OWNER, a);

    expectProblem(await create(cookie, { fullName: "New", phone: "5551112222" }), 403);
    expectProblem(await create(cookie, { nonsense: true }), 403);
    for (const target of [a, b, missingId(), "not-an-id"]) {
      expectProblem(await patch(cookie, target, { fullName: "Changed" }), 403);
      expectProblem(await patch(cookie, target, {}), 403);
      expectProblem(await remove(cookie, target), 403);
    }
    expect(await Owner.countDocuments({ isDeleted: false })).toBe(2);
    expect(await Owner.findById(a).lean()).toMatchObject({ fullName: "Owner A" });
  });

  it("no longer sees the own record once it is soft-deleted", async () => {
    const a = await seedOwner("Owner A", "5550000001");
    const cookie = await cookieFor(ROLES.PET_OWNER, a);
    await remove(await cookieFor(ROLES.ADMINISTRATOR), a);

    expectProblem(await read(cookie, a), 404);
    expect((await list(cookie)).json).toMatchObject({ total: 0, items: [] });
  });

  it("fails closed when the login has no matching Owner", async () => {
    await seedOwner("Owner B", "5550000002");
    const cookie = await cookieFor(ROLES.PET_OWNER);
    expect((await list(cookie)).json).toMatchObject({ total: 0, items: [] });
  });
});

describe("401", () => {
  it("answers 401 problem+json without a session or with a bad one, on every endpoint", async () => {
    const id = await seedOwner("Ada", "5551234567");
    const bad = "vc_session=garbage";
    for (const cookie of [undefined, bad]) {
      expectProblem(await list(cookie), 401);
      expectProblem(await create(cookie, { fullName: "X", phone: "5551234567" }), 401);
      expectProblem(await read(cookie, id), 401);
      expectProblem(await patch(cookie, id, { fullName: "X" }), 401);
      expectProblem(await remove(cookie, id), 401);
    }
    expect(await Owner.findById(id).lean()).toMatchObject({ fullName: "Ada", isDeleted: false });
  });
});

describe("routes", () => {
  it("exposes only list/create and get/update/delete (DELETE is a soft delete)", () => {
    expect(Object.keys(collectionModule).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(["GET", "POST"]);
    expect(Object.keys(itemModule).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(["DELETE", "GET", "PATCH"]);
  });
});
