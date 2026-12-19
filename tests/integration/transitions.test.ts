import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as appointmentRoute from "@/app/api/appointments/[id]/route";
import * as transitionsRoute from "@/app/api/appointments/[id]/transitions/route";
import { setAuditFault } from "@/server/audit/fault";
import { bootstrapDb } from "@/server/db/models";
import { PROBLEM_CONTENT_TYPE } from "@/server/http/problem";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { STATUS, STATUSES, type AppointmentStatus } from "@/shared/appointment-status";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { assertAuditConsistent } from "../helpers/audit-consistency";
import {
  createAppointmentWorld,
  rawAppointment,
  seedAppointment,
  type AppointmentWorld,
} from "../helpers/appointment-world";

const { POST } = transitionsRoute;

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

const transition = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(POST, { method: "POST", path: `/api/appointments/${id}/transitions`, cookie, body, params: { id } });
const patch = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(appointmentRoute.PATCH, { method: "PATCH", path: `/api/appointments/${id}`, cookie, body, params: { id } });

const missingId = () => String(new mongoose.Types.ObjectId());
const detail = (res: InvokeResult) => (res.json as { detail: string }).detail;
const fieldErrors = (res: InvokeResult) => (res.json as { errors: Record<string, string[]> }).errors;
const auditRows = (id: string) => AuditLog.find({ entityType: "Appointment", entityId: id }).sort({ at: 1 }).lean();

function expectProblem(res: InvokeResult, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("content-type")).toContain(PROBLEM_CONTENT_TYPE);
}

interface EdgeCase {
  id: string;
  from: AppointmentStatus;
  to: AppointmentStatus;
  by: "admin" | "vet";
  reason?: string;
  extra?: Record<string, unknown>;
}

// Written out independently of `EDGES`: TASK § 4.3, one row per edge and per role that may take it.
const MONEY_PAID = { total: 3000, paidAmount: 3000 };
const EDGE_CASES: EdgeCase[] = [
  { id: "T1", from: STATUS.APPOINTMENT, to: STATUS.CHECK_IN, by: "admin" },
  { id: "T2", from: STATUS.CHECK_IN, to: STATUS.IN_PROGRESS, by: "admin" },
  { id: "T2", from: STATUS.CHECK_IN, to: STATUS.IN_PROGRESS, by: "vet" },
  { id: "T3", from: STATUS.IN_PROGRESS, to: STATUS.READY, by: "vet", extra: { diagnosis: "Otitis externa" } },
  { id: "T4", from: STATUS.READY, to: STATUS.PAID, by: "admin", extra: MONEY_PAID },
  { id: "T5", from: STATUS.PAID, to: STATUS.CLOSED, by: "admin", extra: MONEY_PAID },
  { id: "T6", from: STATUS.IN_PROGRESS, to: STATUS.ON_HOLD, by: "admin" },
  { id: "T6", from: STATUS.IN_PROGRESS, to: STATUS.ON_HOLD, by: "vet" },
  { id: "T7", from: STATUS.ON_HOLD, to: STATUS.IN_PROGRESS, by: "admin" },
  { id: "T7", from: STATUS.ON_HOLD, to: STATUS.IN_PROGRESS, by: "vet" },
  { id: "T8", from: STATUS.APPOINTMENT, to: STATUS.CANCELLED, by: "admin", reason: "Owner called to cancel" },
  { id: "T9", from: STATUS.CHECK_IN, to: STATUS.CANCELLED, by: "admin", reason: "Pet left before the visit" },
  { id: "R1", from: STATUS.CHECK_IN, to: STATUS.APPOINTMENT, by: "admin", reason: "Checked in by mistake" },
  { id: "R2", from: STATUS.IN_PROGRESS, to: STATUS.CHECK_IN, by: "admin", reason: "Started too early" },
  { id: "R3", from: STATUS.READY, to: STATUS.IN_PROGRESS, by: "admin", reason: "Diagnosis needs a correction" },
  { id: "R4", from: STATUS.PAID, to: STATUS.READY, by: "admin", reason: "Payment was recorded wrongly", extra: MONEY_PAID },
];

let w: AppointmentWorld;
beforeEach(async () => {
  w = await createAppointmentWorld();
});
const cookieOf = (by: "admin" | "vet") => (by === "admin" ? w.adminCookie : w.vetCookie);

