import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as itemsModule from "@/app/api/appointments/[id]/line-items/route";
import * as itemModule from "@/app/api/appointments/[id]/line-items/[itemId]/route";
import { setAuditFault } from "@/server/audit/fault";
import { flushAllOutboxes } from "@/server/audit/outbox";
import { bootstrapDb } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { Employee } from "@/server/models/employee";
import { Medication } from "@/server/models/medication";
import { Owner } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { Service } from "@/server/models/service";
import { LINE_ITEM_EDITABLE, STATUS, STATUSES, type AppointmentStatus } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { MAX_LINE_ITEM_QUANTITY } from "@/shared/schemas/line-item";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createUser, loginCookie, type TestUser } from "../helpers/users";

const { POST } = itemsModule;
const { PATCH, DELETE } = itemModule;

beforeAll(async () => {
  await connectTestDb();
  await bootstrapDb();
});

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  setAuditFault(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await closeTestDb();
});

const add = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(POST, { method: "POST", path: `/api/appointments/${id}/line-items`, cookie, body, params: { id } });
const edit = (cookie: string | undefined, id: string, itemId: string, body: unknown) =>
  invoke(PATCH, {
    method: "PATCH",
    path: `/api/appointments/${id}/line-items/${itemId}`,
    cookie,
    body,
    params: { id, itemId },
  });
const del = (cookie: string | undefined, id: string, itemId: string) =>
  invoke(DELETE, {
    method: "DELETE",
    path: `/api/appointments/${id}/line-items/${itemId}`,
    cookie,
    params: { id, itemId },
  });

const missingId = () => String(new mongoose.Types.ObjectId());
const view = (res: InvokeResult) => res.json as ViewShape;
const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;

interface LineItemShape {
  id: string;
  type: string;
  refId: string;
  nameSnapshot: string;
  categorySnapshot?: string;
  quantity: number;
  unitPrice: number;
  performerId?: string;
  lineTotal: number;
}
interface ViewShape {
  id: string;
  total: number;
  paidAmount: number;
  balanceDue: number;
  version: number;
  lineItems: LineItemShape[];
}

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

interface World {
  admin: TestUser;
  adminCookie: string;
  vet: TestUser;
  vetCookie: string;
  otherVetCookie: string;
  ownerCookie: string;
  ownerId: string;
  petId: string;
  checkup: { id: string; price: number };
  vaccine: { id: string; price: number };
  drug: { id: string; salePrice: number };
}

async function world(): Promise<World> {
  const admin = await createUser(ROLES.ADMINISTRATOR, { fullName: "Admin Reception" });
  const vet = await createUser(ROLES.VETERINARIAN, { fullName: "Dr. Assigned" });
  const otherVet = await createUser(ROLES.VETERINARIAN, { fullName: "Dr. Other" });
  const owner = await Owner.create({ fullName: "Ann Owner", phone: "5550100001" });
  const ownerId = String(owner._id);
  const ownerUser = await createUser(ROLES.PET_OWNER, { ownerId });
  const pet = await Pet.create({ ownerId, name: "Rex", species: "dog", weightKg: 10 });
  const checkup = await Service.create({ code: "EXAM-1", name: "Examination", category: "examination", durationMinutes: 30, price: 2500 });
  const vaccine = await Service.create({ code: "VAC-1", name: "Rabies vaccine", category: "vaccination", durationMinutes: 10, price: 1999 });
  const drug = await Medication.create({ sku: "MED-1", name: "Amoxicillin", dosageForm: "tablet", purchasePrice: 100, salePrice: 450 });
  return {
    admin,
    adminCookie: await loginCookie(admin),
    vet,
    vetCookie: await loginCookie(vet),
    otherVetCookie: await loginCookie(otherVet),
    ownerCookie: await loginCookie(ownerUser),
    ownerId,
    petId: String(pet._id),
    checkup: { id: String(checkup._id), price: 2500 },
    vaccine: { id: String(vaccine._id), price: 1999 },
    drug: { id: String(drug._id), salePrice: 450 },
  };
}

interface Seed {
  status?: AppointmentStatus;
  doctor?: TestUser | null;
  extra?: Record<string, unknown>;
}

