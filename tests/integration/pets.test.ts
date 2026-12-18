import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as itemModule from "@/app/api/pets/[id]/route";
import * as collectionModule from "@/app/api/pets/route";
import { softDeletePatch } from "@/server/db/soft-delete";
import { bootstrapDb, getRegisteredModels } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Owner } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { petService } from "@/server/services/pet-service";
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
  await bootstrapDb();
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

const list = (cookie?: string, query = "") => invoke(listRoute, { path: `/api/pets${query}`, cookie });
const create = (cookie: string | undefined, body: unknown) =>
  invoke(POST, { method: "POST", path: "/api/pets", cookie, body });
const read = (cookie: string | undefined, id: string) =>
  invoke(getOne, { path: `/api/pets/${id}`, cookie, params: { id } });
const patch = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(PATCH, { method: "PATCH", path: `/api/pets/${id}`, cookie, params: { id }, body });
const remove = (cookie: string | undefined, id: string) =>
  invoke(DELETE, { method: "DELETE", path: `/api/pets/${id}`, cookie, params: { id } });

const missingId = () => String(new mongoose.Types.ObjectId());

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;
const names = (res: InvokeResult) => (res.json as { items: { name: string }[] }).items.map((p) => p.name);
const viewOf = (res: InvokeResult) => res.json as Record<string, unknown>;

let ownerCounter = 0;
async function seedOwner(fullName = "Owner"): Promise<string> {
  ownerCounter += 1;
  const owner = await Owner.create({ fullName, phone: `555000${String(ownerCounter).padStart(4, "0")}` });
  return String(owner._id);
}

/** Direct insert: no HTTP and no service, for arranging data. */
async function seedPet(ownerId: string, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const pet = await Pet.create({ ownerId, name, species: "dog", weightKg: 10, ...extra });
  return String(pet._id);
}

/** The raw stored document, as MongoDB holds it. */
const rawPet = (id: string) => Pet.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });

describe("registration and indexes", () => {
  it("registers Pet; bootstrapDb() on a never-seeded (dropped) database leaves the partial unique chip index and keeps autoIndex", async () => {
    expect(getRegisteredModels().map((model) => model.modelName)).toContain("Pet");
    expect(Pet.schema.options.autoIndex).not.toBe(false);

    // beforeAll dropped the database before the app connected, so these indexes come from start-up.
    await bootstrapDb();
    const indexes = await Pet.collection.indexes();
    const chip = indexes.find((index) => index.name === "chipNumber_unique_active");
    expect(chip).toMatchObject({
      key: { chipNumber: 1 },
      unique: true,
      partialFilterExpression: { isDeleted: false, chipNumber: { $type: "string" } },
    });
    const keys = indexes.map((index) => Object.keys(index.key).join(","));
    expect(keys).toContain("name");
    expect(keys).toContain("ownerId");
  });
});

