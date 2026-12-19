import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as itemModule from "@/app/api/appointments/[id]/route";
import * as collectionModule from "@/app/api/appointments/route";
import { flushAllOutboxes, newAuditEntry } from "@/server/audit/outbox";
import { bootstrapDb, getRegisteredModels } from "@/server/db/models";
import { softDeletePatch } from "@/server/db/soft-delete";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { Employee } from "@/server/models/employee";
import { Owner } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { appointmentService } from "@/server/services/appointment-service";
import { STATUS, type AppointmentStatus } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { assertSafeDatabaseName, closeTestDb, connectTestDb, DEFAULT_TEST_URI, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createUser, loginCookie, type TestUser } from "../helpers/users";

const { GET: getOne } = itemModule;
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

const list = (cookie?: string, query = "") => invoke(listRoute, { path: `/api/appointments${query}`, cookie });
const create = (cookie: string | undefined, body: unknown) =>
  invoke(POST, { method: "POST", path: "/api/appointments", cookie, body });
const read = (cookie: string | undefined, id: string) =>
  invoke(getOne, { path: `/api/appointments/${id}`, cookie, params: { id } });

const missingId = () => String(new mongoose.Types.ObjectId());

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;
const body = (res: InvokeResult) => res.json as Record<string, unknown>;
const items = (res: InvokeResult) => (res.json as { items: Record<string, unknown>[] }).items;
const ids = (res: InvokeResult) => items(res).map((item) => item.id);
const keys = (value: unknown) => Object.keys(value as object).sort();

interface World {
  admin: TestUser;
  adminCookie: string;
  vet: TestUser;
  vetCookie: string;
  otherVet: TestUser;
  otherVetCookie: string;
  ownerId: string;
  petId: string;
  owner: TestUser;
  ownerCookie: string;
  otherOwner: TestUser;
  otherOwnerCookie: string;
  otherPetId: string;
}

let ownerCounter = 0;
async function seedOwner(fullName: string): Promise<string> {
  ownerCounter += 1;
  const owner = await Owner.create({ fullName, phone: `555010${String(ownerCounter).padStart(4, "0")}` });
  return String(owner._id);
}

async function seedPet(ownerId: string, name: string): Promise<string> {
  const pet = await Pet.create({ ownerId, name, species: "dog", weightKg: 10 });
  return String(pet._id);
}

async function world(): Promise<World> {
  const admin = await createUser(ROLES.ADMINISTRATOR, { fullName: "Admin Reception" });
  const vet = await createUser(ROLES.VETERINARIAN, { fullName: "Dr. Assigned" });
  const otherVet = await createUser(ROLES.VETERINARIAN, { fullName: "Dr. Other" });
  const ownerId = await seedOwner("Ann Owner");
  const otherOwnerId = await seedOwner("Bob Other");
  const owner = await createUser(ROLES.PET_OWNER, { ownerId });
  const otherOwner = await createUser(ROLES.PET_OWNER, { ownerId: otherOwnerId });
  return {
    admin,
    adminCookie: await loginCookie(admin),
    vet,
    vetCookie: await loginCookie(vet),
    otherVet,
    otherVetCookie: await loginCookie(otherVet),
    ownerId,
    petId: await seedPet(ownerId, "Rex"),
    owner,
    ownerCookie: await loginCookie(owner),
    otherOwner,
    otherOwnerCookie: await loginCookie(otherOwner),
    otherPetId: await seedPet(otherOwnerId, "Tom"),
  };
}

interface SeedAppointment {
  scheduledAt?: string;
  petId: string;
  ownerId: string;
  doctorId?: string;
  adminId: string;
  status?: AppointmentStatus;
  extra?: Record<string, unknown>;
}

/** Direct insert: no HTTP and no service, for arranging data (including statuses the API cannot reach yet). */
async function seedAppointment(input: SeedAppointment): Promise<string> {
  const doc = await Appointment.create({
    scheduledAt: new Date(input.scheduledAt ?? "2026-06-01T09:00:00Z"),
    petId: input.petId,
    ownerId: input.ownerId,
    responsibleAdminId: input.adminId,
    ...(input.doctorId ? { doctorId: input.doctorId } : {}),
    ...(input.status ? { status: input.status } : {}),
    complaint: "limping",
    ...input.extra,
  });
  return String(doc._id);
}