describe("every edge, end to end on real documents (TASK 4.3)", () => {
  it("covers all 13 edges T1-T9 and R1-R4", () => {
    expect(new Set(EDGE_CASES.map((edge) => edge.id)).size).toBe(13);
  });

  it.each(EDGE_CASES)("$id by $by: $from -> $to answers 200, writes one audit entry and bumps version", async (edge) => {
    const id = await seedAppointment(w, { status: edge.from, extra: edge.extra });
    const res = await transition(cookieOf(edge.by), id, { to: edge.to, ...(edge.reason ? { reason: edge.reason } : {}) });

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id, status: edge.to, version: 1 });

    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(edge.to);
    expect(stored?.version).toBe(1);
    expect(stored?.auditOutbox).toHaveLength(0); // flushed after the write

    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "status.changed",
      field: "status",
      from: edge.from,
      to: edge.to,
      actorRole: edge.by === "admin" ? "Administrator" : "Veterinarian",
    });
    expect(String(rows[0].actorId)).toBe(edge.by === "admin" ? w.admin.id : w.vet.id);
    expect(rows[0].reason).toBe(edge.reason);

    if (edge.to === STATUS.CANCELLED) expect(stored?.cancellationReason).toBe(edge.reason);
    else expect(stored).not.toHaveProperty("cancellationReason");
    await assertAuditConsistent(id, { initialStatus: edge.from, expectedEntries: 1 });
  });

  it("stores the trimmed reason in the audit entry and as cancellationReason", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const res = await transition(w.adminCookie, id, { to: STATUS.CANCELLED, reason: "   Owner moved away  " });
    expect(res.status).toBe(200);
    expect((res.json as { cancellationReason: string }).cancellationReason).toBe("Owner moved away");
    expect((await auditRows(id))[0].reason).toBe("Owner moved away");
  });

  it("ignores a reason on an edge that does not need one", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    expect((await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS, reason: "go" })).status).toBe(200);
    expect((await auditRows(id))[0].reason).toBeUndefined();
  });

  it("returns the view of the caller's role (a Veterinarian sees the staff view)", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const res = await transition(w.vetCookie, id, { to: STATUS.IN_PROGRESS });
    expect(res.json).toMatchObject({ petName: "Rex", ownerName: "Ann Owner", doctorName: "Dr. Assigned", version: 1 });
    expect(res.text).not.toContain("auditOutbox");
  });

  it("walks the whole main chain Appointment -> Closed with one entry per step", async () => {
    const id = await seedAppointment(w, { status: STATUS.APPOINTMENT, extra: { diagnosis: "Healthy" } });
    const steps: [string, AppointmentStatus][] = [
      [w.adminCookie, STATUS.CHECK_IN],
      [w.vetCookie, STATUS.IN_PROGRESS],
      [w.vetCookie, STATUS.READY],
      [w.adminCookie, STATUS.PAID],
      [w.adminCookie, STATUS.CLOSED],
    ];
    for (const [cookie, to] of steps) expect((await transition(cookie, id, { to })).status).toBe(200);

    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(STATUS.CLOSED);
    expect(stored?.version).toBe(5);
    expect((await auditRows(id)).map((row) => [row.from, row.to])).toEqual([
      [STATUS.APPOINTMENT, STATUS.CHECK_IN],
      [STATUS.CHECK_IN, STATUS.IN_PROGRESS],
      [STATUS.IN_PROGRESS, STATUS.READY],
      [STATUS.READY, STATUS.PAID],
      [STATUS.PAID, STATUS.CLOSED],
    ]);
    await assertAuditConsistent(id, { initialStatus: STATUS.APPOINTMENT, expectedEntries: 5 });
  });
});

