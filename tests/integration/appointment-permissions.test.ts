import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as appointmentsRoute from "@/app/api/appointments/route";
import * as appointmentRoute from "@/app/api/appointments/[id]/route";
import * as transitionsRoute from "@/app/api/appointments/[id]/transitions/route";
import { bootstrapDb } from "@/server/db/models";
import { STATUS, STATUSES, type AppointmentStatus } from "@/shared/appointment-status";
import { closeTestDb, connectTestDb, resetDb } from "../helpers/db";
import { invoke, type InvokeResult } from "../helpers/invoke";
import { createAppointmentWorld, seedAppointment, type AppointmentWorld } from "../helpers/appointment-world";

beforeAll(async () => {
  await connectTestDb();
  await bootstrapDb();
});

beforeEach(async () => {
  await resetDb();
  w = await createAppointmentWorld();
});

afterAll(async () => {
  await closeTestDb();
});

let w: AppointmentWorld;

const read = (cookie: string | undefined, id: string) =>
  invoke(appointmentRoute.GET, { path: `/api/appointments/${id}`, cookie, params: { id } });
const list = (cookie: string | undefined) => invoke(appointmentsRoute.GET, { path: "/api/appointments?pageSize=100", cookie });
const transition = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(transitionsRoute.POST, { method: "POST", path: `/api/appointments/${id}/transitions`, cookie, body, params: { id } });
const patch = (cookie: string | undefined, id: string, body: unknown) =>
  invoke(appointmentRoute.PATCH, { method: "PATCH", path: `/api/appointments/${id}`, cookie, body, params: { id } });

interface Entry {
  to: string;
  edgeId: string;
  requiresReason: boolean;
  rollback: boolean;
  blockedReason: string | null;
}
interface Flags {
  canEditLineItems: boolean;
  canEditClinical: boolean;
  canReassignDoctor: boolean;
  canWritePrescription: boolean;
  canUploadAttachment: boolean;
  canRecordPayment: boolean;
  canRecordRefund: boolean;
}
interface StaffBody {
  status: string;
  allowedTransitions: Entry[];
  permissions: Flags;
}

const body = (res: InvokeResult) => res.json as StaffBody;
const edgeIds = (res: InvokeResult) =>
  body(res)
    .allowedTransitions.map((entry) => entry.edgeId)
    .sort();
const entryOf = (res: InvokeResult, edgeId: string) => body(res).allowedTransitions.find((entry) => entry.edgeId === edgeId);
const detail = (res: InvokeResult) => (res.json as { detail: string }).detail;

const MESSAGES = {
  doctor: "Assign a doctor before checking the pet in",
  diagnosis: "Enter a diagnosis before signing off the treatment",
  balance: "The balance must be zero: record the outstanding payment first",
  refund: "Refund the recorded payments first",
};