describe("Administrator", () => {
  it("creates, reads, lists, updates and soft-deletes a pet", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const ownerId = await seedOwner();

    const created = await create(cookie, {
      ownerId,
      name: "  Rex ",
      species: "dog",
      breed: "Beagle",
      sex: "male",
      dateOfBirth: "2020-05-01",
      weightKg: 12.5,
      coloring: "tricolour",
      chipNumber: " ab-123 ",
      tattooNumber: "T-9",
    });
    expect(created.status).toBe(201);
    const view = viewOf(created);
    expect(view).toMatchObject({
      ownerId,
      name: "Rex",
      species: "dog",
      breed: "Beagle",
      sex: "male",
      dateOfBirth: "2020-05-01T00:00:00.000Z",
      weightKg: 12.5,
      coloring: "tricolour",
      chipNumber: "AB-123",
      tattooNumber: "T-9",
    });
    expect(Object.keys(view).sort()).toEqual(
      ["breed", "chipNumber", "coloring", "createdAt", "dateOfBirth", "id", "name", "ownerId", "sex", "species", "tattooNumber", "updatedAt", "weightKg"].sort(),
    );
    const id = view.id as string;

    expect((await read(cookie, id)).json).toEqual(view);
    expect((await list(cookie)).json).toMatchObject({ items: [view], total: 1, page: 1, pageSize: 20 });

    const updated = await patch(cookie, id, { name: "Max", species: "cat", sex: "female", weightKg: 4.2, breed: null, dateOfBirth: null });
    expect(updated.status).toBe(200);
    expect(updated.json).toMatchObject({ id, name: "Max", species: "cat", sex: "female", weightKg: 4.2, chipNumber: "AB-123" });
    expect(updated.json).not.toHaveProperty("breed");
    expect(updated.json).not.toHaveProperty("dateOfBirth");
    expect(await rawPet(id)).not.toHaveProperty("breed");

    const deleted = await remove(cookie, id);
    expect(deleted.status).toBe(204);
    expect(deleted.text).toBe("");
  });

  it("defaults the sex to unknown and accepts the minimal body", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const ownerId = await seedOwner();
    const res = await create(cookie, { ownerId, name: "Tom", species: "cat", weightKg: 4 });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ sex: "unknown", weightKg: 4 });
    expect(Object.keys(viewOf(res)).sort()).toEqual(["createdAt", "id", "name", "ownerId", "sex", "species", "updatedAt", "weightKg"]);
  });

  it("answers 400 with per-field errors for invalid input", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const ownerId = await seedOwner();
    const ok = { ownerId, name: "Rex", species: "dog", weightKg: 10 };
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();

    expect(fieldErrors(await create(cookie, { ...ok, dateOfBirth: tomorrow }))).toHaveProperty("dateOfBirth");
    expect(fieldErrors(await create(cookie, { ...ok, weightKg: 0 }))).toHaveProperty("weightKg");
    expect(fieldErrors(await create(cookie, { ...ok, weightKg: -3 }))).toHaveProperty("weightKg");
    expect(fieldErrors(await create(cookie, { ...ok, species: "bird" }))).toHaveProperty("species");
    expect(fieldErrors(await create(cookie, { ...ok, sex: "other" }))).toHaveProperty("sex");
    expect(fieldErrors(await create(cookie, { ...ok, ownerId: "nope" }))).toHaveProperty("ownerId");

    const everything = await create(cookie, { ownerId, name: " ", species: "x", weightKg: "heavy" });
    expectProblem(everything, 400);
    expect(Object.keys(fieldErrors(everything)).sort()).toEqual(["name", "species", "weightKg"]);

    const missing = await create(cookie, {});
    expect(Object.keys(fieldErrors(missing)).sort()).toEqual(["name", "ownerId", "species", "weightKg"]);

    for (const extra of [{ deletedAt: null }, { isDeleted: true }, { id: missingId() }, { photo: missingId() }]) {
      expectProblem(await create(cookie, { ...ok, ...extra }), 400);
    }
    expectProblem(await invoke(POST, { method: "POST", path: "/api/pets", cookie, rawBody: "{nope" }), 400);
    expect(await Pet.countDocuments()).toBe(0);
  });

  it("answers 400 on ownerId when the owner does not exist or is soft-deleted", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const deleted = await seedOwner("Gone");
    await Owner.updateOne({ _id: deleted }, softDeletePatch(new Date()));

    for (const ownerId of [missingId(), deleted]) {
      const res = await create(cookie, { ownerId, name: "Rex", species: "dog", weightKg: 10 });
      expectProblem(res, 400);
      expect(fieldErrors(res)).toHaveProperty("ownerId");
    }
    expect(await Pet.countDocuments()).toBe(0);
  });

  it("answers 400 for an invalid update, id or query, and 404 for an unknown id", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const id = await seedPet(await seedOwner(), "Rex");

    expectProblem(await patch(cookie, id, {}), 400);
    expect(fieldErrors(await patch(cookie, id, { weightKg: 0 }))).toHaveProperty("weightKg");
    expect(fieldErrors(await patch(cookie, id, { dateOfBirth: "2999-01-01" }))).toHaveProperty("dateOfBirth");
    expectProblem(await patch(cookie, id, { species: "fish" }), 400);
    expectProblem(await patch(cookie, id, { ownerId: missingId() }), 400);
    expectProblem(await patch(cookie, id, { deletedAt: null }), 400);
    expectProblem(await read(cookie, "not-an-id"), 400);
    expectProblem(await list(cookie, "?page=0"), 400);
    expectProblem(await list(cookie, "?ownerId=x"), 400);
    expectProblem(await list(cookie, "?includeDeleted=true"), 400);

    expectProblem(await read(cookie, missingId()), 404);
    expectProblem(await patch(cookie, missingId(), { name: "X" }), 404);
    expectProblem(await remove(cookie, missingId()), 404);
  });

  it("filters by ownerId and q (name or chip, literally) and paginates", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const a = await seedOwner("A");
    const b = await seedOwner("B");
    await seedPet(a, "Rex", { chipNumber: "CHIP-1" });
    await seedPet(a, "Rexa (2)");
    await seedPet(b, "Tom", { chipNumber: "CHIP-2" });
    await seedPet(b, "Zed");

    expect(names(await list(cookie))).toEqual(["Rex", "Rexa (2)", "Tom", "Zed"]);
    expect(names(await list(cookie, `?ownerId=${a}`))).toEqual(["Rex", "Rexa (2)"]);
    expect(names(await list(cookie, `?ownerId=${b}&q=to`))).toEqual(["Tom"]);
    expect(names(await list(cookie, "?q=REX"))).toEqual(["Rex", "Rexa (2)"]);
    expect(names(await list(cookie, "?q=chip-2"))).toEqual(["Tom"]);
    expect(names(await list(cookie, "?q=(2)"))).toEqual(["Rexa (2)"]);
    expect(names(await list(cookie, "?q=.*"))).toEqual([]);
    expect(names(await list(cookie, `?ownerId=${missingId()}`))).toEqual([]);

    const page2 = await list(cookie, "?pageSize=3&page=2");
    expect(page2.json).toMatchObject({ total: 4, page: 2, pageSize: 3 });
    expect(names(page2)).toEqual(["Zed"]);
  });
});

