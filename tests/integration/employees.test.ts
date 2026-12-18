import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as meRoute } from "@/app/api/auth/me/route";
import * as itemModule from "@/app/api/employees/[id]/route";
import * as collectionModule from "@/app/api/employees/route";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Employee } from "@/server/models/employee";
import { User } from "@/server/models/user";
import { ROLES, type Role } from "@/shared/roles";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createUser, loginCookie, type TestUser } from "../helpers/users";

const { DELETE, GET: getOne, PATCH } = itemModule;
const { GET: listRoute, POST } = collectionModule;

beforeAll(async () => {
  await connectTestDb();
});

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await closeTestDb();
});

interface Session {
  employeeId: string;
  user: TestUser;
  cookie: string;
}

async function session(role: Role): Promise<Session> {
  const user = await createUser(role);
  if (!user.employeeId && role !== ROLES.PET_OWNER) throw new Error("staff user has no employee");
  return { user, employeeId: user.employeeId ?? "", cookie: await loginCookie(user) };
}

const list = (cookie?: string, query = "") => invoke(listRoute, { path: `/api/employees${query}`, cookie });
const create = (cookie: string | undefined, body: unknown) =>
  invoke(POST, { method: "POST", path: "/api/employees", cookie, body });
const read = (cookie: string | undefined, id: string) =>
  invoke(getOne, { path: `/api/employees/${id}`, cookie, params: { id } });
const patch = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(PATCH, { method: "PATCH", path: `/api/employees/${id}`, cookie, params: { id }, body });
const remove = (cookie: string | undefined, id: string) =>
  invoke(DELETE, { method: "DELETE", path: `/api/employees/${id}`, cookie, params: { id } });
const me = (cookie?: string) => invoke(meRoute, { path: "/api/auth/me", cookie });

const missingId = () => String(new mongoose.Types.ObjectId());

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;

const newVet = { fullName: "Dr. Nova", role: ROLES.VETERINARIAN, specialization: "surgeon", rate: 5500 };