/** Direct insert: arranges data, including statuses and money the API cannot reach yet. */
async function seed(w: World, input: Seed = {}): Promise<string> {
  const doctor = input.doctor === undefined ? w.vet : input.doctor;
  const doc = await Appointment.create({
    scheduledAt: new Date("2026-06-01T09:00:00Z"),
    petId: w.petId,
    ownerId: w.ownerId,
    responsibleAdminId: w.admin.employeeId,
    ...(doctor ? { doctorId: doctor.employeeId } : {}),
    status: input.status ?? STATUS.IN_PROGRESS,
    ...input.extra,
  });
  return String(doc._id);
}

const raw = (id: string) =>
  Appointment.collection.findOne({ _id: new mongoose.Types.ObjectId(id) }) as Promise<
    (Record<string, unknown> & { lineItems: Record<string, unknown>[]; auditOutbox: Record<string, unknown>[] }) | null
  >;

const auditRows = (id: string) => AuditLog.find({ entityType: "Appointment", entityId: id }).sort({ at: 1 }).lean();

describe("line-item endpoints - order of checks (TASK 5.4)", () => {
  it("answers 401 without a session", async () => {
    const w = await world();
    const id = await seed(w);
    const itemId = missingId();
    expectProblem(await add(undefined, id, { type: "service", refId: w.checkup.id, quantity: 1 }), 401);
    expectProblem(await edit(undefined, id, itemId, { quantity: 2 }), 401);
    expectProblem(await del(undefined, id, itemId), 401);
  });

  it("answers 403 to a Pet Owner before anything else: bad body, missing ids, malformed id", async () => {
    const w = await world();
    const id = await seed(w);
    expectProblem(await add(w.ownerCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 }), 403);
    expectProblem(await add(w.ownerCookie, missingId(), { total: 1, nonsense: true }), 403);
    expectProblem(await add(w.ownerCookie, "not-an-id", {}), 403);
    expectProblem(await edit(w.ownerCookie, id, missingId(), { quantity: 2 }), 403);
    expectProblem(await edit(w.ownerCookie, "bad", "bad", { unitPrice: 1 }), 403);
    expectProblem(await del(w.ownerCookie, id, missingId()), 403);
    expectProblem(await del(w.ownerCookie, "bad", "bad"), 403);
    expect((await raw(id))?.lineItems).toHaveLength(0);
  });

  it("answers 400 before 404: an invalid body on a missing appointment, malformed ids", async () => {
    const w = await world();
    expectProblem(await add(w.adminCookie, missingId(), { total: 1 }), 400);
    expectProblem(await add(w.vetCookie, "not-an-id", { type: "service", refId: w.checkup.id, quantity: 1 }), 400);
    expectProblem(await edit(w.adminCookie, missingId(), missingId(), { unitPrice: 5 }), 400);
    expectProblem(await edit(w.adminCookie, missingId(), "not-an-id", { quantity: 2 }), 400);
    expectProblem(await del(w.adminCookie, missingId(), "not-an-id"), 400);
  });

  it("answers 404 with one body for an UNASSIGNED Veterinarian, a missing appointment and a missing item", async () => {
    const w = await world();
    const id = await seed(w);
    const added = view(await add(w.vetCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 }));
    const itemId = added.lineItems[0].id;
    const body = { type: "service", refId: w.checkup.id, quantity: 1 };

    const missing = await add(w.adminCookie, missingId(), body);
    expectProblem(missing, 404);
    const unassignedAdd = await add(w.otherVetCookie, id, body);
    expectProblem(unassignedAdd, 404);
    expect(unassignedAdd.text).toBe(missing.text);
    const unassignedEdit = await edit(w.otherVetCookie, id, itemId, { quantity: 5 });
    expect(unassignedEdit.status).toBe(404);
    expect(unassignedEdit.text).toBe(missing.text);
    const unassignedDel = await del(w.otherVetCookie, id, itemId);
    expect(unassignedDel.status).toBe(404);
    expect(unassignedDel.text).toBe(missing.text);

    expectProblem(await edit(w.vetCookie, id, missingId(), { quantity: 2 }), 404);
    expectProblem(await del(w.vetCookie, id, missingId()), 404);
    expectProblem(await edit(w.adminCookie, missingId(), itemId, { quantity: 2 }), 404);

    const stored = await raw(id);
    expect(stored?.lineItems).toHaveLength(1);
    expect(stored?.version).toBe(1);
  });

  it("answers 404 before 409 and 400 on a reference: a closed appointment of another doctor", async () => {
    const w = await world();
    const id = await seed(w, { status: STATUS.CLOSED });
    expectProblem(await add(w.otherVetCookie, id, { type: "service", refId: missingId(), quantity: 1 }), 404);
  });

  it("lets the Administrator edit any appointment and the assigned Veterinarian their own", async () => {
    const w = await world();
    const withDoctor = await seed(w);
    const withoutDoctor = await seed(w, { doctor: null, status: STATUS.APPOINTMENT });
    const body = { type: "service", refId: w.checkup.id, quantity: 1 };
    expect((await add(w.adminCookie, withDoctor, body)).status).toBe(201);
    expect((await add(w.adminCookie, withoutDoctor, body)).status).toBe(201);
    expect((await add(w.vetCookie, withDoctor, body)).status).toBe(201);
    expectProblem(await add(w.vetCookie, withoutDoctor, body), 404);
  });
});