describe("chip number", () => {
  it("rejects a duplicate chip among active pets with 409, whatever the case or spacing", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const ownerId = await seedOwner();
    const base = { ownerId, species: "dog", weightKg: 10 };

    expect((await create(cookie, { ...base, name: "First", chipNumber: "985112000111222" })).status).toBe(201);
    for (const chipNumber of ["985112000111222", "  985112000111222  ", "985112000111222 "]) {
      expectProblem(await create(cookie, { ...base, name: "Dup", chipNumber }), 409);
    }
    const lower = await create(cookie, { ...base, name: "Case", chipNumber: "ab-1" });
    expect(lower.status).toBe(201);
    expectProblem(await create(cookie, { ...base, name: "Case2", chipNumber: " AB-1" }), 409);
    expectProblem(await create(cookie, { ...base, name: "Case3", chipNumber: "Ab-1" }), 409);

    // The same applies to updates.
    const other = viewOf(await create(cookie, { ...base, name: "Other" })).id as string;
    expectProblem(await patch(cookie, other, { chipNumber: "985112000111222" }), 409);
    expectProblem(await patch(cookie, other, { chipNumber: " ab-1 " }), 409);
    expect(await rawPet(other)).not.toHaveProperty("chipNumber");
    expect(await Pet.countDocuments()).toBe(3);
  });

  it("stores the chip upper-cased and trimmed", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const res = await create(cookie, { ownerId: await seedOwner(), name: "Rex", species: "dog", weightKg: 10, chipNumber: "  x-9 " });
    expect(res.json).toMatchObject({ chipNumber: "X-9" });
    expect(await rawPet(viewOf(res).id as string)).toMatchObject({ chipNumber: "X-9" });
  });

  it("never stores an unset chip as an empty string: no, empty, blank and null chips coexist and leave the field absent", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const ownerId = await seedOwner();
    const base = { ownerId, species: "dog", weightKg: 10 };
    const ids: string[] = [];
    const bodies: Record<string, unknown>[] = [
      { name: "none" },
      { name: "empty", chipNumber: "" },
      { name: "blank", chipNumber: "   " },
      { name: "null", chipNumber: null },
      { name: "none2" },
      { name: "empty2", chipNumber: "" },
    ];
    for (const body of bodies) {
      const res = await create(cookie, { ...base, ...body });
      expect(res.status).toBe(201);
      expect(res.json).not.toHaveProperty("chipNumber");
      ids.push(viewOf(res).id as string);
    }
    for (const id of ids) expect(Object.keys((await rawPet(id)) ?? {})).not.toContain("chipNumber");
  });

  it("clears a chip by PATCH with an empty string, whitespace or null: the field is removed ($unset) and nothing collides", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const ownerId = await seedOwner();
    const withoutChip = await seedPet(ownerId, "NoChip");
    for (const [index, clear] of ["", "   ", null].entries()) {
      const id = await seedPet(ownerId, `Chipped${index}`, { chipNumber: `CLEAR-${index}` });
      expect(await rawPet(id)).toMatchObject({ chipNumber: `CLEAR-${index}` });

      const res = await patch(cookie, id, { chipNumber: clear });
      expect(res.status).toBe(200);
      expect(res.json).not.toHaveProperty("chipNumber");
      expect(Object.keys((await rawPet(id)) ?? {})).not.toContain("chipNumber");
    }
    expect(Object.keys((await rawPet(withoutChip)) ?? {})).not.toContain("chipNumber");
    // Setting an empty chip on a pet that has none is not a write of "" either.
    expect((await patch(cookie, withoutChip, { chipNumber: "" })).status).toBe(200);
    expect(Object.keys((await rawPet(withoutChip)) ?? {})).not.toContain("chipNumber");
    // The raw collection: a Mongoose query would run the chip setter on the filter value.
    expect(await Pet.collection.countDocuments({ chipNumber: "" })).toBe(0);
  });

  it("does not persist an empty or blank chip even when the model is written directly", async () => {
    const ownerId = await seedOwner();
    const ids = [
      await seedPet(ownerId, "a", { chipNumber: "" }),
      await seedPet(ownerId, "b", { chipNumber: "   " }),
      await seedPet(ownerId, "c", { chipNumber: null }),
      await seedPet(ownerId, "d", { chipNumber: undefined }),
      await seedPet(ownerId, "e"),
    ];
    for (const id of ids) expect(Object.keys((await rawPet(id)) ?? {})).not.toContain("chipNumber");
  });

  it("makes the chip reusable once its holder is soft-deleted, and lets deleted holders share it", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const ownerId = await seedOwner();
    const base = { ownerId, species: "dog", weightKg: 10, chipNumber: "REUSE-1" };

    const first = viewOf(await create(cookie, { ...base, name: "First" })).id as string;
    expectProblem(await create(cookie, { ...base, name: "Second" }), 409);

    expect((await remove(cookie, first)).status).toBe(204);
    const second = await create(cookie, { ...base, name: "Second" });
    expect(second.status).toBe(201);
    expect((await remove(cookie, viewOf(second).id as string)).status).toBe(204);
    expect((await create(cookie, { ...base, name: "Third" })).status).toBe(201);
    expect(await Pet.countDocuments({ chipNumber: "REUSE-1" })).toBe(3);
  });
});

