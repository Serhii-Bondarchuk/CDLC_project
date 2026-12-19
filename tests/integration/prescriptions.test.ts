import { readdirSync } from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as listModule from "@/app/api/appointments/[id]/prescriptions/route";
import * as itemModule from "@/app/api/appointments/[id]/prescriptions/[rxId]/route";
import { bootstrapDb, getRegisteredModels } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { Medication } from "@/server/models/medication";
import { Prescription } from "@/server/models/prescription";
import { CLINICAL_EDITABLE, STATUS, STATUSES, TERMINAL, type AppointmentStatus } from "@/shared/appointment-status";
import { MAX_COURSE_DURATION_DAYS } from "@/shared/schemas/prescription";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createAppointmentWorld, rawAppointment, seedAppointment, type AppointmentWorld } from "../helpers/appointment-world";

const { GET, POST } = listModule;
const { PATCH } = itemModule;

beforeAll(async () => {
  await connectTestDb();
  await bootstrapDb();
});

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await closeTestDb();
});

const list = (cookie: string | undefined, id: string, query = "") =>
  invoke(GET, { path: `/api/appointments/${id}/prescriptions${query}`, cookie, params: { id } });
const create = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(POST, { method: "POST", path: `/api/appointments/${id}/prescriptions`, cookie, body, params: { id } });
const edit = (cookie: string | undefined, id: string, rxId: string, body: unknown) =>
  invoke(PATCH, {
    method: "PATCH",
    path: `/api/appointments/${id}/prescriptions/${rxId}`,
    cookie,
    body,
    params: { id, rxId },
  });

const missingId = () => String(new mongoose.Types.ObjectId());
const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;
const detail = (res: InvokeResult) => (res.json as { detail: string }).detail;

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

interface RxShape {
  id: string;
  appointmentId: string;
  medicationId?: string;
  medicationName?: string;
  dosage: string;
  frequency: string;
  courseDurationDays: number;
  prescribedBy?: string;
  prescribedByName?: string;
  createdAt: string;
  updatedAt?: string;
}
const rx = (res: InvokeResult) => res.json as RxShape;
const items = (res: InvokeResult) => (res.json as { items: RxShape[] }).items;

interface World extends AppointmentWorld {
  amoxicillin: string;
  carprofen: string;
  retired: string;
}

async function world(): Promise<World> {
  const base = await createAppointmentWorld();
  const [amoxicillin, carprofen, retired] = await Medication.create([
    { sku: "MED-1", name: "Amoxicillin", dosageForm: "tablet", purchasePrice: 100, salePrice: 450 },
    { sku: "MED-2", name: "Carprofen", dosageForm: "tablet", purchasePrice: 200, salePrice: 900 },
    { sku: "MED-3", name: "Retired drug", dosageForm: "syrup", purchasePrice: 50, salePrice: 100, active: false },
  ]);
  return { ...base, amoxicillin: String(amoxicillin._id), carprofen: String(carprofen._id), retired: String(retired._id) };
}

const body = (w: World, extra: Record<string, unknown> = {}) => ({
  medicationId: w.amoxicillin,
  dosage: "1 tablet",
  frequency: "twice a day",
  courseDurationDays: 7,
  ...extra,
});

/** Writes a prescription straight into the collection (any appointment status). */
async function seedRx(w: World, appointmentId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const doc = await Prescription.create({
    appointmentId,
    medicationId: w.amoxicillin,
    dosage: "1 tablet",
    frequency: "twice a day",
    courseDurationDays: 7,
    prescribedBy: w.vet.employeeId,
    ...extra,
  });
  return String(doc._id);
}