describe("no edge, terminal statuses (409, rule 4)", () => {
  it("rejects every transition out of Closed and Cancelled with 409 and writes nothing", async () => {
    for (const from of [STATUS.CLOSED, STATUS.CANCELLED]) {
      const id = await seedAppointment(w, { status: from, extra: { diagnosis: "x" } });
      for (const to of STATUSES) {
        const res = await transition(w.adminCookie, id, { to, reason: "because" });
        expectProblem(res, 409);
        expect(detail(res)).toContain(from);
      }
      const stored = await rawAppointment(id);
      expect(stored?.status).toBe(from);
      expect(stored?.version).toBe(0);
      expect(await auditRows(id)).toHaveLength(0);
      expect(stored?.auditOutbox).toHaveLength(0);
    }
  });

  it("answers 409 for Appointment -> Paid, a repeated status and other pairs outside the table", async () => {
    const id = await seedAppointment(w, { status: STATUS.APPOINTMENT });
    for (const to of [STATUS.PAID, STATUS.CLOSED, STATUS.READY, STATUS.APPOINTMENT, STATUS.IN_PROGRESS, STATUS.ON_HOLD]) {
      expectProblem(await transition(w.adminCookie, id, { to }), 409);
    }
    const onHold = await seedAppointment(w, { status: STATUS.ON_HOLD });
    expectProblem(await transition(w.adminCookie, onHold, { to: STATUS.READY }), 409);
    const inProgress = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    expectProblem(await transition(w.adminCookie, inProgress, { to: STATUS.CANCELLED, reason: "no" }), 409);
    expect((await rawAppointment(id))?.version).toBe(0);
  });
});

describe("T3: the assigned Veterinarian's sign-off", () => {
  it("is 403 for the Administrator, even with a diagnosis", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS, extra: { diagnosis: "Otitis" } });
    const res = await transition(w.adminCookie, id, { to: STATUS.READY });
    expectProblem(res, 403);
    expect((await rawAppointment(id))?.status).toBe(STATUS.IN_PROGRESS);
  });

  it("is 409 for the assigned Veterinarian with an empty or whitespace-only diagnosis", async () => {
    const empty = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    const blank = await seedAppointment(w, { status: STATUS.IN_PROGRESS, extra: { diagnosis: "   " } });
    for (const id of [empty, blank]) {
      const res = await transition(w.vetCookie, id, { to: STATUS.READY });
      expectProblem(res, 409);
      expect(detail(res)).toMatch(/diagnosis/i);
      expect((await rawAppointment(id))?.status).toBe(STATUS.IN_PROGRESS);
      expect(await auditRows(id)).toHaveLength(0);
    }
  });

  it("works after the Veterinarian writes the diagnosis through PATCH", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    expectProblem(await transition(w.vetCookie, id, { to: STATUS.READY }), 409);
    expect((await patch(w.vetCookie, id, { diagnosis: "Otitis externa" })).status).toBe(200);
    expect((await transition(w.vetCookie, id, { to: STATUS.READY })).status).toBe(200);
  });

  it("passes to the new Veterinarian after the Administrator reassigns the doctor", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    expect((await patch(w.vetCookie, id, { diagnosis: "Otitis externa" })).status).toBe(200);
    expect((await patch(w.adminCookie, id, { doctorId: w.otherVet.employeeId })).status).toBe(200);

    // The former doctor lost access at once: 404, same body as an unknown id.
    const former = await transition(w.vetCookie, id, { to: STATUS.READY });
    expectProblem(former, 404);
    expect(former.text).toBe((await transition(w.vetCookie, missingId(), { to: STATUS.READY })).text);

    const res = await transition(w.otherVetCookie, id, { to: STATUS.READY });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: STATUS.READY, doctorName: "Dr. Other" });
    await assertAuditConsistent(id, { initialStatus: STATUS.IN_PROGRESS, expectedEntries: 2 }); // reassignment + T3
  });
});