describe("soft delete", () => {
  it("hides the pet from lists and GET, keeps the record, mirrors isDeleted with deletedAt, and answers 404 afterwards", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const ownerId = await seedOwner();
    const keep = await seedPet(ownerId, "Keep");
    const gone = await seedPet(ownerId, "Gone", { chipNumber: "GONE-1" });

    expect((await remove(cookie, gone)).status).toBe(204);

    expect(names(await list(cookie))).toEqual(["Keep"]);
    expect(names(await list(cookie, "?q=Gone"))).toEqual([]);
    expect(names(await list(cookie, "?q=GONE-1"))).toEqual([]);
    expect(names(await list(cookie, `?ownerId=${ownerId}`))).toEqual(["Keep"]);
    const unknown = await read(cookie, missingId());
    const hidden = await read(cookie, gone);
    expectProblem(hidden, 404);
    expect(hidden.json).toEqual(unknown.json);
    expect((await read(cookie, keep)).status).toBe(200);

    expectProblem(await remove(cookie, gone), 404);
    expectProblem(await patch(cookie, gone, { name: "Back" }), 404);

    const stored = await rawPet(gone);
    expect(stored).toMatchObject({ name: "Gone", isDeleted: true });
    expect(stored?.deletedAt).toBeInstanceOf(Date);
    expect(await rawPet(keep)).toMatchObject({ isDeleted: false, deletedAt: null });
  });

  it("keeps isDeleted in step with deletedAt for every stored pet", async () => {
    const cookie = await cookieFor(ROLES.ADMINISTRATOR);
    const ownerId = await seedOwner();
    for (const name of ["a", "b", "c"]) await seedPet(ownerId, name);
    const ids = (await Pet.find().lean()).map((pet) => String(pet._id));
    await remove(cookie, ids[0]);

    for (const pet of await Pet.collection.find().toArray()) {
      expect(pet.isDeleted).toBe(pet.deletedAt !== null);
    }
  });

  it("resolves a soft-deleted pet through getIncludingDeleted, and an active one without a marker", async () => {
    const ownerId = await seedOwner();
    const active = await seedPet(ownerId, "Active");
    const deleted = await seedPet(ownerId, "Deleted", { chipNumber: "DEL-1" });
    await remove(await cookieFor(ROLES.ADMINISTRATOR), deleted);

    expect(await petService.getIncludingDeleted(active)).toMatchObject({ id: active, name: "Active", deletedAt: null });
    const historical = await petService.getIncludingDeleted(deleted);
    expect(historical).toMatchObject({ id: deleted, name: "Deleted", chipNumber: "DEL-1", ownerId });
    expect(typeof historical?.deletedAt).toBe("string");
    expect(await petService.getIncludingDeleted(missingId())).toBeNull();
    expect(await petService.getIncludingDeleted("not-an-id")).toBeNull();
  });
});