describe("POST /api/appointments/:id/line-items - totals and snapshots", () => {
  it("snapshots a service and a medication and recomputes the total as the sum of quantity x unitPrice", async () => {
    const w = await world();
    const id = await seed(w);

    const first = await add(w.vetCookie, id, { type: "service", refId: w.vaccine.id, quantity: 2 });
    expect(first.status).toBe(201);
    const afterFirst = view(first);
    expect(afterFirst.total).toBe(2 * 1999);
    expect(afterFirst.balanceDue).toBe(2 * 1999);
    expect(afterFirst.lineItems).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f]{24}$/),
        type: "service",
        refId: w.vaccine.id,
        nameSnapshot: "Rabies vaccine",
        categorySnapshot: "vaccination",
        quantity: 2,
        unitPrice: 1999,
        lineTotal: 2 * 1999,
      },
    ]);

    const performer = await Employee.findById(w.vet.employeeId).lean();
    const second = view(
      await add(w.vetCookie, id, { type: "medication", refId: w.drug.id, quantity: 3, performerId: String(performer?._id) }),
    );
    expect(second.lineItems).toHaveLength(2);
    expect(second.lineItems[1]).toMatchObject({
      type: "medication",
      nameSnapshot: "Amoxicillin",
      quantity: 3,
      unitPrice: 450,
      lineTotal: 1350,
      performerId: w.vet.employeeId,
    });
    expect(second.lineItems[1]).not.toHaveProperty("categorySnapshot");
    expect(second.total).toBe(2 * 1999 + 3 * 450);

    const stored = await raw(id);
    expect(stored?.total).toBe(2 * 1999 + 3 * 450);
    const sum = (stored?.lineItems ?? []).reduce((acc, item) => acc + (item.quantity as number) * (item.unitPrice as number), 0);
    expect(stored?.total).toBe(sum);
  });

  it("keeps existing appointments unchanged when the price list changes afterwards", async () => {
    const w = await world();
    const id = await seed(w);
    const added = view(await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 2 }));
    const itemId = added.lineItems[0].id;

    await Service.updateOne({ _id: w.checkup.id }, { price: 9900, name: "Examination (new)" });
    await Medication.updateOne({ _id: w.drug.id }, { salePrice: 8800 });

    const read = await raw(id);
    expect(read?.total).toBe(5000);
    expect(read?.lineItems[0]).toMatchObject({ nameSnapshot: "Examination", unitPrice: 2500, lineTotal: 5000 });

    // A later quantity change still uses the snapshot, not the new list price.
    const updated = view(await edit(w.adminCookie, id, itemId, { quantity: 3 }));
    expect(updated.lineItems[0]).toMatchObject({ unitPrice: 2500, lineTotal: 7500, nameSnapshot: "Examination" });
    expect(updated.total).toBe(7500);

    // A new item gets the new price: snapshots are per item.
    const next = view(await add(w.adminCookie, id, { type: "medication", refId: w.drug.id, quantity: 1 }));
    expect(next.lineItems[1].unitPrice).toBe(8800);
    expect(next.total).toBe(7500 + 8800);
  });

  it("answers 400 for every client-supplied computed field and writes nothing", async () => {
    const w = await world();
    const id = await seed(w);
    for (const extra of [{ unitPrice: 1 }, { lineTotal: 1 }, { total: 1 }, { nameSnapshot: "x" }]) {
      const res = await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1, ...extra });
      expectProblem(res, 400);
      expect(fieldErrors(res)[Object.keys(extra)[0]]).toBeDefined();
    }
    const stored = await raw(id);
    expect(stored?.lineItems).toHaveLength(0);
    expect(stored?.total).toBe(0);
    expect(stored?.version).toBe(0);
  });

  it("answers 400 with per-field errors for an invalid body", async () => {
    const w = await world();
    const id = await seed(w);
    const res = await add(w.adminCookie, id, { type: "gift", refId: "nope", quantity: 0, performerId: "x" });
    expectProblem(res, 400);
    expect(Object.keys(fieldErrors(res)).sort()).toEqual(["performerId", "quantity", "refId", "type"]);
    expectProblem(await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1.5 }), 400);
    expectProblem(await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: MAX_LINE_ITEM_QUANTITY + 1 }), 400);
    const malformed = await invoke(POST, {
      method: "POST",
      path: `/api/appointments/${id}/line-items`,
      cookie: w.adminCookie,
      rawBody: "{not json",
      params: { id },
    });
    expectProblem(malformed, 400);
  });

  it("answers 400 on refId for an unknown price-list entry and on performerId for a missing or inactive employee", async () => {
    const w = await world();
    const id = await seed(w);
    const unknown = await add(w.adminCookie, id, { type: "service", refId: missingId(), quantity: 1 });
    expectProblem(unknown, 400);
    expect(fieldErrors(unknown).refId).toBeDefined();
    // A service id is not a valid medication id.
    expectProblem(await add(w.adminCookie, id, { type: "medication", refId: w.checkup.id, quantity: 1 }), 400);

    const gone = await Employee.create({ fullName: "Left", role: ROLES.VETERINARIAN, specialization: "therapist", active: false });
    const inactivePerformer = await add(w.adminCookie, id, {
      type: "service",
      refId: w.checkup.id,
      quantity: 1,
      performerId: String(gone._id),
    });
    expectProblem(inactivePerformer, 400);
    expect(fieldErrors(inactivePerformer).performerId).toBeDefined();
    expectProblem(
      await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1, performerId: missingId() }),
      400,
    );
    expect((await raw(id))?.lineItems).toHaveLength(0);
  });

  it("answers 409 for an inactive price-list entry and writes nothing", async () => {
    const w = await world();
    const id = await seed(w);
    await Service.updateOne({ _id: w.checkup.id }, { active: false });
    await Medication.updateOne({ _id: w.drug.id }, { active: false });
    expectProblem(await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 }), 409);
    expectProblem(await add(w.adminCookie, id, { type: "medication", refId: w.drug.id, quantity: 1 }), 409);
    const stored = await raw(id);
    expect(stored?.lineItems).toHaveLength(0);
    expect(stored?.version).toBe(0);
    expect(stored?.auditOutbox).toHaveLength(0);
  });

  it("answers 400 when the total would leave the safe integer range", async () => {
    const w = await world();
    const id = await seed(w);
    const huge = await Service.create({
      code: "HUGE",
      name: "Huge",
      category: "other",
      durationMinutes: 5,
      price: Number.MAX_SAFE_INTEGER,
    });
    const res = await add(w.adminCookie, id, { type: "service", refId: String(huge._id), quantity: 2 });
    expectProblem(res, 400);
    expect((await raw(id))?.lineItems).toHaveLength(0);
  });
});