describe("allowedTransitions: acceptance scenarios", () => {
  it("Administrator on Ready with a balance still lists Paid (T4) with a non-null blockedReason", async () => {
    const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 5000, paidAmount: 0 } });
    const res = await read(w.adminCookie, id);
    expect(res.status).toBe(200);
    expect(entryOf(res, "T4")).toEqual({
      to: STATUS.PAID,
      edgeId: "T4",
      requiresReason: false,
      rollback: false,
      blockedReason: MESSAGES.balance,
    });
    expect(entryOf(res, "T4")?.blockedReason).not.toBeNull();
  });

  it("Administrator on Ready with payments lists R3 (needs a reason) blocked with the refund message", async () => {
    const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 5000, paidAmount: 2000 } });
    const res = await read(w.adminCookie, id);
    expect(entryOf(res, "R3")).toEqual({
      to: STATUS.IN_PROGRESS,
      edgeId: "R3",
      requiresReason: true,
      rollback: true,
      blockedReason: MESSAGES.refund,
    });
  });

  it("Administrator on Appointment without a doctor lists T1 blocked with the doctor message", async () => {
    const id = await seedAppointment(w, { status: STATUS.APPOINTMENT, doctor: null });
    const res = await read(w.adminCookie, id);
    expect(entryOf(res, "T1")?.blockedReason).toBe(MESSAGES.doctor);
    expect(entryOf(res, "T8")?.blockedReason).toBeNull();
  });

  it("the assigned Veterinarian on InProgress with an empty diagnosis lists T3 blocked, T6, and no rollback", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    const res = await read(w.vetCookie, id);
    expect(edgeIds(res)).toEqual(["T3", "T6"]);
    expect(entryOf(res, "T3")).toEqual({
      to: STATUS.READY,
      edgeId: "T3",
      requiresReason: false,
      rollback: false,
      blockedReason: MESSAGES.diagnosis,
    });
    expect(body(res).allowedTransitions.some((entry) => entry.rollback)).toBe(false);
  });

  it("T3 is not blocked once the diagnosis is set", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS, extra: { diagnosis: "Otitis externa" } });
    expect(entryOf(await read(w.vetCookie, id), "T3")?.blockedReason).toBeNull();
  });

  it("the Administrator is not bound by the assignment and never lists T3", async () => {
    const expected: Record<AppointmentStatus, string[]> = {
      Appointment: ["T1", "T8"],
      CheckIn: ["R1", "T2", "T9"],
      InProgress: ["R2", "T6"],
      OnHold: ["T7"],
      Ready: ["R3", "T4"],
      Paid: ["R4", "T5"],
      Closed: [],
      Cancelled: [],
    };
    for (const status of STATUSES) {
      const id = await seedAppointment(w, { status, extra: { diagnosis: "x" } });
      const res = await read(w.adminCookie, id);
      expect(edgeIds(res), `Administrator in ${status}`).toEqual(expected[status]);
      expect(edgeIds(res)).not.toContain("T3");
    }
    // Any doctor, or none: an Administrator takes T2, T6, T7 regardless of the assignment.
    const other = await seedAppointment(w, { status: STATUS.ON_HOLD, doctor: w.otherVet });
    expect(edgeIds(await read(w.adminCookie, other))).toEqual(["T7"]);
  });

  it("the assigned Veterinarian lists T2, T3 / T6, T7 from the matching statuses only; an unassigned one cannot fetch (404)", async () => {
    const expected: Partial<Record<AppointmentStatus, string[]>> = {
      CheckIn: ["T2"],
      InProgress: ["T3", "T6"],
      OnHold: ["T7"],
    };
    for (const status of STATUSES) {
      const id = await seedAppointment(w, { status });
      expect(edgeIds(await read(w.vetCookie, id)), `assigned Veterinarian in ${status}`).toEqual(expected[status] ?? []);
      const hidden = await read(w.otherVetCookie, id);
      expect(hidden.status, `unassigned Veterinarian in ${status}`).toBe(404);
      expect(hidden.json).not.toHaveProperty("allowedTransitions");
    }
  });

  it("terminal statuses list nothing and every flag is false", async () => {
    for (const status of [STATUS.CLOSED, STATUS.CANCELLED]) {
      const id = await seedAppointment(w, { status, extra: { total: 100, paidAmount: status === STATUS.CLOSED ? 100 : 0, diagnosis: "x" } });
      for (const cookie of [w.adminCookie, w.vetCookie]) {
        const res = await read(cookie, id);
        expect(body(res).allowedTransitions).toEqual([]);
        expect(Object.values(body(res).permissions).every((flag) => flag === false), `${status} flags`).toBe(true);
      }
    }
  });

  it("entries have exactly {to, edgeId, requiresReason, rollback, blockedReason} and expose no guard name or code", async () => {
    const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 5000, paidAmount: 2000 } });
    const res = await read(w.adminCookie, id);
    for (const entry of body(res).allowedTransitions) {
      expect(Object.keys(entry).sort()).toEqual(["blockedReason", "edgeId", "requiresReason", "rollback", "to"]);
    }
    expect(JSON.stringify(body(res).allowedTransitions)).not.toMatch(
      /noMoneyHeld|balanceIsZero|doctorIsSet|diagnosisNotEmpty|GUARD_FAILED|NO_EDGE|FORBIDDEN|REASON_REQUIRED/,
    );
  });
});

describe("blockedReason equals the 409 text that clicking the action would produce", () => {
  const cases: { name: string; status: AppointmentStatus; extra?: Record<string, unknown>; doctor?: null; edge: string; to: AppointmentStatus; by: "admin" | "vet"; reason?: string }[] = [
    { name: "T1 without a doctor", status: STATUS.APPOINTMENT, doctor: null, edge: "T1", to: STATUS.CHECK_IN, by: "admin" },
    { name: "T3 without a diagnosis", status: STATUS.IN_PROGRESS, edge: "T3", to: STATUS.READY, by: "vet" },
    { name: "T4 with a balance", status: STATUS.READY, extra: { total: 5000, paidAmount: 1000 }, edge: "T4", to: STATUS.PAID, by: "admin" },
    { name: "R3 with money held", status: STATUS.READY, extra: { total: 5000, paidAmount: 1000 }, edge: "R3", to: STATUS.IN_PROGRESS, by: "admin", reason: "Correct the diagnosis" },
    { name: "T9 with money held", status: STATUS.CHECK_IN, extra: { total: 100, paidAmount: 100 }, edge: "T9", to: STATUS.CANCELLED, by: "admin", reason: "Left" },
    { name: "T8 with money held", status: STATUS.APPOINTMENT, extra: { total: 100, paidAmount: 100 }, edge: "T8", to: STATUS.CANCELLED, by: "admin", reason: "Cancelled" },
  ];

  it.each(cases)("$name", async (item) => {
    const id = await seedAppointment(w, { status: item.status, doctor: item.doctor, extra: item.extra });
    const cookie = item.by === "admin" ? w.adminCookie : w.vetCookie;
    const blocked = entryOf(await read(cookie, id), item.edge)?.blockedReason;
    expect(blocked).toEqual(expect.any(String));

    const res = await transition(cookie, id, { to: item.to, ...(item.reason ? { reason: item.reason } : {}) });
    expect(res.status).toBe(409);
    expect(detail(res)).toBe(blocked);
  });

  it("an offered action that is not blocked really succeeds", async () => {
    const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 5000, paidAmount: 5000 } });
    expect(entryOf(await read(w.adminCookie, id), "T4")?.blockedReason).toBeNull();
    expect((await transition(w.adminCookie, id, { to: STATUS.PAID })).status).toBe(200);
  });
});