describe("direct weight update", () => {
  it("lets the Administrator and the Veterinarian update weightKg directly", async () => {
    const id = await seedPet(await seedOwner(), "Rex");
    for (const role of [ROLES.ADMINISTRATOR, ROLES.VETERINARIAN]) {
      const res = await patch(await cookieFor(role), id, { weightKg: role === ROLES.ADMINISTRATOR ? 11 : 12.75 });
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({ id, weightKg: role === ROLES.ADMINISTRATOR ? 11 : 12.75 });
    }
    expect(await Pet.findById(id).lean()).toMatchObject({ weightKg: 12.75 });
  });

  it("setCurrentWeight writes the weight of an active pet and reports unknown or deleted pets", async () => {
    const ownerId = await seedOwner();
    const id = await seedPet(ownerId, "Rex");
    expect(await petService.setCurrentWeight(id, 15.5)).toBe(true);
    expect(await Pet.findById(id).lean()).toMatchObject({ weightKg: 15.5 });

    expect(await petService.setCurrentWeight(missingId(), 3)).toBe(false);
    expect(await petService.setCurrentWeight("not-an-id", 3)).toBe(false);
    const deleted = await seedPet(ownerId, "Deleted");
    await Pet.updateOne({ _id: deleted }, softDeletePatch(new Date()));
    expect(await petService.setCurrentWeight(deleted, 3)).toBe(false);
    expect(await Pet.findById(deleted).lean()).toMatchObject({ weightKg: 10 });

    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(petService.setCurrentWeight(id, bad)).rejects.toThrow(RangeError);
    }
    expect(await Pet.findById(id).lean()).toMatchObject({ weightKg: 15.5 });
  });
});

describe("Veterinarian", () => {
  it("reads every pet and changes only the weight: any other field is 403 after the scope check", async () => {
    const cookie = await cookieFor(ROLES.VETERINARIAN);
    const ownerId = await seedOwner();
    const id = await seedPet(ownerId, "Rex", { chipNumber: "VET-1" });
    await seedPet(ownerId, "Max");

    expect(names(await list(cookie))).toEqual(["Max", "Rex"]);
    expect((await read(cookie, id)).status).toBe(200);
    expectProblem(await read(cookie, missingId()), 404);

    expect((await patch(cookie, id, { weightKg: 20 })).status).toBe(200);
    for (const body of [{ name: "Changed" }, { weightKg: 21, name: "Changed" }, { chipNumber: "" }, { breed: null }, { species: "cat" }]) {
      expectProblem(await patch(cookie, id, body), 403);
    }
    expect(await Pet.findById(id).lean()).toMatchObject({ name: "Rex", weightKg: 20, chipNumber: "VET-1" });

    // Step order: 400 (invalid body) before 404, then 404 before the action-specific 403.
    expectProblem(await patch(cookie, id, { weightKg: 0 }), 400);
    expectProblem(await patch(cookie, id, {}), 400);
    expectProblem(await patch(cookie, missingId(), { name: "Changed" }), 404);
    expectProblem(await patch(cookie, missingId(), { weightKg: 5 }), 404);
  });

  it("cannot create or delete a pet (403, before the resource is loaded)", async () => {
    const cookie = await cookieFor(ROLES.VETERINARIAN);
    const ownerId = await seedOwner();
    const id = await seedPet(ownerId, "Rex");

    expectProblem(await create(cookie, { ownerId, name: "New", species: "dog", weightKg: 5 }), 403);
    expectProblem(await create(cookie, {}), 403);
    for (const target of [id, missingId(), "not-an-id"]) expectProblem(await remove(cookie, target), 403);
    expect(await Pet.countDocuments({ isDeleted: false })).toBe(1);
  });
});