const rawAppointment = (id: string) => Appointment.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });

describe("registration, indexes and the audit outbox host", () => {
  it("registers Appointment; bootstrapDb() on a never-seeded (dropped) database creates the DB-2 indexes and keeps autoIndex", async () => {
    expect(getRegisteredModels().map((model) => model.modelName)).toContain("Appointment");
    expect(Appointment.schema.options.autoIndex).not.toBe(false);

    // beforeAll dropped the database before the app connected, so these indexes come from start-up.
    await bootstrapDb();
    const indexes = await Appointment.collection.indexes();
    const keySets = indexes.map((index) => Object.keys(index.key).join(","));
    for (const field of ["scheduledAt", "status", "doctorId", "petId"]) expect(keySets).toContain(field);
    expect(keySets).toContain("petId,scheduledAt");
    expect(indexes.map((index) => index.name)).toContain("petId_scheduledAt_idx");
  });

  it("uses its own version and no __v, and starts a booking at version 0", async () => {
    expect(Appointment.schema.options.versionKey).toBe(false);
    const w = await world();
    const res = await create(w.adminCookie, { scheduledAt: "2026-06-01T09:00:00Z", petId: w.petId });
    expect(res.status).toBe(201);
    const raw = await rawAppointment(String(body(res).id));
    expect(raw).toMatchObject({ version: 0 });
    expect(raw).not.toHaveProperty("__v");
  });

  it("is an outbox host: an entry left in its auditOutbox is projected by flushAllOutboxes", async () => {
    const w = await world();
    const id = await seedAppointment({ petId: w.petId, ownerId: w.ownerId, adminId: w.admin.employeeId as string });
    const entry = newAuditEntry({
      entityType: "Appointment",
      entityId: id,
      action: "test.entry",
      actor: { userId: w.admin.id, role: ROLES.ADMINISTRATOR },
    });
    await Appointment.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $push: { auditOutbox: entry } } as never);

    const result = await flushAllOutboxes();
    expect(result).toEqual({ flushed: 1, failed: 0 });
    expect(await AuditLog.countDocuments({ sourceEntryId: entry.entryId })).toBe(1);
    expect(((await rawAppointment(id)) as unknown as { auditOutbox: unknown[] }).auditOutbox).toEqual([]);
  });
});