describe("PATCH and DELETE /api/appointments/:id/line-items/:itemId", () => {
  async function withItems(w: World) {
    const id = await seed(w);
    const a = view(await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 2 }));
    const b = view(await add(w.adminCookie, id, { type: "medication", refId: w.drug.id, quantity: 4 }));
    return { id, first: a.lineItems[0].id, second: b.lineItems[1].id };
  }

  it("changes the quantity, recomputes lineTotal and total, and keeps the other items", async () => {
    const w = await world();
    const { id, first, second } = await withItems(w);
    const res = await edit(w.vetCookie, id, first, { quantity: 5 });
    expect(res.status).toBe(200);
    expect(view(res).total).toBe(5 * 2500 + 4 * 450);
    expect(view(res).lineItems.map((item) => [item.id, item.quantity, item.lineTotal])).toEqual([
      [first, 5, 12500],
      [second, 4, 1800],
    ]);
  });

  it("sets and clears the performer without touching the total or writing an audit entry", async () => {
    const w = await world();
    const { id, first } = await withItems(w);
    const before = await raw(id);
    const set = view(await edit(w.adminCookie, id, first, { performerId: w.vet.employeeId }));
    expect(set.lineItems[0].performerId).toBe(w.vet.employeeId);
    expect(set.total).toBe(before?.total);
    expect(set.version).toBe((before?.version as number) + 1);

    const cleared = view(await edit(w.adminCookie, id, first, { performerId: null }));
    expect(cleared.lineItems[0]).not.toHaveProperty("performerId");
    expect(Object.keys((await raw(id))?.lineItems[0] ?? {})).not.toContain("performerId");

    await flushAllOutboxes();
    expect((await auditRows(id)).map((row) => [row.from, row.to])).toEqual([
      [0, 5000],
      [5000, 6800],
    ]);
  });

  it("is a 200 with no write when nothing differs", async () => {
    const w = await world();
    const { id, first } = await withItems(w);
    const before = await raw(id);
    const res = await edit(w.adminCookie, id, first, { quantity: 2 });
    expect(res.status).toBe(200);
    const after = await raw(id);
    expect(after?.version).toBe(before?.version);
    expect(after?.auditOutbox).toHaveLength(before?.auditOutbox.length ?? -1);
  });

  it("answers 400 for client-supplied unitPrice, lineTotal, total, type and refId, and for an invalid quantity", async () => {
    const w = await world();
    const { id, first } = await withItems(w);
    for (const body of [
      { unitPrice: 1 },
      { lineTotal: 1 },
      { total: 1 },
      { quantity: 1, type: "medication" },
      { quantity: 1, refId: w.drug.id },
      { quantity: 0 },
      { quantity: 1.5 },
      {},
    ]) {
      expectProblem(await edit(w.adminCookie, id, first, body), 400);
    }
    expect((await raw(id))?.total).toBe(6800);
  });

  it("answers 400 on performerId for an inactive employee", async () => {
    const w = await world();
    const { id, first } = await withItems(w);
    const gone = await Employee.create({ fullName: "Left", role: ROLES.VETERINARIAN, specialization: "therapist", active: false });
    const res = await edit(w.adminCookie, id, first, { performerId: String(gone._id) });
    expectProblem(res, 400);
    expect(fieldErrors(res).performerId).toBeDefined();
  });

  it("removes an item, recomputes the total, and reaches 0 when the last one goes", async () => {
    const w = await world();
    const { id, first, second } = await withItems(w);
    const afterFirst = await del(w.vetCookie, id, first);
    expect(afterFirst.status).toBe(200);
    expect(view(afterFirst).total).toBe(1800);
    expect(view(afterFirst).lineItems.map((item) => item.id)).toEqual([second]);

    const afterSecond = view(await del(w.adminCookie, id, second));
    expect(afterSecond.total).toBe(0);
    expect(afterSecond.lineItems).toEqual([]);
    expectProblem(await del(w.adminCookie, id, second), 404);
  });
});