describe("Pet Owner", () => {
  it("reads only the own pets: a foreign id is 404 with the same body as an unknown id", async () => {
    const a = await seedOwner("Owner A");
    const b = await seedOwner("Owner B");
    const mine = await seedPet(a, "Mine");
    const theirs = await seedPet(b, "Theirs");
    const cookie = await cookieFor(ROLES.PET_OWNER, a);

    const own = await read(cookie, mine);
    expect(own.status).toBe(200);
    expect(own.json).toMatchObject({ id: mine, name: "Mine", ownerId: a });

    const foreign = await read(cookie, theirs);
    expectProblem(foreign, 404);
    expect(foreign.json).toEqual((await read(cookie, missingId())).json);
  });

  it("receives only the own pets in the list, whatever the query", async () => {
    const a = await seedOwner("Owner A");
    const b = await seedOwner("Owner B");
    await seedPet(a, "Mine1");
    await seedPet(a, "Mine2");
    await seedPet(b, "Theirs", { chipNumber: "THEIRS-1" });
    const cookie = await cookieFor(ROLES.PET_OWNER, a);

    expect(names(await list(cookie))).toEqual(["Mine1", "Mine2"]);
    expect(names(await list(cookie, "?q=Theirs"))).toEqual([]);
    expect(names(await list(cookie, "?q=THEIRS-1"))).toEqual([]);
    expect(names(await list(cookie, `?ownerId=${b}`))).toEqual([]);
    expect(names(await list(cookie, `?ownerId=${a}`))).toEqual(["Mine1", "Mine2"]);
  });

  it("gets 403 on create, update and delete, for own, foreign, missing and malformed ids and before validation", async () => {
    const a = await seedOwner("Owner A");
    const b = await seedOwner("Owner B");
    const mine = await seedPet(a, "Mine");
    const theirs = await seedPet(b, "Theirs");
    const cookie = await cookieFor(ROLES.PET_OWNER, a);

    expectProblem(await create(cookie, { ownerId: a, name: "New", species: "dog", weightKg: 5 }), 403);
    expectProblem(await create(cookie, { nonsense: true }), 403);
    for (const target of [mine, theirs, missingId(), "not-an-id"]) {
      expectProblem(await patch(cookie, target, { weightKg: 99 }), 403);
      expectProblem(await patch(cookie, target, {}), 403);
      expectProblem(await remove(cookie, target), 403);
    }
    expect(await Pet.countDocuments({ isDeleted: false })).toBe(2);
    expect(await Pet.findById(mine).lean()).toMatchObject({ name: "Mine", weightKg: 10 });
  });

  it("no longer sees an own pet once it is soft-deleted, and fails closed without a matching Owner", async () => {
    const a = await seedOwner("Owner A");
    const mine = await seedPet(a, "Mine");
    await seedPet(await seedOwner("Owner B"), "Theirs");
    const cookie = await cookieFor(ROLES.PET_OWNER, a);
    await remove(await cookieFor(ROLES.ADMINISTRATOR), mine);

    expectProblem(await read(cookie, mine), 404);
    expect((await list(cookie)).json).toMatchObject({ total: 0, items: [] });
    expect((await list(await cookieFor(ROLES.PET_OWNER))).json).toMatchObject({ total: 0, items: [] });
  });
});

describe("401", () => {
  it("answers 401 problem+json without a session or with a bad one, on every endpoint", async () => {
    const id = await seedPet(await seedOwner(), "Rex");
    const bad = "vc_session=garbage";
    for (const cookie of [undefined, bad]) {
      expectProblem(await list(cookie), 401);
      expectProblem(await create(cookie, { ownerId: missingId(), name: "X", species: "dog", weightKg: 1 }), 401);
      expectProblem(await read(cookie, id), 401);
      expectProblem(await patch(cookie, id, { weightKg: 2 }), 401);
      expectProblem(await remove(cookie, id), 401);
    }
    expect(await Pet.findById(id).lean()).toMatchObject({ name: "Rex", isDeleted: false });
  });
});

describe("routes", () => {
  it("exposes only list/create and get/update/delete (DELETE is a soft delete)", () => {
    expect(Object.keys(collectionModule).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(["GET", "POST"]);
    expect(Object.keys(itemModule).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(["DELETE", "GET", "PATCH"]);
  });
});