describe("booking (POST /api/appointments)", () => {
  it("lets the Administrator book without a doctor and sets the server-owned fields", async () => {
    const w = await world();
    const res = await create(w.adminCookie, {
      scheduledAt: "2026-06-01T09:00:00+02:00",
      petId: w.petId,
      complaint: "  cough ",
    });
    expect(res.status).toBe(201);
    expect(body(res)).toMatchObject({
      scheduledAt: "2026-06-01T07:00:00.000Z",
      status: "Appointment",
      petId: w.petId,
      petName: "Rex",
      ownerId: w.ownerId,
      ownerName: "Ann Owner",
      responsibleAdminId: w.admin.employeeId,
      responsibleAdminName: "Admin Reception",
      complaint: "cough",
      lineItems: [],
      total: 0,
      paidAmount: 0,
      balanceDue: 0,
      version: 0,
    });
    expect(body(res)).not.toHaveProperty("doctorId");
    expect(body(res)).not.toHaveProperty("auditOutbox");

    const raw = (await rawAppointment(String(body(res).id))) as Record<string, unknown>;
    expect(raw.ownerId).toEqual(new mongoose.Types.ObjectId(w.ownerId));
    expect(raw.doctorId).toBeUndefined();
    expect(raw.auditOutbox).toEqual([]);
  });

  it("books with an active Veterinarian", async () => {
    const w = await world();
    const res = await create(w.adminCookie, {
      scheduledAt: "2026-06-01T09:00:00Z",
      petId: w.petId,
      doctorId: w.vet.employeeId,
    });
    expect(res.status).toBe(201);
    expect(body(res)).toMatchObject({ doctorId: w.vet.employeeId, doctorName: "Dr. Assigned" });
  });

  it("answers 400 on doctorId for a missing doctor, an Administrator, or a deactivated Veterinarian", async () => {
    const w = await world();
    await Employee.updateOne({ _id: w.otherVet.employeeId }, { $set: { active: false } });
    for (const doctorId of [missingId(), w.admin.employeeId, w.otherVet.employeeId]) {
      const res = await create(w.adminCookie, { scheduledAt: "2026-06-01T09:00:00Z", petId: w.petId, doctorId });
      expectProblem(res, 400);
      expect(fieldErrors(res)).toHaveProperty("doctorId");
    }
    expect(await Appointment.countDocuments()).toBe(0);
  });

  it("answers 400 on petId for a missing or soft-deleted pet and for a malformed id", async () => {
    const w = await world();
    await Pet.updateOne({ _id: w.otherPetId }, softDeletePatch(new Date()));
    for (const petId of [missingId(), w.otherPetId, "not-an-id"]) {
      const res = await create(w.adminCookie, { scheduledAt: "2026-06-01T09:00:00Z", petId });
      expectProblem(res, 400);
      expect(fieldErrors(res)).toHaveProperty("petId");
    }
    expect(await Appointment.countDocuments()).toBe(0);
  });

  it("answers 400 for every client-supplied server-owned field and writes nothing", async () => {
    const w = await world();
    const base = { scheduledAt: "2026-06-01T09:00:00Z", petId: w.petId };
    const supplied: Record<string, unknown> = {
      ownerId: w.ownerId,
      status: STATUS.CHECK_IN,
      total: 100,
      paidAmount: 100,
      version: 5,
      lineItems: [],
      responsibleAdminId: w.vet.employeeId,
      auditOutbox: [],
    };
    for (const [key, value] of Object.entries(supplied)) {
      const res = await create(w.adminCookie, { ...base, [key]: value });
      expectProblem(res, 400);
      expect(fieldErrors(res)).toHaveProperty(key);
    }
    expect(await Appointment.countDocuments()).toBe(0);
  });

  it("answers 400 with per-field errors for an invalid body", async () => {
    const w = await world();
    const missing = await create(w.adminCookie, {});
    expectProblem(missing, 400);
    expect(Object.keys(fieldErrors(missing)).sort()).toEqual(["petId", "scheduledAt"]);

    const dateOnly = await create(w.adminCookie, { scheduledAt: "2026-06-01", petId: w.petId });
    expectProblem(dateOnly, 400);
    expect(fieldErrors(dateOnly)).toHaveProperty("scheduledAt");

    const malformed = await invoke(POST, { method: "POST", path: "/api/appointments", cookie: w.adminCookie, rawBody: "{nope" });
    expectProblem(malformed, 400);
  });

  it("answers 403 to a Veterinarian and a Pet Owner, even with a random body, before validation", async () => {
    const w = await world();
    for (const cookie of [w.vetCookie, w.ownerCookie]) {
      for (const payload of [{ scheduledAt: "2026-06-01T09:00:00Z", petId: w.petId }, { random: true }, {}]) {
        expectProblem(await create(cookie, payload), 403);
      }
      const malformed = await invoke(POST, { method: "POST", path: "/api/appointments", cookie, rawBody: "{nope" });
      expectProblem(malformed, 403);
    }
    expect(await Appointment.countDocuments()).toBe(0);
  });

  it("answers 401 without a session or with a bad one", async () => {
    const w = await world();
    const payload = { scheduledAt: "2026-06-01T09:00:00Z", petId: w.petId };
    expectProblem(await create(undefined, payload), 401);
    expectProblem(await create("vc_session=garbage", payload), 401);
    expectProblem(await list(undefined), 401);
    expectProblem(await read(undefined, missingId()), 401);
  });
});