describe("the transition response and the list carry the same facts", () => {
  it("POST /transitions returns the new allowedTransitions and permissions, equal to a fresh GET", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const res = await transition(w.vetCookie, id, { to: STATUS.IN_PROGRESS });
    expect(res.status).toBe(200);
    expect(edgeIds(res)).toEqual(["T3", "T6"]);
    expect(body(res).permissions.canEditClinical).toBe(true);

    const fresh = await read(w.vetCookie, id);
    expect(body(res).allowedTransitions).toEqual(body(fresh).allowedTransitions);
    expect(body(res).permissions).toEqual(body(fresh).permissions);
  });

  it("an Administrator's transition response is that Administrator's view", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    const res = await transition(w.adminCookie, id, { to: STATUS.ON_HOLD });
    expect(edgeIds(res)).toEqual(["T7"]);
    expect(body(res).permissions.canEditClinical).toBe(false);
  });

  it("the PATCH response carries them too", async () => {
    const id = await seedAppointment(w, { status: STATUS.CHECK_IN });
    const res = await patch(w.vetCookie, id, { diagnosis: "Otitis" });
    expect(res.status).toBe(200);
    expect(edgeIds(res)).toEqual(["T2"]);
    expect(body(res).permissions.canEditClinical).toBe(true);
  });

  it("list rows carry both keys for staff, in the caller's role", async () => {
    await seedAppointment(w, { status: STATUS.CHECK_IN });
    await seedAppointment(w, { status: STATUS.READY, extra: { total: 100, paidAmount: 0 } });
    const rows = (await list(w.adminCookie)).json as { items: StaffBody[] };
    expect(rows.items).toHaveLength(2);
    for (const row of rows.items) {
      expect(row).toHaveProperty("allowedTransitions");
      expect(row).toHaveProperty("permissions");
    }
    const vetRows = (await list(w.vetCookie)).json as { items: StaffBody[] };
    expect(vetRows.items.find((row) => row.status === STATUS.CHECK_IN)?.allowedTransitions.map((entry) => entry.edgeId)).toEqual(["T2"]);
  });
});