describe("role, reason and guards (TASK 5.4 order a-d)", () => {
  it("assigned Veterinarian: a rollback or cancellation is 403, an edge outside the table is 409", async () => {
    const inProgress = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    expectProblem(await transition(w.vetCookie, inProgress, { to: STATUS.CHECK_IN, reason: "oops" }), 403);
    const appointment = await seedAppointment(w, { status: STATUS.APPOINTMENT });
    expectProblem(await transition(w.vetCookie, appointment, { to: STATUS.CHECK_IN }), 403); // T1 is the Administrator's
    expectProblem(await transition(w.vetCookie, appointment, { to: STATUS.CANCELLED, reason: "no" }), 403);
    expectProblem(await transition(w.vetCookie, appointment, { to: STATUS.PAID }), 409); // no edge before role
    const paid = await seedAppointment(w, { status: STATUS.PAID, extra: MONEY_PAID });
    expectProblem(await transition(w.vetCookie, paid, { to: STATUS.READY, reason: "oops" }), 403);
    expect((await rawAppointment(inProgress))?.status).toBe(STATUS.IN_PROGRESS);
  });

  it("role (403) is evaluated before the reason (400)", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    expectProblem(await transition(w.vetCookie, id, { to: STATUS.CHECK_IN }), 403);
  });

  it("unassigned Veterinarian: every transition, rollbacks included, is 404 with the body of an unknown id", async () => {
    const other = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    const noDoctor = await seedAppointment(w, { status: STATUS.CHECK_IN, doctor: null });
    const unknown = await transition(w.otherVetCookie, missingId(), { to: STATUS.READY });
    expectProblem(unknown, 404);

    for (const [id, body] of [
      [other, { to: STATUS.CHECK_IN, reason: "rollback" }],
      [other, { to: STATUS.ON_HOLD }],
      [other, { to: STATUS.READY }],
      [noDoctor, { to: STATUS.IN_PROGRESS }],
    ] as const) {
      const res = await transition(w.otherVetCookie, id, body);
      expectProblem(res, 404);
      expect(res.text).toBe(unknown.text);
    }
    expect((await rawAppointment(other))?.version).toBe(0);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["whitespace-only", "   \n\t"],
  ])("a rollback or cancellation with a %s reason is 400 with a field error", async (_label, reason) => {
    const cases: [AppointmentStatus, AppointmentStatus, Record<string, unknown>?][] = [
      [STATUS.CHECK_IN, STATUS.APPOINTMENT],
      [STATUS.IN_PROGRESS, STATUS.CHECK_IN],
      [STATUS.READY, STATUS.IN_PROGRESS],
      [STATUS.PAID, STATUS.READY, MONEY_PAID],
      [STATUS.APPOINTMENT, STATUS.CANCELLED],
      [STATUS.CHECK_IN, STATUS.CANCELLED],
    ];
    for (const [from, to, extra] of cases) {
      const id = await seedAppointment(w, { status: from, extra });
      const res = await transition(w.adminCookie, id, { to, ...(reason !== undefined ? { reason } : {}) });
      expectProblem(res, 400);
      expect(fieldErrors(res).reason).toBeDefined();
      expect((await rawAppointment(id))?.status).toBe(from);
      expect(await auditRows(id)).toHaveLength(0);
    }
  });

  it("T1 needs a doctor: 409 naming the doctor", async () => {
    const id = await seedAppointment(w, { status: STATUS.APPOINTMENT, doctor: null });
    const res = await transition(w.adminCookie, id, { to: STATUS.CHECK_IN });
    expectProblem(res, 409);
    expect(detail(res)).toMatch(/doctor/i);
  });

  it("T4 is 409 while total != paidAmount and 200 when they are equal, including a zero total (rule 3)", async () => {
    const owing = await seedAppointment(w, { status: STATUS.READY, extra: { total: 3000, paidAmount: 1000 } });
    const unpaid = await seedAppointment(w, { status: STATUS.READY, extra: { total: 3000, paidAmount: 0 } });
    for (const id of [owing, unpaid]) {
      const res = await transition(w.adminCookie, id, { to: STATUS.PAID });
      expectProblem(res, 409);
      expect(detail(res)).toMatch(/balance/i);
    }
    const free = await seedAppointment(w, { status: STATUS.READY, extra: { total: 0, paidAmount: 0 } });
    expect((await transition(w.adminCookie, free, { to: STATUS.PAID })).status).toBe(200);
  });

  it.each([
    ["T8", STATUS.APPOINTMENT],
    ["T9", STATUS.CHECK_IN],
  ] as const)("%s with money held (paidAmount > 0) is 409 and nothing changes", async (_edge, from) => {
    const id = await seedAppointment(w, { status: from, extra: { paidAmount: 500, total: 500 } });
    const res = await transition(w.adminCookie, id, { to: STATUS.CANCELLED, reason: "Owner changed their mind" });
    expectProblem(res, 409);
    expect(detail(res)).toMatch(/refund/i);

    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(from);
    expect(stored?.version).toBe(0);
    expect(stored).not.toHaveProperty("cancellationReason");
    expect(await auditRows(id)).toHaveLength(0);
  });

  it("R3 is 409 with a message naming the refund while paidAmount > 0, 200 at zero", async () => {
    const held = await seedAppointment(w, { status: STATUS.READY, extra: { total: 3000, paidAmount: 1000 } });
    const res = await transition(w.adminCookie, held, { to: STATUS.IN_PROGRESS, reason: "Correct the diagnosis" });
    expectProblem(res, 409);
    expect(detail(res)).toMatch(/refund/i);
    expect((await rawAppointment(held))?.status).toBe(STATUS.READY);

    const clear = await seedAppointment(w, { status: STATUS.READY, extra: { total: 3000, paidAmount: 0 } });
    expect((await transition(w.adminCookie, clear, { to: STATUS.IN_PROGRESS, reason: "Correct the diagnosis" })).status).toBe(200);
  });

  it("R3: the reason (400) is checked before the money guard (409)", async () => {
    const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 3000, paidAmount: 1000 } });
    expectProblem(await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS }), 400);
  });

  it("R4 is allowed while payments exist (the money stays, the status goes back to Ready)", async () => {
    const id = await seedAppointment(w, { status: STATUS.PAID, extra: MONEY_PAID });
    const res = await transition(w.adminCookie, id, { to: STATUS.READY, reason: "Wrong payment method" });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: STATUS.READY, paidAmount: 3000 });
  });

  it("Appointment -> Paid is 409 even with matching amounts", async () => {
    const id = await seedAppointment(w, { status: STATUS.APPOINTMENT, extra: MONEY_PAID });
    expectProblem(await transition(w.adminCookie, id, { to: STATUS.PAID }), 409);
  });
});