describe("list (GET /api/appointments)", () => {
  async function arrangeSchedule(w: World) {
    const adminId = w.admin.employeeId as string;
    const a1 = await seedAppointment({ scheduledAt: "2026-06-01T09:00:00Z", petId: w.petId, ownerId: w.ownerId, adminId, doctorId: w.vet.employeeId });
    const a2 = await seedAppointment({ scheduledAt: "2026-06-02T12:00:00Z", petId: w.petId, ownerId: w.ownerId, adminId, doctorId: w.otherVet.employeeId, status: STATUS.CHECK_IN });
    const a3 = await seedAppointment({ scheduledAt: "2026-06-03T08:00:00Z", petId: w.otherPetId, ownerId: w.ownerId, adminId, doctorId: w.vet.employeeId, status: STATUS.CANCELLED });
    const a4 = await seedAppointment({ scheduledAt: "2026-06-04T18:30:00Z", petId: w.otherPetId, ownerId: w.ownerId, adminId });
    return { a1, a2, a3, a4 };
  }

  it("returns the Administrator everything, newest first, in the standard pagination shape", async () => {
    const w = await world();
    const a = await arrangeSchedule(w);
    const res = await list(w.adminCookie);
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual([a.a4, a.a3, a.a2, a.a1]);
    expect(res.json).toMatchObject({ total: 4, page: 1, pageSize: 20 });
    expect(items(res)[0]).toMatchObject({ petName: "Tom", ownerName: "Ann Owner" });
  });

  it("paginates", async () => {
    const w = await world();
    const a = await arrangeSchedule(w);
    const first = await list(w.adminCookie, "?pageSize=3&page=1");
    const second = await list(w.adminCookie, "?pageSize=3&page=2");
    expect(ids(first)).toEqual([a.a4, a.a3, a.a2]);
    expect(ids(second)).toEqual([a.a1]);
    expect(second.json).toMatchObject({ total: 4, page: 2, pageSize: 3 });
  });

  it("filters by date range (inclusive, UTC), doctor, pet and status", async () => {
    const w = await world();
    const a = await arrangeSchedule(w);

    // Whole days, both bounds inclusive.
    expect(ids(await list(w.adminCookie, "?from=2026-06-02&to=2026-06-03"))).toEqual([a.a3, a.a2]);
    // Exact instants are inclusive too.
    expect(ids(await list(w.adminCookie, "?from=2026-06-02T12:00:00Z&to=2026-06-03T08:00:00Z"))).toEqual([a.a3, a.a2]);
    expect(ids(await list(w.adminCookie, "?from=2026-06-02T12:00:01Z&to=2026-06-03T07:59:59Z"))).toEqual([]);
    expect(ids(await list(w.adminCookie, "?from=2026-06-04"))).toEqual([a.a4]);
    expect(ids(await list(w.adminCookie, "?to=2026-06-01"))).toEqual([a.a1]);

    expect(ids(await list(w.adminCookie, `?doctorId=${w.vet.employeeId}`))).toEqual([a.a3, a.a1]);
    expect(ids(await list(w.adminCookie, `?petId=${w.otherPetId}`))).toEqual([a.a4, a.a3]);
    expect(ids(await list(w.adminCookie, `?status=${STATUS.CHECK_IN}`))).toEqual([a.a2]);

    // Filters combine with AND.
    expect(ids(await list(w.adminCookie, `?doctorId=${w.vet.employeeId}&petId=${w.otherPetId}&status=${STATUS.CANCELLED}&from=2026-06-01&to=2026-06-30`))).toEqual([a.a3]);
    expect(ids(await list(w.adminCookie, `?doctorId=${w.otherVet.employeeId}&status=${STATUS.CANCELLED}`))).toEqual([]);
  });

  it("answers 400 for an invalid or unknown filter", async () => {
    const w = await world();
    for (const query of ["?status=Open", "?from=yesterday", "?doctorId=x", "?petId=x", "?from=2026-06-05&to=2026-06-01", "?ownerId=x", "?page=0"]) {
      expectProblem(await list(w.adminCookie, query), 400);
    }
  });

  it("shows a Veterinarian only the appointments assigned to them, whatever the filters say", async () => {
    const w = await world();
    const a = await arrangeSchedule(w);
    expect(ids(await list(w.vetCookie))).toEqual([a.a3, a.a1]);
    expect(ids(await list(w.otherVetCookie))).toEqual([a.a2]);
    // Asking for someone else's doctorId cannot widen the scope.
    expect(ids(await list(w.vetCookie, `?doctorId=${w.otherVet.employeeId}`))).toEqual([]);
    expect((await list(w.vetCookie)).json).toMatchObject({ total: 2 });
  });

  it("shows a Pet Owner only their own appointments, in the narrow view", async () => {
    const w = await world();
    const adminId = w.admin.employeeId as string;
    const own = await seedAppointment({ petId: w.petId, ownerId: w.ownerId, adminId, doctorId: w.vet.employeeId });
    await seedAppointment({ petId: w.otherPetId, ownerId: w.otherOwner.ownerId as string, adminId });

    const res = await list(w.ownerCookie);
    expect(ids(res)).toEqual([own]);
    expect(res.json).toMatchObject({ total: 1 });
    expect(keys(items(res)[0])).toEqual(["balanceDue", "complaint", "doctorName", "id", "paidAmount", "petName", "scheduledAt", "status", "total"]);
    // A filter on another owner's pet returns nothing, never their data.
    expect(ids(await list(w.ownerCookie, `?petId=${w.otherPetId}`))).toEqual([]);
    expect(ids(await list(w.otherOwnerCookie))).toHaveLength(1);
  });

  it("keeps resolving the names of a soft-deleted pet and owner (rule 12)", async () => {
    const w = await world();
    const id = await seedAppointment({ petId: w.petId, ownerId: w.ownerId, adminId: w.admin.employeeId as string, doctorId: w.vet.employeeId });
    await Pet.updateOne({ _id: w.petId }, softDeletePatch(new Date()));
    await Owner.updateOne({ _id: w.ownerId }, softDeletePatch(new Date()));

    const res = await list(w.adminCookie);
    expect(ids(res)).toEqual([id]);
    expect(items(res)[0]).toMatchObject({ petName: "Rex", ownerName: "Ann Owner", doctorName: "Dr. Assigned" });
    expect(body(await read(w.adminCookie, id))).toMatchObject({ petName: "Rex", ownerName: "Ann Owner" });
  });
});