describe("Administrator", () => {
  it("creates, reads, lists, updates and deactivates an employee", async () => {
    const admin = await session(ROLES.ADMINISTRATOR);

    const created = await create(admin.cookie, newVet);
    expect(created.status).toBe(201);
    const view = created.json as Record<string, unknown>;
    expect(view).toMatchObject({
      fullName: "Dr. Nova",
      role: ROLES.VETERINARIAN,
      specialization: "surgeon",
      rate: 5500,
      active: true,
    });
    expect(Object.keys(view).sort()).toEqual(
      ["active", "createdAt", "fullName", "id", "rate", "role", "specialization", "updatedAt"].sort(),
    );
    const id = view.id as string;

    expect((await read(admin.cookie, id)).json).toEqual(view);

    const listed = await list(admin.cookie);
    expect(listed.status).toBe(200);
    expect((listed.json as { total: number }).total).toBe(2); // the admin and the new vet

    const updated = await patch(admin.cookie, id, { fullName: "Dr. Nova Prime", rate: 6000, specialization: "dentist" });
    expect(updated.status).toBe(200);
    expect(updated.json).toMatchObject({ id, fullName: "Dr. Nova Prime", rate: 6000, specialization: "dentist" });

    const cleared = await patch(admin.cookie, id, { specialization: null });
    expect(cleared.status).toBe(200);
    expect(cleared.json).not.toHaveProperty("specialization");
    expect(await Employee.findById(id).lean()).not.toHaveProperty("specialization");

    const deactivated = await remove(admin.cookie, id);
    expect(deactivated.status).toBe(200);
    expect(deactivated.json).toMatchObject({ id, active: false });

    // Idempotent, and the record is kept (no hard delete).
    expect((await remove(admin.cookie, id)).status).toBe(200);
    expect(await Employee.countDocuments({ _id: id })).toBe(1);
    expect((await read(admin.cookie, id)).json).toMatchObject({ active: false });

    const reactivated = await patch(admin.cookie, id, { active: true });
    expect(reactivated.json).toMatchObject({ active: true });
  });

  it("filters by role and active, and paginates", async () => {
    const admin = await session(ROLES.ADMINISTRATOR);
    await Employee.create([
      { fullName: "Vet A", role: ROLES.VETERINARIAN, specialization: "therapist", rate: 1 },
      { fullName: "Vet B", role: ROLES.VETERINARIAN, specialization: "surgeon", rate: 2, active: false },
      { fullName: "Vet C", role: ROLES.VETERINARIAN, rate: 3 },
    ]);

    const doctors = await list(admin.cookie, "?role=Veterinarian&active=true");
    const body = doctors.json as { items: { fullName: string; role: string; active: boolean }[]; total: number };
    expect(body.items.map((e) => e.fullName)).toEqual(["Vet A", "Vet C"]);
    expect(body.total).toBe(2);
    expect(body.items.every((e) => e.role === ROLES.VETERINARIAN && e.active)).toBe(true);

    const inactive = await list(admin.cookie, "?active=false");
    expect((inactive.json as { items: { fullName: string }[] }).items.map((e) => e.fullName)).toEqual(["Vet B"]);

    const page = await list(admin.cookie, "?pageSize=2&page=2");
    expect(page.json).toMatchObject({ total: 4, page: 2, pageSize: 2 });
    expect((page.json as { items: unknown[] }).items).toHaveLength(2);
  });

  it("answers 400 with per-field errors for an invalid body", async () => {
    const admin = await session(ROLES.ADMINISTRATOR);

    const decimalRate = await create(admin.cookie, { ...newVet, rate: 10.5 });
    expectProblem(decimalRate, 400);
    expect(fieldErrors(decimalRate)).toHaveProperty("rate");

    const adminWithSpec = await create(admin.cookie, {
      fullName: "A",
      role: ROLES.ADMINISTRATOR,
      specialization: "surgeon",
    });
    expectProblem(adminWithSpec, 400);
    expect(fieldErrors(adminWithSpec)).toHaveProperty("specialization");

    const missing = await create(admin.cookie, { role: ROLES.VETERINARIAN });
    expect(fieldErrors(missing)).toHaveProperty("fullName");

    expectProblem(await create(admin.cookie, { ...newVet, passwordHash: "x" }), 400);
    expectProblem(
      await invoke(POST, { method: "POST", path: "/api/employees", cookie: admin.cookie, rawBody: "{" }),
      400,
    );
    expect(await Employee.countDocuments({ fullName: "Dr. Nova" })).toBe(0);
  });

  it("answers 400 for an invalid update, id or query, and 404 for an unknown id", async () => {
    const admin = await session(ROLES.ADMINISTRATOR);
    const vet = await Employee.create({ fullName: "Vet", role: ROLES.VETERINARIAN, rate: 1 });
    const id = String(vet._id);

    expectProblem(await patch(admin.cookie, id, {}), 400);
    expectProblem(await patch(admin.cookie, id, { role: ROLES.ADMINISTRATOR }), 400);
    expectProblem(await patch(admin.cookie, id, { rate: 1.5 }), 400);
    expectProblem(await read(admin.cookie, "not-an-id"), 400);
    expectProblem(await remove(admin.cookie, "not-an-id"), 400);
    expectProblem(await list(admin.cookie, "?active=maybe"), 400);
    expectProblem(await list(admin.cookie, "?role=PetOwner"), 400);
    expectProblem(await list(admin.cookie, "?unknown=1"), 400);

    const target = missingId();
    expectProblem(await read(admin.cookie, target), 404);
    expectProblem(await patch(admin.cookie, target, { rate: 1 }), 404);
    expectProblem(await remove(admin.cookie, target), 404);
  });

  it("rejects a specialization on an Administrator employee with 400 and changes nothing", async () => {
    const admin = await session(ROLES.ADMINISTRATOR);
    const res = await patch(admin.cookie, admin.employeeId, { specialization: "surgeon" });
    expectProblem(res, 400);
    expect(fieldErrors(res)).toHaveProperty("specialization");
    expect(await Employee.findById(admin.employeeId).lean()).not.toHaveProperty("specialization");
  });
});