describe("order of checks before the edge rules (TASK 5.4 steps 1-4)", () => {
  it("answers 401 without a session or with a bad one", async () => {
    const id = await seedAppointment(w);
    expectProblem(await transition(undefined, id, { to: STATUS.IN_PROGRESS }), 401);
    expectProblem(await transition("vc_session=garbage", id, { to: STATUS.IN_PROGRESS }), 401);
    expect((await rawAppointment(id))?.status).toBe(STATUS.CHECK_IN);
  });

  it("answers 403 to a Pet Owner for any id, before validation, without touching the appointment", async () => {
    const id = await seedAppointment(w);
    const find = vi.spyOn(Appointment, "findOne");

    expectProblem(await transition(w.ownerCookie, id, { to: STATUS.IN_PROGRESS }), 403);
    expectProblem(await transition(w.ownerCookie, missingId(), { to: STATUS.IN_PROGRESS }), 403);
    expectProblem(await transition(w.ownerCookie, "not-an-id", { to: STATUS.IN_PROGRESS }), 403);
    expectProblem(await transition(w.ownerCookie, id, { to: "Nonsense", status: "Paid" }), 403);
    expectProblem(
      await invoke(POST, { method: "POST", path: "/x", cookie: w.ownerCookie, rawBody: "{", params: { id } }),
      403,
    );
    expect(find).not.toHaveBeenCalled();
    expect((await rawAppointment(id))?.status).toBe(STATUS.CHECK_IN);
  });

  it("answers 400 for a malformed id or body, with per-field errors", async () => {
    const id = await seedAppointment(w);
    expectProblem(await transition(w.adminCookie, "not-an-id", { to: STATUS.IN_PROGRESS }), 400);
    expect(fieldErrors(await transition(w.adminCookie, id, {})).to).toBeDefined();
    expect(fieldErrors(await transition(w.adminCookie, id, { to: "Nonsense" })).to).toBeDefined();
    expect(fieldErrors(await transition(w.adminCookie, id, { to: 3 })).to).toBeDefined();
    expect(fieldErrors(await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS, reason: 12 })).reason).toBeDefined();
    expect(fieldErrors(await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS, reason: "x".repeat(2001) })).reason).toBeDefined();
    // Server-owned fields are rejected, not ignored.
    for (const extra of [{ status: STATUS.PAID }, { version: 1 }, { total: 0 }, { paidAmount: 0 }]) {
      expectProblem(await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS, ...extra }), 400);
    }
    expectProblem(await invoke(POST, { method: "POST", path: "/x", cookie: w.adminCookie, rawBody: "{", params: { id } }), 400);
    expect((await rawAppointment(id))?.version).toBe(0);
  });

  it("answers 400 before 404: a malformed body for an unknown id is a 400", async () => {
    expectProblem(await transition(w.adminCookie, missingId(), { to: "Nonsense" }), 400);
  });

  it("answers 404 for an unknown id, with the same body for every role", async () => {
    const body = { to: STATUS.IN_PROGRESS };
    const admin = await transition(w.adminCookie, missingId(), body);
    const vet = await transition(w.vetCookie, missingId(), body);
    expectProblem(admin, 404);
    expect(vet.text).toBe(admin.text);
  });

  it("answers 404 (not 409) before evaluating the edge when the appointment is out of scope", async () => {
    const other = await seedAppointment(w, { status: STATUS.CLOSED });
    expectProblem(await transition(w.otherVetCookie, other, { to: STATUS.PAID }), 404);
  });
});