describe("get (GET /api/appointments/:id) and the scoped fetch", () => {
  it("returns an appointment to the Administrator, the assigned Veterinarian and the owning Pet Owner", async () => {
    const w = await world();
    const id = await seedAppointment({ petId: w.petId, ownerId: w.ownerId, adminId: w.admin.employeeId as string, doctorId: w.vet.employeeId });
    for (const cookie of [w.adminCookie, w.vetCookie, w.ownerCookie]) {
      const res = await read(cookie, id);
      expect(res.status).toBe(200);
      expect(body(res)).toMatchObject({ id, petName: "Rex", status: "Appointment" });
    }
  });

  it("answers 404 to an UNASSIGNED Veterinarian, with the same body as a non-existent id", async () => {
    const w = await world();
    const id = await seedAppointment({ petId: w.petId, ownerId: w.ownerId, adminId: w.admin.employeeId as string, doctorId: w.vet.employeeId });
    const unassigned = await read(w.otherVetCookie, id);
    const unknown = await read(w.otherVetCookie, missingId());
    expectProblem(unassigned, 404);
    expect(unassigned.text).toBe(unknown.text);
  });

  it("answers 404 to a Veterinarian for an appointment with no doctor at all", async () => {
    const w = await world();
    const id = await seedAppointment({ petId: w.petId, ownerId: w.ownerId, adminId: w.admin.employeeId as string });
    expectProblem(await read(w.vetCookie, id), 404);
    expect((await read(w.adminCookie, id)).status).toBe(200);
  });

  it("answers 404 to another owner's Pet Owner, with the same body as a non-existent id", async () => {
    const w = await world();
    const id = await seedAppointment({ petId: w.petId, ownerId: w.ownerId, adminId: w.admin.employeeId as string, doctorId: w.vet.employeeId });
    const foreign = await read(w.otherOwnerCookie, id);
    const unknown = await read(w.otherOwnerCookie, missingId());
    expectProblem(foreign, 404);
    expect(foreign.text).toBe(unknown.text);
    const adminUnknown = await read(w.adminCookie, missingId());
    expect(adminUnknown.text).toBe(unknown.text);
  });

  it("answers 400 for a malformed id and 404 for an unknown one", async () => {
    const w = await world();
    expectProblem(await read(w.adminCookie, "not-an-id"), 400);
    expectProblem(await read(w.adminCookie, missingId()), 404);
  });

  it("scopes the service-level fetch the same way (getForActor)", async () => {
    const w = await world();
    const id = await seedAppointment({ petId: w.petId, ownerId: w.ownerId, adminId: w.admin.employeeId as string, doctorId: w.vet.employeeId });
    const actor = (user: TestUser) => ({ userId: user.id, role: user.role, employeeId: user.employeeId, ownerId: user.ownerId });

    expect(String((await appointmentService.getForActor(actor(w.admin), id))._id)).toBe(id);
    expect(String((await appointmentService.getForActor(actor(w.vet), id))._id)).toBe(id);
    await expect(appointmentService.getForActor(actor(w.otherVet), id)).rejects.toMatchObject({ status: 404 });
    await expect(appointmentService.getForActor(actor(w.otherOwner), id)).rejects.toMatchObject({ status: 404 });
    // A Pet Owner whose login has no ownerId matches nothing: fail closed.
    await expect(appointmentService.getForActor({ userId: w.owner.id, role: ROLES.PET_OWNER }, id)).rejects.toMatchObject({ status: 404 });
  });

  it("is reachable with a deactivated employee only through 401, never data", async () => {
    const w = await world();
    const id = await seedAppointment({ petId: w.petId, ownerId: w.ownerId, adminId: w.admin.employeeId as string, doctorId: w.vet.employeeId });
    await Employee.updateOne({ _id: w.vet.employeeId }, { $set: { active: false } });
    expectProblem(await read(w.vetCookie, id), 401);
  });
});

