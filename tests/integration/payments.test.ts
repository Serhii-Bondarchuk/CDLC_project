import { readdirSync } from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as paymentsRoute from "@/app/api/appointments/[id]/payments/route";
import * as refundsRoute from "@/app/api/appointments/[id]/refunds/route";
import * as transitionsRoute from "@/app/api/appointments/[id]/transitions/route";
import { setAuditFault } from "@/server/audit/fault";
import { flushAllOutboxes } from "@/server/audit/outbox";
import { bootstrapDb, getRegisteredModels } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { Owner } from "@/server/models/owner";
import { Payment } from "@/server/models/payment";
import { Pet } from "@/server/models/pet";
import { reconcilePending } from "@/server/services/payment-service";
import { PAYABLE, STATUS, STATUSES } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { MAX_REASON_LENGTH } from "@/shared/schemas/transition";
import { assertAuditConsistent, auditTrail } from "../helpers/audit-consistency";
import {
  createAppointmentWorld,
  rawAppointment,
  seedAppointment,
  type AppointmentWorld,
} from "../helpers/appointment-world";
import { assertSafeDatabaseName, closeTestDb, connectTestDb, DEFAULT_TEST_URI, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createUser, loginCookie } from "../helpers/users";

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

let w: AppointmentWorld;

beforeEach(async () => {
  await resetDb();
  w = await createAppointmentWorld();
  vi.spyOn(console, "error").mockImplementation(() => undefined); // injected faults are logged
});