describe("prescriptions - order of checks (TASK 5.4)", () => {
  it("answers 401 without a session", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    expectProblem(await list(undefined, id), 401);
    expectProblem(await create(undefined, id, body(w)), 401);
    expectProblem(await edit(undefined, id, missingId(), { dosage: "2" }), 401);
  });

  it("answers 403 to the Administrator and a Pet Owner on writes, before anything is loaded or parsed", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const rxId = await seedRx(w, id);
    for (const cookie of [w.adminCookie, w.ownerCookie]) {
      expectProblem(await create(cookie, id, body(w)), 403);
      expectProblem(await create(cookie, missingId(), { nonsense: true }), 403);
      expectProblem(await create(cookie, "not-an-id", {}), 403);
      expectProblem(await edit(cookie, id, rxId, { dosage: "9 tablets" }), 403);
      expectProblem(await edit(cookie, missingId(), missingId(), { appointmentId: "x" }), 403);
      expectProblem(await edit(cookie, "bad", "bad", {}), 403);
    }
    expect(await Prescription.countDocuments()).toBe(1);
    expect((await Prescription.findById(rxId).lean())?.dosage).toBe("1 tablet");
  });

  it("answers 400 before 404 and before 409", async () => {
    const w = await world();
    const closed = await seedAppointment(w, { status: STATUS.CLOSED });
    expectProblem(await create(w.vetCookie, missingId(), { courseDurationDays: 0 }), 400);
    expectProblem(await create(w.vetCookie, "not-an-id", body(w)), 400);
    expectProblem(await edit(w.vetCookie, missingId(), missingId(), { appointmentId: "x" }), 400);
    expectProblem(await edit(w.vetCookie, missingId(), "not-an-id", { dosage: "2" }), 400);
    expectProblem(await create(w.vetCookie, closed, body(w, { courseDurationDays: -3 })), 400);
    expectProblem(await list(w.vetCookie, "not-an-id"), 400);
    expectProblem(await list(w.vetCookie, closed, "?pageSize=0"), 400);
    expectProblem(await list(w.vetCookie, closed, "?status=x"), 400);
  });

  it("answers 404 with one body for an unassigned Veterinarian, a foreign Pet Owner and missing records", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const rxId = await seedRx(w, id);
    const other = await seedAppointment(w);
    const otherRx = await seedRx(w, other);
    const stranger = await createAppointmentWorldOwnerCookie();

    const missing = await list(w.adminCookie, missingId());
    expectProblem(missing, 404);
    const bodyOf = (res: InvokeResult) => JSON.stringify({ ...(res.json as object), instance: undefined });
    const expected = bodyOf(missing);

    for (const res of [
      await list(w.otherVetCookie, id),
      await list(stranger, id),
      await create(w.otherVetCookie, id, body(w)),
      await create(w.vetCookie, missingId(), body(w)),
      await edit(w.otherVetCookie, id, rxId, { dosage: "2" }),
      await edit(w.vetCookie, missingId(), rxId, { dosage: "2" }),
      await edit(w.vetCookie, id, missingId(), { dosage: "2" }),
      // a prescription of another appointment addressed through this one
      await edit(w.vetCookie, id, otherRx, { dosage: "2" }),
    ]) {
      expectProblem(res, 404);
      expect(bodyOf(res)).toBe(expected);
    }
    expect(await Prescription.countDocuments()).toBe(2);
    expect((await Prescription.findById(otherRx).lean())?.dosage).toBe("1 tablet");
  });

  async function createAppointmentWorldOwnerCookie(): Promise<string> {
    const { createUser, loginCookie } = await import("../helpers/users");
    const { Owner } = await import("@/server/models/owner");
    const { ROLES } = await import("@/shared/roles");
    const owner = await Owner.create({ fullName: "Bob Stranger", phone: "5550100002" });
    const user = await createUser(ROLES.PET_OWNER, { ownerId: String(owner._id) });
    return loginCookie(user);
  }
});