describe("DTO key sets (allow-lists per role)", () => {
  const STAFF_KEYS = [
    "allowedTransitions", "anamnesis", "balanceDue", "cancellationReason", "complaint", "createdAt", "diagnosis", "doctorId", "doctorName",
    "examinationNotes", "id", "lineItems", "ownerId", "ownerName", "paidAmount", "permissions", "petId", "petName",
    "responsibleAdminId", "responsibleAdminName", "scheduledAt", "status", "total", "updatedAt", "version", "weightKg",
  ];
  const OWNER_KEYS = ["balanceDue", "complaint", "diagnosis", "doctorName", "id", "paidAmount", "petName", "scheduledAt", "status", "total"];

  async function fullAppointment(w: World): Promise<string> {
    return seedAppointment({
      petId: w.petId,
      ownerId: w.ownerId,
      adminId: w.admin.employeeId as string,
      doctorId: w.vet.employeeId,
      extra: {
        anamnesis: "since Monday",
        diagnosis: "sprain",
        examinationNotes: "swelling",
        weightKg: 12.5,
        cancellationReason: "n/a",
        total: 3000,
        paidAmount: 1000,
        version: 3,
        lineItems: [
          { type: "service", refId: new mongoose.Types.ObjectId(), nameSnapshot: "Exam", quantity: 2, unitPrice: 1500, lineTotal: 3000 },
        ],
        auditOutbox: [
          newAuditEntry({ entityType: "Appointment", entityId: new mongoose.Types.ObjectId(), action: "x", actor: { userId: w.admin.id, role: ROLES.ADMINISTRATOR } }),
        ],
      },
    });
  }

  it("pins the exact key set of the Administrator and Veterinarian views, with no auditOutbox", async () => {
    const w = await world();
    const id = await fullAppointment(w);
    for (const cookie of [w.adminCookie, w.vetCookie]) {
      const res = await read(cookie, id);
      expect(keys(res.json)).toEqual(STAFF_KEYS);
      expect(res.text).not.toContain("auditOutbox");
      expect(res.text).not.toContain("entryId");
      expect(keys(((res.json as { lineItems: unknown[] }).lineItems)[0])).toEqual(["id", "lineTotal", "nameSnapshot", "quantity", "refId", "type", "unitPrice"]);
      expect(body(res)).toMatchObject({ total: 3000, paidAmount: 1000, balanceDue: 2000, version: 3 });
    }
  });

  it("pins the exact key set of the Pet Owner view: no anamnesis, notes, staff ids, version or outbox", async () => {
    const w = await world();
    const id = await fullAppointment(w);
    const res = await read(w.ownerCookie, id);
    expect(keys(res.json)).toEqual(OWNER_KEYS);
    expect(body(res)).toMatchObject({ diagnosis: "sprain", total: 3000, paidAmount: 1000, balanceDue: 2000, doctorName: "Dr. Assigned" });
    for (const text of ["since Monday", "swelling", "auditOutbox", "version", "responsibleAdminId", w.vet.employeeId as string, w.admin.employeeId as string]) {
      expect(res.text).not.toContain(text);
    }
    // The same narrow view in the list.
    expect(keys(items(await list(w.ownerCookie))[0])).toEqual(OWNER_KEYS);
  });
});