describe("compare-and-set and concurrency (rule 10)", () => {
  it("two parallel CheckIn -> InProgress requests: exactly one 200 and one 409", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const results = await Promise.all([
      transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS }),
      transition(w.vetCookie, id, { to: STATUS.IN_PROGRESS }),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);

    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(STATUS.IN_PROGRESS);
    expect(stored?.version).toBe(1);
    expect(await auditRows(id)).toHaveLength(1);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 1 });
  });

  it("five parallel identical requests: one 200, four 409, one entry", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) => transition(index % 2 ? w.vetCookie : w.adminCookie, id, { to: STATUS.IN_PROGRESS })),
    );
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect(results.filter((res) => res.status === 409)).toHaveLength(4);
    expect((await rawAppointment(id))?.version).toBe(1);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 1 });
  });

  it("two parallel different transitions (start and roll back out of CheckIn): one wins, the loser finds no edge", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const results = await Promise.all([
      transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS }),
      transition(w.adminCookie, id, { to: STATUS.APPOINTMENT, reason: "Checked in by mistake" }),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    const stored = await rawAppointment(id);
    expect([STATUS.IN_PROGRESS, STATUS.APPOINTMENT]).toContain(stored?.status);
    expect(stored?.version).toBe(1);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 1 });
  });

  it("a transition that lost its compare-and-set to an unrelated edit re-reads and succeeds (fact: version counts every write)", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const original = Appointment.findOneAndUpdate.bind(Appointment) as (...args: unknown[]) => unknown;
    let edits = 0;
    vi.spyOn(Appointment, "findOneAndUpdate").mockImplementation(((...args: unknown[]) => {
      if (edits === 0) {
        edits += 1;
        // A booking edit (complaint) lands after the service read the document: version moves on, status does not.
        return Appointment.collection
          .updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { complaint: "edited" }, $inc: { version: 1 } })
          .then(() => original(...args));
      }
      return original(...args);
    }) as never);

    const res = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS });
    expect(res.status).toBe(200);
    const stored = await rawAppointment(id);
    expect(stored?.version).toBe(2);
    expect(stored?.status).toBe(STATUS.IN_PROGRESS);
    await assertAuditConsistent(id, { initialStatus: STATUS.CHECK_IN, expectedEntries: 1 });
  });

  it("a persistent compare-and-set miss is 409 'changed by someone else' and writes neither status nor entry", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const original = Appointment.findOneAndUpdate.bind(Appointment) as (...args: unknown[]) => unknown;
    vi.spyOn(Appointment, "findOneAndUpdate").mockImplementation(((...args: unknown[]) =>
      Appointment.collection
        .updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $inc: { version: 1 } })
        .then(() => original(...args))) as never);

    const res = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS });
    expectProblem(res, 409);
    expect(detail(res)).toMatch(/someone else/i);

    vi.restoreAllMocks();
    const stored = await rawAppointment(id);
    expect(stored?.status).toBe(STATUS.CHECK_IN);
    expect(stored?.auditOutbox).toHaveLength(0);
    expect(await auditRows(id)).toHaveLength(0);
  });

  it("the retry re-evaluates: a status change by someone else turns the loser into a 409 'no edge'", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const original = Appointment.findOneAndUpdate.bind(Appointment) as (...args: unknown[]) => unknown;
    let moved = false;
    vi.spyOn(Appointment, "findOneAndUpdate").mockImplementation(((...args: unknown[]) => {
      if (!moved) {
        moved = true;
        return Appointment.collection
          .updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { status: STATUS.APPOINTMENT }, $inc: { version: 1 } })
          .then(() => original(...args));
      }
      return original(...args);
    }) as never);

    const res = await transition(w.adminCookie, id, { to: STATUS.IN_PROGRESS });
    expectProblem(res, 409);
    expect(detail(res)).toContain(STATUS.APPOINTMENT);
    vi.restoreAllMocks();
    expect((await rawAppointment(id))?.status).toBe(STATUS.APPOINTMENT);
    expect(await auditRows(id)).toHaveLength(0);
  });
});