describe("permissions: flags per role and status", () => {
  const CLINICAL_WINDOW: AppointmentStatus[] = [STATUS.CHECK_IN, STATUS.IN_PROGRESS, STATUS.ON_HOLD];
  const LINE_ITEMS: AppointmentStatus[] = [STATUS.APPOINTMENT, STATUS.CHECK_IN, STATUS.IN_PROGRESS, STATUS.ON_HOLD];

  it("matrix: every flag for the Administrator and the assigned Veterinarian in all eight statuses", async () => {
    for (const status of STATUSES) {
      const id = await seedAppointment(w, { status, extra: { diagnosis: "x", total: 0, paidAmount: 0 } });
      const admin = body(await read(w.adminCookie, id)).permissions;
      const vet = body(await read(w.vetCookie, id)).permissions;
      const terminal = status === STATUS.CLOSED || status === STATUS.CANCELLED;

      expect(admin, `Administrator in ${status}`).toEqual({
        canEditLineItems: LINE_ITEMS.includes(status),
        canEditClinical: false,
        canReassignDoctor: LINE_ITEMS.includes(status),
        canWritePrescription: false,
        canUploadAttachment: !terminal,
        canRecordPayment: false, // zero total: nothing is due
        canRecordRefund: false,
      });
      expect(vet, `Veterinarian in ${status}`).toEqual({
        canEditLineItems: LINE_ITEMS.includes(status),
        canEditClinical: CLINICAL_WINDOW.includes(status),
        canReassignDoctor: false,
        canWritePrescription: CLINICAL_WINDOW.includes(status),
        canUploadAttachment: !terminal,
        canRecordPayment: false,
        canRecordRefund: false,
      });
    }
  });

  it("canEditClinical / canWritePrescription: true only for the Veterinarian in CheckIn, InProgress, OnHold, never for the Administrator", async () => {
    for (const status of STATUSES) {
      const id = await seedAppointment(w, { status });
      const vet = body(await read(w.vetCookie, id)).permissions;
      const admin = body(await read(w.adminCookie, id)).permissions;
      expect(vet.canEditClinical, `vet ${status}`).toBe(CLINICAL_WINDOW.includes(status));
      expect(vet.canWritePrescription, `vet ${status}`).toBe(CLINICAL_WINDOW.includes(status));
      expect(admin.canEditClinical, `admin ${status}`).toBe(false);
      expect(admin.canWritePrescription, `admin ${status}`).toBe(false);
    }
  });

  it("canEditClinical agrees with what PATCH answers (200 inside the window, 409 outside)", async () => {
    for (const status of [STATUS.CHECK_IN, STATUS.READY]) {
      const id = await seedAppointment(w, { status, extra: { diagnosis: "x" } });
      const flag = body(await read(w.vetCookie, id)).permissions.canEditClinical;
      const res = await patch(w.vetCookie, id, { anamnesis: "Since Monday" });
      expect(res.status, status).toBe(flag ? 200 : 409);
    }
  });

  it("canEditLineItems is false as soon as money is held, in any status", async () => {
    const id = await seedAppointment(w, { status: STATUS.IN_PROGRESS, extra: { total: 100, paidAmount: 40 } });
    expect(body(await read(w.adminCookie, id)).permissions.canEditLineItems).toBe(false);
    expect(body(await read(w.vetCookie, id)).permissions.canEditLineItems).toBe(false);
    const clean = await seedAppointment(w, { status: STATUS.IN_PROGRESS });
    expect(body(await read(w.adminCookie, clean)).permissions.canEditLineItems).toBe(true);
  });

  it("payment and refund flags: Administrator only, Ready only, balance > 0 / paidAmount > 0", async () => {
    const cases: { status: AppointmentStatus; total: number; paid: number; pay: boolean; refund: boolean }[] = [
      { status: STATUS.READY, total: 5000, paid: 0, pay: true, refund: false },
      { status: STATUS.READY, total: 5000, paid: 2000, pay: true, refund: true },
      { status: STATUS.READY, total: 5000, paid: 5000, pay: false, refund: true },
      { status: STATUS.READY, total: 0, paid: 0, pay: false, refund: false },
      { status: STATUS.PAID, total: 5000, paid: 5000, pay: false, refund: false },
      { status: STATUS.CHECK_IN, total: 5000, paid: 0, pay: false, refund: false },
    ];
    for (const item of cases) {
      const id = await seedAppointment(w, { status: item.status, extra: { total: item.total, paidAmount: item.paid } });
      const admin = body(await read(w.adminCookie, id)).permissions;
      expect(admin, JSON.stringify(item)).toMatchObject({ canRecordPayment: item.pay, canRecordRefund: item.refund });
      const vet = body(await read(w.vetCookie, id)).permissions;
      expect(vet).toMatchObject({ canRecordPayment: false, canRecordRefund: false });
    }
  });

  it("canReassignDoctor agrees with PATCH doctorId (Administrator): allowed statuses 200, others 409", async () => {
    for (const status of [STATUS.APPOINTMENT, STATUS.READY]) {
      const id = await seedAppointment(w, { status, extra: { diagnosis: "x" } });
      const flag = body(await read(w.adminCookie, id)).permissions.canReassignDoctor;
      const res = await patch(w.adminCookie, id, { doctorId: w.otherVet.employeeId });
      expect(res.status, status).toBe(flag ? 200 : 409);
    }
  });
});

describe("Pet Owner", () => {
  it("sees neither key on the view nor in the list; the key set is the Increment 12 allow-list", async () => {
    const id = await seedAppointment(w, { status: STATUS.READY, extra: { total: 5000, paidAmount: 1000 } });
    const res = await read(w.ownerCookie, id);
    expect(res.status).toBe(200);
    // No complaint or diagnosis was seeded, so those optional keys are absent; nothing else is added.
    expect(Object.keys(res.json as object).sort()).toEqual(["balanceDue", "doctorName", "id", "paidAmount", "petName", "scheduledAt", "status", "total"]);
    expect(res.text).not.toContain("allowedTransitions");
    expect(res.text).not.toContain("permissions");

    const rows = ((await list(w.ownerCookie)).json as { items: object[] }).items;
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty("allowedTransitions");
    expect(rows[0]).not.toHaveProperty("permissions");
  });

  it("an appointment of another owner is a 404 without any flags", async () => {
    const id = String(new mongoose.Types.ObjectId());
    const res = await read(w.ownerCookie, id);
    expect(res.status).toBe(404);
    expect(res.text).not.toContain("permissions");
  });
});