describe("prescriptions - create and read (TASK 2: Veterinarian C R U on assigned, Administrator R, Pet Owner R own)", () => {
  it("lets the assigned Veterinarian create a prescription and returns it as 201 in the staff view", async () => {
    const w = await world();
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    const res = await create(w.vetCookie, id, body(w, { dosage: "  5 ml ", frequency: " daily " }));
    expect(res.status).toBe(201);
    expect(res.headers.get("content-type")).toContain("application/json");
    const created = rx(res);
    expect(Object.keys(created).sort()).toEqual(
      [
        "appointmentId",
        "courseDurationDays",
        "createdAt",
        "dosage",
        "frequency",
        "id",
        "medicationId",
        "medicationName",
        "prescribedBy",
        "prescribedByName",
        "updatedAt",
      ].sort(),
    );
    expect(created).toMatchObject({
      appointmentId: id,
      medicationId: w.amoxicillin,
      medicationName: "Amoxicillin",
      dosage: "5 ml",
      frequency: "daily",
      courseDurationDays: 7,
      prescribedBy: w.vet.employeeId,
      prescribedByName: "Dr. Assigned",
    });
    const stored = await Prescription.collection.findOne({ _id: new mongoose.Types.ObjectId(created.id) });
    expect(stored).toMatchObject({ dosage: "5 ml", frequency: "daily", courseDurationDays: 7 });
  });

  it("is read by the Administrator, the assigned Veterinarian and the Pet Owner of the pet, oldest first", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const first = rx(await create(w.vetCookie, id, body(w, { dosage: "first" })));
    const second = rx(await create(w.vetCookie, id, body(w, { medicationId: w.carprofen, dosage: "second" })));
    const third = rx(await create(w.vetCookie, id, body(w, { dosage: "third" })));

    for (const cookie of [w.adminCookie, w.vetCookie, w.ownerCookie]) {
      const res = await list(cookie, id);
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({ total: 3, page: 1, pageSize: 20 });
      expect(items(res).map((item) => item.id)).toEqual([first.id, second.id, third.id]);
    }
    const page = await list(w.vetCookie, id, "?page=2&pageSize=2");
    expect(items(page).map((item) => item.id)).toEqual([third.id]);
    expect(page.json).toMatchObject({ total: 3, page: 2, pageSize: 2 });
  });

  it("gives the Pet Owner the allow-listed portal view only (no staff id, no price-list id)", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    await create(w.vetCookie, id, body(w));

    const [view] = items(await list(w.ownerCookie, id));
    expect(Object.keys(view).sort()).toEqual(
      ["appointmentId", "courseDurationDays", "createdAt", "dosage", "frequency", "id", "medicationName", "prescribedByName"].sort(),
    );
    expect(view).toMatchObject({ medicationName: "Amoxicillin", prescribedByName: "Dr. Assigned" });
    const text = JSON.stringify(view);
    expect(text).not.toContain(w.vet.employeeId as string);
    expect(text).not.toContain(w.amoxicillin);
    expect(text).not.toContain("salePrice");
  });

  it("lists an empty set as 200", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const res = await list(w.ownerCookie, id);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ items: [], total: 0, page: 1, pageSize: 20 });
  });

  it("keeps showing a prescription whose medication was deactivated afterwards, with its name", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    await create(w.vetCookie, id, body(w));
    await Medication.updateOne({ _id: w.amoxicillin }, { $set: { active: false } });
    expect(items(await list(w.vetCookie, id))[0]).toMatchObject({ medicationName: "Amoxicillin" });
    expect(items(await list(w.ownerCookie, id))[0]).toMatchObject({ medicationName: "Amoxicillin" });
  });

  it("reads prescriptions in every status, also the terminal ones", async () => {
    const w = await world();
    for (const status of STATUSES) {
      const id = await seedAppointment(w, { status });
      await seedRx(w, id);
      for (const cookie of [w.adminCookie, w.vetCookie, w.ownerCookie]) {
        const res = await list(cookie, id);
        expect(res.status, `${status}`).toBe(200);
        expect(items(res)).toHaveLength(1);
      }
    }
  });

  it("only shows the prescriptions of the addressed appointment", async () => {
    const w = await world();
    const a = await seedAppointment(w);
    const b = await seedAppointment(w);
    await seedRx(w, a, { dosage: "for a" });
    await seedRx(w, b, { dosage: "for b" });
    expect(items(await list(w.vetCookie, a)).map((item) => item.dosage)).toEqual(["for a"]);
  });

  it("follows a doctor reassignment: the new Veterinarian reaches and edits it, the former gets 404", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const rxId = await seedRx(w, id);
    await Appointment.updateOne({ _id: id }, { $set: { doctorId: w.otherVet.employeeId } });

    expectProblem(await list(w.vetCookie, id), 404);
    expectProblem(await edit(w.vetCookie, id, rxId, { dosage: "2" }), 404);
    const res = await edit(w.otherVetCookie, id, rxId, { dosage: "2 tablets" });
    expect(res.status).toBe(200);
    // prescribedBy keeps the author
    expect(rx(res)).toMatchObject({ dosage: "2 tablets", prescribedBy: w.vet.employeeId });
  });
});