describe("status and money restrictions (rules 7, 14)", () => {
  it.each(STATUSES.map((status) => [status]))("%s: line items are editable only in LINE_ITEM_EDITABLE statuses", async (status) => {
    const w = await world();
    const editable = LINE_ITEM_EDITABLE.includes(status);
    // The item exists in every status; it is arranged directly because the API refuses most statuses.
    const id = await seed(w, { status });
    const open = await seed(w);
    const seeded = view(await add(w.adminCookie, open, { type: "service", refId: w.checkup.id, quantity: 1 }));
    const item = (await raw(open))?.lineItems[0] as Record<string, unknown>;
    await Appointment.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(id) },
      { $set: { lineItems: [item], total: 2500 } },
    );
    const itemId = seeded.lineItems[0].id;
    const before = await raw(id);

    const results = [
      await add(w.vetCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 }),
      await edit(w.vetCookie, id, itemId, { quantity: 2 }),
      await del(w.adminCookie, id, itemId),
    ];

    if (editable) {
      expect(results.map((r) => r.status)).toEqual([201, 200, 200]);
    } else {
      for (const res of results) expectProblem(res, 409);
      const after = await raw(id);
      expect(after?.total).toBe(2500);
      expect(after?.lineItems).toHaveLength(1);
      expect(after?.version).toBe(before?.version);
      expect(after?.auditOutbox).toHaveLength(0);
    }
  });

  it("rejects every edit while paidAmount > 0, even in an editable status (defence in depth)", async () => {
    const w = await world();
    const id = await seed(w);
    const added = view(await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 2 }));
    const itemId = added.lineItems[0].id;
    await Appointment.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { paidAmount: 100 } });
    const before = await raw(id);

    const results = [
      await add(w.vetCookie, id, { type: "medication", refId: w.drug.id, quantity: 1 }),
      await edit(w.vetCookie, id, itemId, { quantity: 1 }),
      await del(w.adminCookie, id, itemId),
    ];
    for (const res of results) {
      expectProblem(res, 409);
      expect((res.json as { detail: string }).detail).toMatch(/money/i);
    }
    const after = await raw(id);
    expect(after?.total).toBe(5000);
    expect(after?.lineItems).toHaveLength(1);
    expect(after?.version).toBe(before?.version);
  });

  it("keeps the guarantee when paidAmount changes between the check and the write (the write filter)", async () => {
    const w = await world();
    const id = await seed(w);
    const original = Appointment.findOneAndUpdate.bind(Appointment) as (...args: unknown[]) => unknown;
    let raced = false;
    vi.spyOn(Appointment, "findOneAndUpdate").mockImplementation(((...args: unknown[]) => {
      if (!raced) {
        raced = true;
        // A payment lands after the service read the appointment; `version` is not touched, so only
        // the `paidAmount: 0` condition of the write can stop the change.
        return Appointment.collection
          .updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { paidAmount: 100 } })
          .then(() => original(...args));
      }
      return original(...args);
    }) as never);

    const res = await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 });
    expectProblem(res, 409);
    const stored = await raw(id);
    expect(stored?.lineItems).toHaveLength(0);
    expect(stored?.total).toBe(0);
    expect(stored?.auditOutbox).toHaveLength(0);
  });

  it("answers 409 for a closed or cancelled appointment with the frozen message", async () => {
    const w = await world();
    for (const status of [STATUS.CLOSED, STATUS.CANCELLED]) {
      const id = await seed(w, { status });
      const res = await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 });
      expectProblem(res, 409);
      expect((res.json as { detail: string }).detail).toMatch(/closed or cancelled/i);
    }
  });

  it("is a 409 (not a 200 no-op) to repeat an unchanged edit in a frozen status", async () => {
    const w = await world();
    const open = await seed(w);
    const added = view(await add(w.adminCookie, open, { type: "service", refId: w.checkup.id, quantity: 2 }));
    await Appointment.collection.updateOne({ _id: new mongoose.Types.ObjectId(open) }, { $set: { status: STATUS.READY } });
    expectProblem(await edit(w.adminCookie, open, added.lineItems[0].id, { quantity: 2 }), 409);
  });
});