afterEach(() => {
  setAuditFault(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await closeTestDb();
});

const pay = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(paymentsRoute.POST, { method: "POST", path: `/api/appointments/${id}/payments`, cookie, body, params: { id } });
const listPayments = (cookie: string | undefined, id: string, query = "") =>
  invoke(paymentsRoute.GET, { path: `/api/appointments/${id}/payments${query}`, cookie, params: { id } });
const refund = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(refundsRoute.POST, { method: "POST", path: `/api/appointments/${id}/refunds`, cookie, body, params: { id } });
const transition = (cookie: string, id: string, body: unknown) =>
  invoke(transitionsRoute.POST, { method: "POST", path: `/api/appointments/${id}/transitions`, cookie, body, params: { id } });

const missingId = () => String(new mongoose.Types.ObjectId());
const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;
const keys = (value: unknown) => Object.keys(value as object).sort();

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

interface Outcome {
  payment: Record<string, unknown> & { id: string };
  appointment: Record<string, unknown> & {
    paidAmount: number;
    balanceDue: number;
    version: number;
    allowedTransitions: { to: string; blockedReason: string | null }[];
    permissions: Record<string, boolean>;
  };
  paidAmount: number;
  balanceDue: number;
}
const outcome = (res: InvokeResult) => res.json as Outcome;

/** An appointment seeded directly in the payable status with a total and nothing paid. */
const seedReady = (total = 10000, extra: Record<string, unknown> = {}) =>
  seedAppointment(w, { status: STATUS.READY, extra: { total, paidAmount: 0, ...extra } });

const storedPaid = async (id: string) => (await rawAppointment(id))?.paidAmount as number;

/** Σ applied payments − Σ applied refunds, straight from the collection. */
async function backedAmount(id: string): Promise<number> {
  const rows = await Payment.collection.find({ appointmentId: new mongoose.Types.ObjectId(id), state: "applied" }).toArray();
  return rows.reduce((sum, row) => sum + (row.kind === "payment" ? 1 : -1) * (row.amount as number), 0);
}
const paymentCount = (id: string, state?: string) =>
  Payment.collection.countDocuments({ appointmentId: new mongoose.Types.ObjectId(id), ...(state ? { state } : {}) });

describe("recording a payment", () => {
  it("answers 201 with the payment and the updated appointment, and changes paidAmount atomically with its audit entry", async () => {
    const id = await seedReady(10000);
    const res = await pay(w.adminCookie, id, { amount: 4000, method: "cash" });
    expect(res.status).toBe(201);

    const body = outcome(res);
    expect(body.payment).toMatchObject({
      appointmentId: id,
      kind: "payment",
      amount: 4000,
      method: "cash",
      recordedBy: w.admin.employeeId,
      recordedByName: "Admin Reception",
    });
    expect(body.paidAmount).toBe(4000);
    expect(body.balanceDue).toBe(6000);
    expect(body.appointment).toMatchObject({ id, paidAmount: 4000, balanceDue: 6000, version: 1 });
    expect(body.appointment.permissions.canRecordPayment).toBe(true);
    expect(body.appointment.permissions.canRecordRefund).toBe(true);
    expect(body.appointment.allowedTransitions.find((edge) => edge.to === STATUS.PAID)?.blockedReason).toEqual(expect.any(String));
    expect(Math.abs(Date.parse(body.payment.paidAt as string) - Date.now())).toBeLessThan(60_000);

    const stored = await rawAppointment(id);
    expect(stored).toMatchObject({ paidAmount: 4000, version: 1, status: STATUS.READY });
    expect(stored?.auditOutbox).toEqual([]);
    expect(await Payment.collection.findOne({ _id: new mongoose.Types.ObjectId(body.payment.id) })).toMatchObject({ state: "applied" });

    const rows = await AuditLog.find({ entityType: "Appointment", entityId: id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "payment.recorded",
      field: "paidAmount",
      from: 0,
      to: 4000,
      actorRole: ROLES.ADMINISTRATOR,
      sourceEntryId: `pay:${body.payment.id}`,
    });
    expect(String(rows[0].actorId)).toBe(w.admin.id);
    expect(rows[0].reason).toBeUndefined();
    await assertAuditConsistent(id, { initialStatus: STATUS.READY, expectedEntries: 1 });
  });

  it("stores a given paidAt as UTC", async () => {
    const id = await seedReady();
    const res = await pay(w.adminCookie, id, { amount: 100, method: "card", paidAt: "2026-05-01T09:30:00+02:00" });
    expect(res.status).toBe(201);
    expect(outcome(res).payment.paidAt).toBe("2026-05-01T07:30:00.000Z");
  });

  it.each(STATUSES.filter((status) => status !== PAYABLE))("is a 409 in status %s: nothing written, no document left behind", async (status) => {
    const id = await seedAppointment(w, { status, extra: { total: 10000, paidAmount: 0 } });
    const res = await pay(w.adminCookie, id, { amount: 100, method: "cash" });
    expectProblem(res, 409);
    expect((res.json as { detail: string }).detail).toContain(PAYABLE);
    expect(await storedPaid(id)).toBe(0);
    expect((await rawAppointment(id))?.version).toBe(0);
    expect(await paymentCount(id)).toBe(0);
    expect(await auditTrail(id)).toHaveLength(0);
  });

  it("is a 409 above the balance due, after a partial payment as well, and a zero-total appointment takes none", async () => {
    const id = await seedReady(1000);
    expectProblem(await pay(w.adminCookie, id, { amount: 1001, method: "cash" }), 409);
    expect((await pay(w.adminCookie, id, { amount: 600, method: "cash" })).status).toBe(201);
    expectProblem(await pay(w.adminCookie, id, { amount: 401, method: "cash" }), 409);
    expect(await storedPaid(id)).toBe(600);
    expect(await paymentCount(id)).toBe(1);

    const zero = await seedReady(0);
    expectProblem(await pay(w.adminCookie, zero, { amount: 1, method: "cash" }), 409);
    expect(await paymentCount(zero)).toBe(0);
  });

  it("reaches paidAmount == total with exact payments and then Ready -> Paid succeeds", async () => {
    const id = await seedReady(1000);
    expect((await pay(w.adminCookie, id, { amount: 400, method: "cash" })).status).toBe(201);
    expectProblem(await transition(w.adminCookie, id, { to: STATUS.PAID }), 409);
    const last = await pay(w.adminCookie, id, { amount: 600, method: "transfer" });
    expect(last.status).toBe(201);
    expect(outcome(last).balanceDue).toBe(0);
    expect(outcome(last).appointment.allowedTransitions.find((edge) => edge.to === STATUS.PAID)?.blockedReason).toBeNull();
    expect(outcome(last).appointment.permissions.canRecordPayment).toBe(false);

    const paid = await transition(w.adminCookie, id, { to: STATUS.PAID });
    expect(paid.status).toBe(200);
    expect(await backedAmount(id)).toBe(1000);
    await assertAuditConsistent(id, { initialStatus: STATUS.READY, expectedEntries: 3 });
  });

  it("answers 400 with field errors for an invalid body and writes nothing", async () => {
    const id = await seedReady();
    const bad: [unknown, string][] = [
      [{ amount: 0, method: "cash" }, "amount"],
      [{ amount: -5, method: "cash" }, "amount"],
      [{ amount: 12.5, method: "cash" }, "amount"],
      [{ amount: "100", method: "cash" }, "amount"],
      [{ method: "cash" }, "amount"],
      [{ amount: 100, method: "bitcoin" }, "method"],
      [{ amount: 100 }, "method"],
      [{ amount: 100, method: "cash", paidAt: "yesterday" }, "paidAt"],
      [{ amount: 100, method: "cash", paidAt: "2999-01-01T00:00:00Z" }, "paidAt"],
      [{ amount: 100, method: "cash", kind: "refund" }, "kind"],
      [{ amount: 100, method: "cash", state: "applied" }, "state"],
      [{ amount: 100, method: "cash", paidAmount: 1 }, "paidAmount"],
      [{ amount: 100, method: "cash", recordedBy: missingId() }, "recordedBy"],
      [{ amount: 100, method: "cash", appointmentId: missingId() }, "appointmentId"],
    ];
    for (const [body, field] of bad) {
      const res = await pay(w.adminCookie, id, body);
      expectProblem(res, 400);
      expect(fieldErrors(res), JSON.stringify(body)).toHaveProperty(field);
    }
    const malformed = await invoke(paymentsRoute.POST, {
      method: "POST",
      path: `/api/appointments/${id}/payments`,
      cookie: w.adminCookie,
      rawBody: "{nope",
      params: { id },
    });
    expectProblem(malformed, 400);
    expect(await paymentCount(id)).toBe(0);
    expect(await storedPaid(id)).toBe(0);
  });

  it("answers 400 for a malformed id and 404 for an unknown one", async () => {
    expectProblem(await pay(w.adminCookie, "not-an-id", { amount: 100, method: "cash" }), 400);
    expectProblem(await pay(w.adminCookie, missingId(), { amount: 100, method: "cash" }), 404);
  });
});

describe("refunds", () => {
  it("records a refund with a reason: paidAmount falls, the entry carries exact from/to and the reason", async () => {
    const id = await seedReady(10000);
    await pay(w.adminCookie, id, { amount: 10000, method: "cash" });
    const res = await refund(w.adminCookie, id, { amount: 2500, method: "card", reason: "  Overcharged  " });
    expect(res.status).toBe(201);

    const body = outcome(res);
    expect(body.payment).toMatchObject({ kind: "refund", amount: 2500, method: "card", reason: "Overcharged" });
    expect(body.paidAmount).toBe(7500);
    expect(body.balanceDue).toBe(2500);
    expect(body.appointment).toMatchObject({ paidAmount: 7500, version: 2 });

    const rows = await AuditLog.find({ entityType: "Appointment", entityId: id, action: "refund.recorded" }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ field: "paidAmount", from: 10000, to: 7500, reason: "Overcharged", sourceEntryId: `pay:${body.payment.id}` });
    expect(await backedAmount(id)).toBe(7500);
    await assertAuditConsistent(id, { initialStatus: STATUS.READY, expectedEntries: 2 });
  });

  it("is a 409 above paidAmount (also with nothing paid) and leaves no document behind", async () => {
    const id = await seedReady(10000);
    expectProblem(await refund(w.adminCookie, id, { amount: 1, method: "cash", reason: "x" }), 409);
    await pay(w.adminCookie, id, { amount: 300, method: "cash" });
    expectProblem(await refund(w.adminCookie, id, { amount: 301, method: "cash", reason: "x" }), 409);
    expect(await storedPaid(id)).toBe(300);
    expect(await paymentCount(id)).toBe(1);
  });

  it.each(STATUSES.filter((status) => status !== PAYABLE))("is a 409 in status %s, Paid included (roll back first)", async (status) => {
    const id = await seedAppointment(w, { status, extra: { total: 1000, paidAmount: status === STATUS.PAID ? 1000 : 0 } });
    const res = await refund(w.adminCookie, id, { amount: 100, method: "cash", reason: "Mistake" });
    expectProblem(res, 409);
    expect((res.json as { detail: string }).detail).toContain(PAYABLE);
    expect(await paymentCount(id)).toBe(0);
    expect(await auditTrail(id)).toHaveLength(0);
  });

  it("answers 400 on `reason` when it is missing, empty, blank or too long", async () => {
    const id = await seedReady();
    await pay(w.adminCookie, id, { amount: 500, method: "cash" });
    for (const reason of [undefined, null, "", "   ", 5, "x".repeat(MAX_REASON_LENGTH + 1)]) {
      const res = await refund(w.adminCookie, id, { amount: 100, method: "cash", ...(reason === undefined ? {} : { reason }) });
      expectProblem(res, 400);
      expect(fieldErrors(res), String(reason)).toHaveProperty("reason");
    }
    expect(await storedPaid(id)).toBe(500);
    expect(await paymentCount(id, "applied")).toBe(1);
  });

  it("answers 400 for client-supplied server-owned fields", async () => {
    const id = await seedReady();
    await pay(w.adminCookie, id, { amount: 500, method: "cash" });
    for (const extra of [{ kind: "payment" }, { paidAt: "2026-05-01T09:30:00Z" }, { recordedBy: missingId() }, { state: "applied" }]) {
      expectProblem(await refund(w.adminCookie, id, { amount: 100, method: "cash", reason: "r", ...extra }), 400);
    }
  });

  it("lets a full refund unblock R3, and the TASK correction path R4 -> refund -> R3 works", async () => {
    const id = await seedReady(1000);
    await pay(w.adminCookie, id, { amount: 1000, method: "cash" });

    const blocked = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS, reason: "Fix the items" });
    expectProblem(blocked, 409); // money is held: refund first
    expect(await storedPaid(id)).toBe(1000);

    expect((await transition(w.adminCookie, id, { to: STATUS.PAID })).status).toBe(200);
    const rollback = await transition(w.adminCookie, id, { to: STATUS.READY, reason: "Payment was recorded wrongly" });
    expect(rollback.status).toBe(200);
    expect((await refund(w.adminCookie, id, { amount: 1000, method: "cash", reason: "Wrong payment" })).status).toBe(201);
    expect(await storedPaid(id)).toBe(0);

    const r3 = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS, reason: "Fix the items" });
    expect(r3.status).toBe(200);
    expect(r3.json).toMatchObject({ status: STATUS.IN_PROGRESS, paidAmount: 0 });
    expect(await backedAmount(id)).toBe(0);
    // payment, T4, R4, refund, R3
    await assertAuditConsistent(id, { initialStatus: STATUS.READY, expectedEntries: 5 });
  });

  it("allows a partial refund and then paying the difference again", async () => {
    const id = await seedReady(1000);
    await pay(w.adminCookie, id, { amount: 1000, method: "cash" });
    await refund(w.adminCookie, id, { amount: 400, method: "cash", reason: "Discount" });
    expect((await pay(w.adminCookie, id, { amount: 400, method: "card" })).status).toBe(201);
    expectProblem(await pay(w.adminCookie, id, { amount: 1, method: "card" }), 409);
    expect(await storedPaid(id)).toBe(1000);
    expect(await backedAmount(id)).toBe(1000);
  });
});