describe("prescriptions - validation (400 with field errors)", () => {
  it.each([0, -1, -30, 1.5, "7", null, MAX_COURSE_DURATION_DAYS + 1])(
    "answers 400 on courseDurationDays for %j",
    async (courseDurationDays) => {
      const w = await world();
      const id = await seedAppointment(w);
      const res = await create(w.vetCookie, id, body(w, { courseDurationDays }));
      expectProblem(res, 400);
      expect(Object.keys(fieldErrors(res))).toEqual(["courseDurationDays"]);
      expect(await Prescription.countDocuments()).toBe(0);
    },
  );

  it("reports every failing field at once", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const res = await create(w.vetCookie, id, { medicationId: "nope", dosage: " ", frequency: "", courseDurationDays: 0 });
    expectProblem(res, 400);
    expect(Object.keys(fieldErrors(res)).sort()).toEqual(["courseDurationDays", "dosage", "frequency", "medicationId"]);
  });

  it.each(["medicationId", "dosage", "frequency", "courseDurationDays"])("answers 400 when %s is missing", async (field) => {
    const w = await world();
    const id = await seedAppointment(w);
    const rest = Object.fromEntries(Object.entries(body(w)).filter(([key]) => key !== field));
    const res = await create(w.vetCookie, id, rest);
    expectProblem(res, 400);
    expect(Object.keys(fieldErrors(res))).toEqual([field]);
  });

  it.each(["appointmentId", "prescribedBy", "id", "createdAt", "state"])(
    "answers 400 for the client-supplied field %s",
    async (field) => {
      const w = await world();
      const id = await seedAppointment(w);
      expectProblem(await create(w.vetCookie, id, body(w, { [field]: missingId() })), 400);
      const rxId = await seedRx(w, id);
      expectProblem(await edit(w.vetCookie, id, rxId, { dosage: "2", [field]: missingId() }), 400);
      expect(await Prescription.countDocuments()).toBe(1);
    },
  );

  it("answers 400 on medicationId for an unknown or an inactive medication, and on an empty or malformed JSON body", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const unknown = await create(w.vetCookie, id, body(w, { medicationId: missingId() }));
    expectProblem(unknown, 400);
    expect(Object.keys(fieldErrors(unknown))).toEqual(["medicationId"]);
    const inactive = await create(w.vetCookie, id, body(w, { medicationId: w.retired }));
    expectProblem(inactive, 400);
    expect(Object.keys(fieldErrors(inactive))).toEqual(["medicationId"]);
    expect(fieldErrors(inactive).medicationId[0]).toMatch(/inactive/i);
    expectProblem(await invoke(POST, { method: "POST", path: "/x", cookie: w.vetCookie, rawBody: "{", params: { id } }), 400);
    expectProblem(await create(w.vetCookie, id, {}), 400);
    expect(await Prescription.countDocuments()).toBe(0);
  });

  it("checks the medication of a PATCH only when it changes", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const rxId = await seedRx(w, id);

    const unknown = await edit(w.vetCookie, id, rxId, { medicationId: missingId() });
    expectProblem(unknown, 400);
    expect(Object.keys(fieldErrors(unknown))).toEqual(["medicationId"]);
    expectProblem(await edit(w.vetCookie, id, rxId, { medicationId: w.retired }), 400);

    // Deactivated after prescribing: the same id can be sent again and the other fields stay editable.
    await Medication.updateOne({ _id: w.amoxicillin }, { $set: { active: false } });
    const res = await edit(w.vetCookie, id, rxId, { medicationId: w.amoxicillin, dosage: "2 tablets" });
    expect(res.status).toBe(200);
    expect(rx(res)).toMatchObject({ medicationId: w.amoxicillin, dosage: "2 tablets" });
  });

  it("rejects an empty PATCH and an attempt to clear a field", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const rxId = await seedRx(w, id);
    for (const patch of [{}, { dosage: null }, { dosage: "" }, { frequency: "   " }, { courseDurationDays: 0 }]) {
      expectProblem(await edit(w.vetCookie, id, rxId, patch), 400);
    }
    expect(await Prescription.findById(rxId).lean()).toMatchObject({ dosage: "1 tablet", frequency: "twice a day", courseDurationDays: 7 });
  });
});

describe("prescriptions - update", () => {
  it("changes medication, dosage, frequency and course length and answers the new view", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const created = rx(await create(w.vetCookie, id, body(w)));
    const res = await edit(w.vetCookie, id, created.id, {
      medicationId: w.carprofen,
      dosage: "half a tablet",
      frequency: "once a day",
      courseDurationDays: 14,
    });
    expect(res.status).toBe(200);
    expect(rx(res)).toMatchObject({
      id: created.id,
      medicationId: w.carprofen,
      medicationName: "Carprofen",
      dosage: "half a tablet",
      frequency: "once a day",
      courseDurationDays: 14,
      prescribedBy: w.vet.employeeId,
    });
    expect(await Prescription.countDocuments()).toBe(1);
  });

  it("changes a single field and leaves the others", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const rxId = await seedRx(w, id);
    expect((await edit(w.vetCookie, id, rxId, { courseDurationDays: 3 })).status).toBe(200);
    expect(await Prescription.findById(rxId).lean()).toMatchObject({
      dosage: "1 tablet",
      frequency: "twice a day",
      courseDurationDays: 3,
    });
  });

  it("answers an unchanged PATCH with 200 and writes nothing", async () => {
    const w = await world();
    const id = await seedAppointment(w);
    const rxId = await seedRx(w, id);
    const before = await Prescription.collection.findOne({ _id: new mongoose.Types.ObjectId(rxId) });
    const res = await edit(w.vetCookie, id, rxId, { dosage: "1 tablet", courseDurationDays: 7, medicationId: w.amoxicillin });
    expect(res.status).toBe(200);
    expect(await Prescription.collection.findOne({ _id: new mongoose.Types.ObjectId(rxId) })).toEqual(before);
  });
});