describe("audit of total changes (rules 2, 9)", () => {
  it("writes exactly one total.changed entry per total change, atomically with the change", async () => {
    const w = await world();
    const id = await seed(w);
    const a = view(await add(w.vetCookie, id, { type: "service", refId: w.checkup.id, quantity: 2 }));
    const itemId = a.lineItems[0].id;
    await edit(w.adminCookie, id, itemId, { quantity: 3 });
    await add(w.adminCookie, id, { type: "medication", refId: w.drug.id, quantity: 2 });
    await del(w.adminCookie, id, itemId);

    expect((await raw(id))?.auditOutbox.length).toBe(0); // flushed after each write
    const rows = await auditRows(id);
    expect(rows.map((row) => [row.action, row.field, row.from, row.to])).toEqual([
      ["total.changed", "total", 0, 5000],
      ["total.changed", "total", 5000, 7500],
      ["total.changed", "total", 7500, 8400],
      ["total.changed", "total", 8400, 900],
    ]);
    expect(rows[0]).toMatchObject({ actorRole: ROLES.VETERINARIAN, actorId: expect.anything() });
    expect(rows[1]).toMatchObject({ actorRole: ROLES.ADMINISTRATOR });
    expect(String(rows[0].entityId)).toBe(id);
    const stored = await raw(id);
    expect(stored?.version).toBe(4);
    expect(stored?.total).toBe(900);

    await flushAllOutboxes();
    expect(await auditRows(id)).toHaveLength(4);
  });

  it("writes no entry when the total does not change (a zero-price item) but still bumps the version", async () => {
    const w = await world();
    const id = await seed(w);
    const free = await Service.create({ code: "FREE", name: "Free check", category: "other", durationMinutes: 5, price: 0 });
    const res = await add(w.adminCookie, id, { type: "service", refId: String(free._id), quantity: 1 });
    expect(res.status).toBe(201);
    expect(view(res).total).toBe(0);
    const stored = await raw(id);
    expect(stored?.version).toBe(1);
    expect(stored?.auditOutbox).toHaveLength(0);
    expect(await auditRows(id)).toHaveLength(0);
  });

  it("keeps the entry in the outbox when the projection fails, and projects it once later", async () => {
    const w = await world();
    const id = await seed(w);
    setAuditFault((stage) => {
      if (stage === "project") throw new Error("projection down");
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 });
    expect(res.status).toBe(201); // the committed write is not failed by the projection
    errors.mockRestore();

    const stored = await raw(id);
    expect(stored?.total).toBe(2500);
    expect(stored?.auditOutbox).toHaveLength(1);
    expect(stored?.auditOutbox[0]).toMatchObject({ action: "total.changed", field: "total", from: 0, to: 2500 });
    expect(await auditRows(id)).toHaveLength(0);

    setAuditFault(null);
    await flushAllOutboxes();
    await flushAllOutboxes();
    expect(await auditRows(id)).toHaveLength(1);
    expect((await raw(id))?.auditOutbox).toHaveLength(0);
  });

  it("never loses the entry when the process dies right after the commit", async () => {
    const w = await world();
    const id = await seed(w);
    setAuditFault((stage) => {
      if (stage === "afterCommit") throw new Error("crash after commit");
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 });
    errors.mockRestore();
    expect(res.status).toBe(500);
    setAuditFault(null);

    const stored = await raw(id);
    expect(stored?.total).toBe(2500);
    expect(stored?.auditOutbox).toHaveLength(1);
    await flushAllOutboxes();
    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ from: 0, to: 2500 });
  });

  it("keeps total, items and audit consistent under parallel edits", async () => {
    const w = await world();
    const id = await seed(w);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 })),
    );
    const ok = results.filter((res) => res.status === 201).length;
    expect(ok).toBeGreaterThanOrEqual(1);
    for (const res of results) expect([201, 409]).toContain(res.status);

    const stored = await raw(id);
    expect(stored?.lineItems).toHaveLength(ok);
    expect(stored?.total).toBe(ok * 2500);
    expect(stored?.version).toBe(ok);
    await flushAllOutboxes();
    const rows = await auditRows(id);
    expect(rows).toHaveLength(ok);
    const chain = rows.map((row) => [row.from, row.to]).sort((x, y) => (x[0] as number) - (y[0] as number));
    chain.forEach(([from, to], index) => {
      expect(from).toBe(index * 2500);
      expect(to).toBe((index + 1) * 2500);
    });
  });
});

describe("route modules", () => {
  it("export only the line-item handlers", () => {
    expect(Object.keys(itemsModule).filter((key) => /^[A-Z]+$/.test(key))).toEqual(["POST"]);
    expect(Object.keys(itemModule).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(["DELETE", "PATCH"]);
  });

  it("do not expose the audit outbox or internals in the returned view", async () => {
    const w = await world();
    const id = await seed(w);
    const res = await add(w.adminCookie, id, { type: "service", refId: w.checkup.id, quantity: 1 });
    expect(res.text).not.toContain("auditOutbox");
    expect(res.text).not.toContain("entryId");
  });
});