describe("roles and the order of checks (TASK § 5.4)", () => {
  it("answers 403 to a Veterinarian and a Pet Owner on POST payments and refunds, before the body and the id are looked at", async () => {
    const id = await seedReady();
    for (const cookie of [w.vetCookie, w.otherVetCookie, w.ownerCookie]) {
      expectProblem(await pay(cookie, id, { amount: 100, method: "cash" }), 403);
      expectProblem(await pay(cookie, id, { nonsense: true }), 403);
      expectProblem(await pay(cookie, missingId(), { amount: 100, method: "cash" }), 403);
      expectProblem(await pay(cookie, "not-an-id", { amount: 100, method: "cash" }), 403);
      expectProblem(await refund(cookie, id, { amount: 100, method: "cash", reason: "r" }), 403);
      expectProblem(await refund(cookie, id, { amount: 100, method: "cash" }), 403);
      expectProblem(await refund(cookie, missingId(), { amount: 100, method: "cash", reason: "r" }), 403);
    }
    expect(await paymentCount(id)).toBe(0);
    expect(await storedPaid(id)).toBe(0);
  });

  it("answers 401 without or with a bad session on every method", async () => {
    const id = await seedReady();
    for (const cookie of [undefined, "vc_session=garbage"]) {
      expectProblem(await pay(cookie, id, { amount: 100, method: "cash" }), 401);
      expectProblem(await refund(cookie, id, { amount: 100, method: "cash", reason: "r" }), 401);
      expectProblem(await listPayments(cookie, id), 401);
    }
  });

  it("reads the entries as the assigned Veterinarian (staff view), but 404 for an unassigned one and for an unknown id", async () => {
    const id = await seedReady();
    await pay(w.adminCookie, id, { amount: 100, method: "cash" });

    const own = await listPayments(w.vetCookie, id);
    expect(own.status).toBe(200);
    expect(keys((own.json as { items: object[] }).items[0])).toEqual(
      ["amount", "appointmentId", "id", "kind", "method", "paidAt", "recordedBy", "recordedByName"].sort(),
    );

    const foreign = await listPayments(w.otherVetCookie, id);
    const unknown = await listPayments(w.otherVetCookie, missingId());
    expectProblem(foreign, 404);
    expect(foreign.text).toBe(unknown.text);
  });

  it("shows a Pet Owner the allow-list view of their own appointment and 404 for another owner's", async () => {
    const id = await seedReady();
    await pay(w.adminCookie, id, { amount: 700, method: "card" });
    await refund(w.adminCookie, id, { amount: 200, method: "cash", reason: "Internal note about the refund" });

    const own = await listPayments(w.ownerCookie, id);
    expect(own.status).toBe(200);
    const items = (own.json as { items: Record<string, unknown>[] }).items;
    expect(items.map((item) => item.kind)).toEqual(["payment", "refund"]);
    for (const item of items) expect(keys(item)).toEqual(["amount", "id", "kind", "method", "paidAt"]);
    expect(own.text).not.toContain("Internal note");
    expect(own.text).not.toContain(w.admin.employeeId as string);

    const otherOwner = await Owner.create({ fullName: "Bob Other", phone: "5550100002" });
    const otherUser = await createUser(ROLES.PET_OWNER, { ownerId: String(otherOwner._id) });
    const foreign = await listPayments(await loginCookie(otherUser), id);
    expectProblem(foreign, 404);
    expect(foreign.text).toBe((await listPayments(await loginCookie(otherUser), missingId())).text);
  });

  it("answers 400 for a bad query or id on GET", async () => {
    const id = await seedReady();
    expectProblem(await listPayments(w.adminCookie, id, "?page=0"), 400);
    expectProblem(await listPayments(w.adminCookie, id, "?kind=refund"), 400);
    expectProblem(await listPayments(w.adminCookie, "not-an-id"), 400);
  });
});