describe("prescriptions - writes only in CLINICAL_EDITABLE (rule 4, assumption option A)", () => {
  it.each(STATUSES.map((status) => [status] as const))("status %s", async (status: AppointmentStatus) => {
    const w = await world();
    const id = await seedAppointment(w, { status });
    const rxId = await seedRx(w, id);
    const allowed = CLINICAL_EDITABLE.includes(status);

    const created = await create(w.vetCookie, id, body(w, { dosage: "new" }));
    const unchanged = await edit(w.vetCookie, id, rxId, { dosage: "1 tablet" });
    const edited = await edit(w.vetCookie, id, rxId, { dosage: "edited" });

    if (allowed) {
      expect(created.status).toBe(201);
      expect(edited.status).toBe(200);
      expect(await Prescription.countDocuments({ appointmentId: id })).toBe(2);
      expect((await Prescription.findById(rxId).lean())?.dosage).toBe("edited");
    } else {
      expectProblem(created, 409);
      expectProblem(edited, 409);
      expectProblem(unchanged, 409); // an unchanged PATCH is still refused in a frozen status
      expect(await Prescription.countDocuments({ appointmentId: id })).toBe(1);
      expect((await Prescription.findById(rxId).lean())?.dosage).toBe("1 tablet");
      expect(detail(created)).toMatch(TERMINAL.includes(status) ? /closed or cancelled/i : /CheckIn, InProgress, OnHold/);
    }
  });

  it("answers 409 for a new valid medication only after the 400 checks (400 before 409)", async () => {
    const w = await world();
    const id = await seedAppointment(w, { status: STATUS.READY });
    const rxId = await seedRx(w, id);
    expectProblem(await create(w.vetCookie, id, body(w, { medicationId: w.retired })), 400);
    expectProblem(await create(w.vetCookie, id, body(w)), 409);
    expectProblem(await edit(w.vetCookie, id, rxId, { medicationId: w.retired }), 400);
    expectProblem(await edit(w.vetCookie, id, rxId, { medicationId: w.carprofen }), 409);
  });

  it("the Administrator is 403, not 409, in a frozen status (role-level before state)", async () => {
    const w = await world();
    const id = await seedAppointment(w, { status: STATUS.CLOSED });
    expectProblem(await create(w.adminCookie, id, body(w)), 403);
  });
});

describe("prescriptions - not an audited change, not an appointment write", () => {
  it("writes no audit entry and leaves the appointment version and outbox alone", async () => {
    const w = await world();
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    const before = await rawAppointment(id);

    const created = rx(await create(w.vetCookie, id, body(w)));
    await edit(w.vetCookie, id, created.id, { dosage: "2 tablets", courseDurationDays: 10 });

    const after = await rawAppointment(id);
    expect(after?.version).toBe(before?.version);
    expect(after?.auditOutbox).toEqual([]);
    expect(await AuditLog.countDocuments()).toBe(0);
    expect(after).toEqual(before);
  });
});

describe("prescriptions - no delete (BE-1)", () => {
  const routeDir = path.resolve(__dirname, "../../src/app/api/appointments/[id]/prescriptions");

  it("exports no DELETE or PUT handler on either route and no route addresses deletion", () => {
    for (const mod of [listModule, itemModule]) {
      expect(Object.keys(mod)).not.toContain("DELETE");
      expect(Object.keys(mod)).not.toContain("PUT");
    }
    expect(Object.keys(listModule).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(["GET", "POST"]);
    expect(Object.keys(itemModule).filter((key) => /^[A-Z]+$/.test(key))).toEqual(["PATCH"]);

    const entries = readdirSync(routeDir, { withFileTypes: true }).map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`);
    expect(entries.sort()).toEqual(["[rxId]/", "route.ts"]);
    expect(readdirSync(path.join(routeDir, "[rxId]"))).toEqual(["route.ts"]);
  });
});

describe("prescriptions - registration", () => {
  it("registers Prescription, keeps autoIndex and creates its appointmentId index on a never-seeded database", async () => {
    expect(getRegisteredModels().map((model) => model.modelName)).toContain("Prescription");
    expect(Prescription.schema.options.autoIndex).not.toBe(false);

    await mongoose.connection.dropDatabase();
    await bootstrapDb();
    const indexes = await Prescription.collection.indexes();
    const index = indexes.find((candidate) => candidate.name === "appointmentId_createdAt");
    expect(index?.key).toEqual({ appointmentId: 1, createdAt: 1 });
  });
});