describe("Veterinarian", () => {
  it("reads only themself", async () => {
    const vet = await session(ROLES.VETERINARIAN);
    const other = await Employee.create({ fullName: "Other", role: ROLES.VETERINARIAN, rate: 1 });

    const own = await read(vet.cookie, vet.employeeId);
    expect(own.status).toBe(200);
    expect(own.json).toMatchObject({ id: vet.employeeId, role: ROLES.VETERINARIAN });

    const foreign = await read(vet.cookie, String(other._id));
    const unknown = await read(vet.cookie, missingId());
    expectProblem(foreign, 404);
    expectProblem(unknown, 404);
    expect(foreign.text).toBe(unknown.text);

    const listed = await list(vet.cookie);
    expect(listed.status).toBe(200);
    expect(listed.json).toMatchObject({ total: 1 });
    expect((listed.json as { items: { id: string }[] }).items.map((e) => e.id)).toEqual([vet.employeeId]);

    // Filters cannot widen the scope.
    const filtered = await list(vet.cookie, "?role=Veterinarian&active=true");
    expect((filtered.json as { items: unknown[] }).items).toHaveLength(1);
    const admins = await list(vet.cookie, "?role=Administrator");
    expect((admins.json as { items: unknown[] }).items).toHaveLength(0);
  });

  it("cannot create, update or deactivate anyone, itself included", async () => {
    const vet = await session(ROLES.VETERINARIAN);
    const own = vet.employeeId;
    const other = missingId();

    expectProblem(await create(vet.cookie, newVet), 403);
    expectProblem(await patch(vet.cookie, own, { rate: 1 }), 403);
    expectProblem(await patch(vet.cookie, other, { rate: 1 }), 403);
    expectProblem(await remove(vet.cookie, own), 403);
    expectProblem(await remove(vet.cookie, other), 403);
    expect(await Employee.findById(own).lean()).toMatchObject({ active: true, rate: 0 });
  });
});

describe("Pet Owner", () => {
  it("gets 403 on every employee endpoint, for existing and non-existing ids and before validation", async () => {
    const owner = await session(ROLES.PET_OWNER);
    const existing = String((await Employee.create({ fullName: "Vet", role: ROLES.VETERINARIAN, rate: 1 }))._id);

    expectProblem(await list(owner.cookie), 403);
    expectProblem(await list(owner.cookie, "?active=maybe"), 403);
    expectProblem(await create(owner.cookie, newVet), 403);
    expectProblem(await create(owner.cookie, { nonsense: true }), 403);
    for (const id of [existing, missingId(), "not-an-id"]) {
      expectProblem(await read(owner.cookie, id), 403);
      expectProblem(await patch(owner.cookie, id, { rate: 1 }), 403);
      expectProblem(await remove(owner.cookie, id), 403);
    }
    expect(await Employee.findById(existing).lean()).toMatchObject({ active: true, rate: 1 });
  });
});

describe("authentication", () => {
  it("answers 401 problem+json without a session or with a bad one", async () => {
    const id = missingId();
    const responses = await Promise.all([
      list(undefined),
      create(undefined, newVet),
      read(undefined, id),
      patch(undefined, id, { rate: 1 }),
      remove(undefined, id),
      list("vc_session=garbage"),
    ]);
    for (const res of responses) expectProblem(res, 401);
  });

  it("answers 401 on the next request once the employee is deactivated, and keeps the record", async () => {
    const admin = await session(ROLES.ADMINISTRATOR);
    const vet = await session(ROLES.VETERINARIAN);
    expect((await me(vet.cookie)).status).toBe(200);

    expect((await remove(admin.cookie, vet.employeeId)).status).toBe(200);

    expectProblem(await me(vet.cookie), 401);
    expectProblem(await read(vet.cookie, vet.employeeId), 401);
    expectProblem(await list(vet.cookie), 401);

    // Historical references stay: the employee and the login account still exist.
    expect(await Employee.findById(vet.employeeId).lean()).toMatchObject({ active: false });
    expect(await User.countDocuments({ employeeId: vet.employeeId })).toBe(1);
  });

  it("stops the session of a deactivated Administrator but not of the one who did it", async () => {
    const admin = await session(ROLES.ADMINISTRATOR);
    const other = await session(ROLES.ADMINISTRATOR);
    expect((await remove(other.cookie, admin.employeeId)).status).toBe(200);
    expectProblem(await list(admin.cookie), 401);
    expect((await list(other.cookie)).status).toBe(200);
  });
});

describe("no hard delete", () => {
  it("exposes only GET/POST on the collection and GET/PATCH/DELETE (deactivation) on an item", () => {
    const methods = (module: object) =>
      Object.keys(module)
        .filter((key) => /^(GET|POST|PUT|PATCH|DELETE)$/.test(key))
        .sort();
    expect(methods(collectionModule)).toEqual(["GET", "POST"]);
    expect(methods(itemModule)).toEqual(["DELETE", "GET", "PATCH"]);
  });
});