describe("listing", () => {
  it("returns payments and refunds oldest first with paidAmount and balanceDue, and paginates", async () => {
    const id = await seedReady(1000);
    await pay(w.adminCookie, id, { amount: 300, method: "cash", paidAt: "2026-05-01T08:00:00Z" });
    await pay(w.adminCookie, id, { amount: 200, method: "card", paidAt: "2026-05-01T07:00:00Z" });
    await refund(w.adminCookie, id, { amount: 100, method: "cash", reason: "Rounding" });

    const all = await listPayments(w.adminCookie, id);
    expect(all.json).toMatchObject({ total: 3, page: 1, pageSize: 20, paidAmount: 400, balanceDue: 600 });
    const items = (all.json as { items: { kind: string; amount: number }[] }).items;
    expect(items.map((item) => [item.kind, item.amount])).toEqual([
      ["payment", 200],
      ["payment", 300],
      ["refund", 100],
    ]);

    const second = await listPayments(w.adminCookie, id, "?page=2&pageSize=2");
    expect((second.json as { items: unknown[]; total: number }).items).toHaveLength(1);
    expect((second.json as { total: number }).total).toBe(3);
  });

  it("returns an empty list for an appointment without entries, and never lists another appointment's", async () => {
    const a = await seedReady(1000);
    const b = await seedReady(1000);
    await pay(w.adminCookie, a, { amount: 100, method: "cash" });
    expect((await listPayments(w.adminCookie, b)).json).toMatchObject({ items: [], total: 0 });
    expect(((await listPayments(w.adminCookie, a)).json as { items: unknown[] }).items).toHaveLength(1);
  });
});

describe("concurrency", () => {
  it("two parallel payments that together exceed total: one 201, one 409, paidAmount never above total", async () => {
    const id = await seedReady(1000);
    const results = await Promise.all([
      pay(w.adminCookie, id, { amount: 600, method: "cash" }),
      pay(w.adminCookie, id, { amount: 600, method: "card" }),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(await storedPaid(id)).toBe(600);
    expect(await paymentCount(id)).toBe(1); // the loser's pending document was removed
    expect(await backedAmount(id)).toBe(600);
    await assertAuditConsistent(id, { initialStatus: STATUS.READY, expectedEntries: 1 });
  });

  it("parallel payments that all fit succeed (a lost compare-and-set is re-read, not a 409) with an unbroken from/to chain", async () => {
    const id = await seedReady(1000);
    const results = await Promise.all(Array.from({ length: 5 }, () => pay(w.adminCookie, id, { amount: 100, method: "cash" })));
    expect(results.map((res) => res.status)).toEqual([201, 201, 201, 201, 201]);
    expect(await storedPaid(id)).toBe(500);
    expect((await rawAppointment(id))?.version).toBe(5);

    const trail = (await auditTrail(id)).filter((entry) => entry.field === "paidAmount");
    expect(trail).toHaveLength(5);
    expect(trail.map((entry) => entry.from as number).sort((a, b) => a - b)).toEqual([0, 100, 200, 300, 400]);
    for (const entry of trail) expect((entry.to as number) - (entry.from as number)).toBe(100);
    expect(await backedAmount(id)).toBe(500);
  });

  it("parallel refunds that together exceed paidAmount: one succeeds", async () => {
    const id = await seedReady(1000);
    await pay(w.adminCookie, id, { amount: 500, method: "cash" });
    const results = await Promise.all([
      refund(w.adminCookie, id, { amount: 300, method: "cash", reason: "a" }),
      refund(w.adminCookie, id, { amount: 300, method: "cash", reason: "b" }),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(await storedPaid(id)).toBe(200);
    expect(await backedAmount(id)).toBe(200);
  });

  it("a payment racing a rollback ends consistently and never as a 500", async () => {
    for (let round = 0; round < 3; round += 1) {
      const id = await seedReady(1000);
      const [paid, rolled] = await Promise.all([
        pay(w.adminCookie, id, { amount: 100, method: "cash" }),
        transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS, reason: "Needs a correction" }),
      ]);
      expect([201, 409]).toContain(paid.status);
      expect([200, 409]).toContain(rolled.status);
      expect(!(paid.status === 201 && rolled.status === 200), "money held on a rolled-back appointment").toBe(true);
      expect(await storedPaid(id)).toBe(paid.status === 201 ? 100 : 0);
      expect(await backedAmount(id)).toBe(await storedPaid(id));
    }
  });
});

describe("recovery from a failure between the steps (rule 14.1)", () => {
  it("fault after the insert: paidAmount unchanged, the entry is invisible, reconcile deletes it", async () => {
    const id = await seedReady(1000);
    setAuditFault((stage) => {
      if (stage === "payment:afterInsert") throw new Error("crash after insert");
    });
    expectProblem(await pay(w.adminCookie, id, { amount: 400, method: "cash" }), 500);
    setAuditFault(null);

    expect(await storedPaid(id)).toBe(0);
    expect((await rawAppointment(id))?.version).toBe(0);
    expect(await paymentCount(id, "pending")).toBe(1);
    expect(await auditTrail(id)).toHaveLength(0);
    expect((await listPayments(w.adminCookie, id)).json).toMatchObject({ items: [], total: 0, paidAmount: 0 });

    expect(await reconcilePending({ graceMs: 0 })).toEqual({ applied: 0, deleted: 1 });
    expect(await paymentCount(id)).toBe(0);
    expect(await backedAmount(id)).toBe(await storedPaid(id));
    expect(await reconcilePending({ graceMs: 0 })).toEqual({ applied: 0, deleted: 0 }); // idempotent
  });

  it("fault after the apply: paidAmount and its entry are committed, the entry is pending until reconcile marks it applied", async () => {
    const id = await seedReady(1000);
    setAuditFault((stage) => {
      if (stage === "payment:afterApply") throw new Error("crash after apply");
    });
    expectProblem(await pay(w.adminCookie, id, { amount: 400, method: "cash" }), 500);
    setAuditFault(null);

    expect(await storedPaid(id)).toBe(400);
    expect(await paymentCount(id, "pending")).toBe(1);
    expect((await rawAppointment(id))?.auditOutbox).toHaveLength(1); // not flushed: the audit record exists in the outbox
    await assertAuditConsistent(id, { initialStatus: STATUS.READY, expectedEntries: 1 });
    expect(await backedAmount(id)).toBe(0); // not yet backed by an applied document

    expect(await reconcilePending({ graceMs: 0 })).toEqual({ applied: 1, deleted: 0 });
    expect(await backedAmount(id)).toBe(400);
    expect(await backedAmount(id)).toBe(await storedPaid(id));
    expect(((await listPayments(w.adminCookie, id)).json as { items: unknown[] }).items).toHaveLength(1);

    await flushAllOutboxes();
    await assertAuditConsistent(id, { initialStatus: STATUS.READY, expectedEntries: 1 });
    expect(await AuditLog.countDocuments({ entityType: "Appointment", entityId: id })).toBe(1);
  });

  it("marks a pending entry applied when its audit entry is already in AuditLog (outbox flushed)", async () => {
    const id = await seedReady(1000);
    setAuditFault((stage) => {
      if (stage === "payment:afterApply") throw new Error("crash after apply");
    });
    await pay(w.adminCookie, id, { amount: 250, method: "card" });
    setAuditFault(null);
    await flushAllOutboxes();
    expect((await rawAppointment(id))?.auditOutbox).toEqual([]);

    expect(await reconcilePending({ appointmentId: id, graceMs: 0 })).toEqual({ applied: 1, deleted: 0 });
    expect(await backedAmount(id)).toBe(250);
  });

  it("lists repair themselves: reading the payments of the appointment marks a committed pending entry applied at once", async () => {
    const id = await seedReady(1000);
    setAuditFault((stage) => {
      if (stage === "payment:afterApply") throw new Error("crash after apply");
    });
    await pay(w.adminCookie, id, { amount: 250, method: "card" });
    setAuditFault(null);

    const res = await listPayments(w.adminCookie, id);
    expect((res.json as { items: { amount: number }[] }).items.map((item) => item.amount)).toEqual([250]);
    expect(await backedAmount(id)).toBe(await storedPaid(id));
  });

  it("deletes a pending document nothing refers to only after the grace period, never an applied one", async () => {
    const id = await seedReady(1000);
    await pay(w.adminCookie, id, { amount: 100, method: "cash" });
    await Payment.create({
      appointmentId: id,
      kind: "payment",
      amount: 5,
      paidAt: new Date(),
      method: "cash",
      recordedBy: w.admin.employeeId,
      state: "pending",
    });

    expect(await reconcilePending({ graceMs: 60_000 })).toEqual({ applied: 0, deleted: 0 }); // too young: maybe in flight
    expect(await paymentCount(id, "pending")).toBe(1);
    expect(await reconcilePending({ graceMs: 60_000, now: new Date(Date.now() + 120_000) })).toEqual({ applied: 0, deleted: 1 });
    expect(await paymentCount(id)).toBe(1);
    expect(await paymentCount(id, "applied")).toBe(1);
    expect(await reconcilePending({ graceMs: 0 })).toEqual({ applied: 0, deleted: 0 });
  });

  it("a failed flush after the commit still answers 201 and keeps the entry for the next flush", async () => {
    const id = await seedReady(1000);
    setAuditFault((stage) => {
      if (stage === "project") throw new Error("audit projection is down");
    });
    const res = await pay(w.adminCookie, id, { amount: 100, method: "cash" });
    expect(res.status).toBe(201);
    setAuditFault(null);
    expect((await rawAppointment(id))?.auditOutbox).toHaveLength(1);
    expect(await AuditLog.countDocuments({ entityType: "Appointment", entityId: id })).toBe(0);
    await assertAuditConsistent(id, { initialStatus: STATUS.READY, expectedEntries: 1 });
    await flushAllOutboxes();
    expect(await AuditLog.countDocuments({ entityType: "Appointment", entityId: id })).toBe(1);
    expect(await paymentCount(id, "applied")).toBe(1);
  });
});

describe("audit trail", () => {
  it("writes exactly one entry per payment and refund with exact from/to, in order", async () => {
    const id = await seedReady(2000);
    await pay(w.adminCookie, id, { amount: 500, method: "cash" });
    await pay(w.adminCookie, id, { amount: 700, method: "card" });
    await refund(w.adminCookie, id, { amount: 400, method: "cash", reason: "Wrong amount" });
    expectProblem(await pay(w.adminCookie, id, { amount: 5000, method: "cash" }), 409); // rejected: no entry

    const trail = await auditTrail(id);
    expect(trail.map((entry) => [entry.action, entry.from, entry.to])).toEqual([
      ["payment.recorded", 0, 500],
      ["payment.recorded", 500, 1200],
      ["refund.recorded", 1200, 800],
    ]);
    expect(trail[2].reason).toBe("Wrong amount");
    expect(trail[0].reason).toBeUndefined();
    await assertAuditConsistent(id, { initialStatus: STATUS.READY, expectedEntries: 3 });
    expect(await storedPaid(id)).toBe(800);
    expect((await rawAppointment(id))?.version).toBe(3);
  });
});

describe("immutability (rule 14.3, BE-1)", () => {
  it("exports no handler for PATCH, PUT or DELETE (Next.js answers 405) and no route addresses a single payment", () => {
    expect(Object.keys(paymentsRoute).filter((name) => /^[A-Z]+$/.test(name)).sort()).toEqual(["GET", "POST"]);
    expect(Object.keys(refundsRoute).filter((name) => /^[A-Z]+$/.test(name))).toEqual(["POST"]);

    const root = path.join(process.cwd(), "src", "app", "api", "appointments", "[id]");
    expect(readdirSync(path.join(root, "payments"))).toEqual(["route.ts"]);
    expect(readdirSync(path.join(root, "refunds"))).toEqual(["route.ts"]);
  });

  it("makes the Payment model refuse every Mongoose update and delete, and a re-save", async () => {
    const id = await seedReady(1000);
    const created = await Payment.create({
      appointmentId: id,
      kind: "payment",
      amount: 100,
      paidAt: new Date(),
      method: "cash",
      recordedBy: w.admin.employeeId,
      state: "applied",
    });
    const filter = { _id: created._id };
    const attempts: Promise<unknown>[] = [
      Payment.updateOne(filter, { $set: { amount: 1 } }).exec(),
      Payment.updateMany(filter, { $set: { amount: 1 } }).exec(),
      Payment.findOneAndUpdate(filter, { $set: { amount: 1 } }).exec(),
      Payment.replaceOne(filter, { amount: 1 }).exec(),
      Payment.deleteOne(filter).exec(),
      Payment.deleteMany(filter).exec(),
      Payment.findOneAndDelete(filter).exec(),
      Payment.bulkWrite([{ updateOne: { filter, update: { $set: { amount: 1 } } } }]),
      (async () => {
        created.amount = 999;
        await created.save();
      })(),
      created.deleteOne(),
    ];
    for (const attempt of attempts) await expect(attempt).rejects.toThrow(/immutable/);
    expect(await Payment.collection.findOne(filter)).toMatchObject({ amount: 100, state: "applied" });
  });

  it("validates the stored entry: a refund needs a reason, amounts are positive whole numbers", async () => {
    const base = { appointmentId: missingId(), paidAt: new Date(), method: "cash" as const, recordedBy: missingId() };
    await expect(Payment.create({ ...base, kind: "refund", amount: 5 })).rejects.toThrow(/reason/);
    await expect(Payment.create({ ...base, kind: "payment", amount: 0 })).rejects.toThrow();
    await expect(Payment.create({ ...base, kind: "payment", amount: 1.5 })).rejects.toThrow();
    await expect(Payment.create({ ...base, kind: "payment", amount: 5 })).resolves.toBeDefined();
  });
});

describe("registration", () => {
  it("registers Payment, keeps autoIndex and creates the appointmentId index on a never-seeded database", async () => {
    expect(getRegisteredModels().map((model) => model.modelName)).toContain("Payment");
    expect(Payment.schema.options.autoIndex).not.toBe(false);

    await bootstrapDb();
    const indexes = await Payment.collection.indexes();
    expect(indexes.map((index) => index.name)).toContain("appointmentId_idx");
    expect(indexes.find((index) => index.name === "appointmentId_idx")?.key).toEqual({ appointmentId: 1 });
  });

  it("does not touch the pet or owner collections (sanity: payments only change the appointment)", async () => {
    const id = await seedReady(1000);
    const before = { pets: await Pet.countDocuments(), owners: await Owner.countDocuments() };
    await pay(w.adminCookie, id, { amount: 100, method: "cash" });
    expect({ pets: await Pet.countDocuments(), owners: await Owner.countDocuments() }).toEqual(before);
    expect(await Appointment.countDocuments()).toBe(1);
  });
});
