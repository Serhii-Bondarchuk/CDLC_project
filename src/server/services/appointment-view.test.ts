import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STATUS, STATUSES, type AppointmentStatus } from "@/shared/appointment-status";
import { ROLES, type Role } from "@/shared/roles";
import { toAppointmentView, type AppointmentNames, type AppointmentRecord, type StaffAppointmentView } from "./appointment-view";

const actorOf = (role: Role) => ({ role });

const RECORD: AppointmentRecord = {
  _id: "64b7f0c2a1b2c3d4e5f60001",
  scheduledAt: new Date("2026-05-01T09:30:00Z"),
  petId: "64b7f0c2a1b2c3d4e5f60002",
  ownerId: "64b7f0c2a1b2c3d4e5f60003",
  complaint: "limping",
  anamnesis: "since Monday",
  diagnosis: "sprain",
  examinationNotes: "swelling",
  weightKg: 12.5,
  lineItems: [
    {
      _id: "64b7f0c2a1b2c3d4e5f60010",
      type: "service",
      refId: "64b7f0c2a1b2c3d4e5f60011",
      nameSnapshot: "Vaccination",
      categorySnapshot: "vaccination",
      quantity: 2,
      unitPrice: 1500,
      performerId: "64b7f0c2a1b2c3d4e5f60012",
      lineTotal: 3000,
    },
  ],
  total: 3000,
  paidAmount: 1000,
  status: "InProgress",
  cancellationReason: "none",
  responsibleAdminId: "64b7f0c2a1b2c3d4e5f60004",
  doctorId: "64b7f0c2a1b2c3d4e5f60005",
  version: 7,
  createdAt: new Date("2026-04-01T00:00:00Z"),
  updatedAt: new Date("2026-04-02T00:00:00Z"),
  // Server-only; must never leave through any view.
  ...({ auditOutbox: [{ entryId: "x" }], __secret: 1 } as object),
};

const NAMES: AppointmentNames = {
  petName: "Rex",
  ownerName: "Ann Owner",
  doctorName: "Dr. Vet",
  responsibleAdminName: "Admin",
};

const STAFF_KEYS = [
  "allowedTransitions",
  "anamnesis",
  "balanceDue",
  "cancellationReason",
  "complaint",
  "createdAt",
  "diagnosis",
  "doctorId",
  "doctorName",
  "examinationNotes",
  "id",
  "lineItems",
  "ownerId",
  "ownerName",
  "paidAmount",
  "permissions",
  "petId",
  "petName",
  "responsibleAdminId",
  "responsibleAdminName",
  "scheduledAt",
  "status",
  "total",
  "updatedAt",
  "version",
  "weightKg",
];

const OWNER_KEYS = ["balanceDue", "complaint", "diagnosis", "doctorName", "id", "paidAmount", "petName", "scheduledAt", "status", "total"];

describe("toAppointmentView: exact key sets per role", () => {
  it("gives the Administrator every booking, financial and clinical field", () => {
    const view = toAppointmentView(actorOf(ROLES.ADMINISTRATOR), RECORD, NAMES);
    expect(Object.keys(view).sort()).toEqual(STAFF_KEYS);
  });

  it("gives the Veterinarian every clinical field (same key set as the Administrator)", () => {
    const view = toAppointmentView(actorOf(ROLES.VETERINARIAN), RECORD, NAMES);
    expect(Object.keys(view).sort()).toEqual(STAFF_KEYS);
  });

  it("gives the Pet Owner the portal fields only: no anamnesis, notes, staff ids, version or weight", () => {
    const view = toAppointmentView(actorOf(ROLES.PET_OWNER), RECORD, NAMES);
    expect(Object.keys(view).sort()).toEqual(OWNER_KEYS);
    for (const hidden of ["allowedTransitions", "permissions", "anamnesis", "examinationNotes", "doctorId", "responsibleAdminId", "version", "lineItems", "ownerId", "petId", "weightKg", "cancellationReason"]) {
      expect(view).not.toHaveProperty(hidden);
    }
  });

  it("never exposes the audit outbox or any unlisted stored field", () => {
    for (const role of [ROLES.ADMINISTRATOR, ROLES.VETERINARIAN, ROLES.PET_OWNER]) {
      const text = JSON.stringify(toAppointmentView(actorOf(role), RECORD, NAMES));
      expect(text).not.toContain("auditOutbox");
      expect(text).not.toContain("__secret");
      expect(text).not.toContain("entryId");
    }
  });

  it("serialises ids and dates as strings and computes balanceDue", () => {
    const view = toAppointmentView(actorOf(ROLES.ADMINISTRATOR), RECORD, NAMES);
    expect(view).toMatchObject({
      id: "64b7f0c2a1b2c3d4e5f60001",
      scheduledAt: "2026-05-01T09:30:00.000Z",
      createdAt: "2026-04-01T00:00:00.000Z",
      status: "InProgress",
      total: 3000,
      paidAmount: 1000,
      balanceDue: 2000,
      version: 7,
    });
    expect((view as { lineItems: unknown[] }).lineItems).toEqual([
      {
        id: "64b7f0c2a1b2c3d4e5f60010",
        type: "service",
        refId: "64b7f0c2a1b2c3d4e5f60011",
        nameSnapshot: "Vaccination",
        categorySnapshot: "vaccination",
        quantity: 2,
        unitPrice: 1500,
        performerId: "64b7f0c2a1b2c3d4e5f60012",
        lineTotal: 3000,
      },
    ]);
  });

  it("omits optional fields that are not set instead of exposing null", () => {
    const bare: AppointmentRecord = {
      _id: "64b7f0c2a1b2c3d4e5f60001",
      scheduledAt: new Date("2026-05-01T09:30:00Z"),
      petId: "64b7f0c2a1b2c3d4e5f60002",
      ownerId: "64b7f0c2a1b2c3d4e5f60003",
      total: 0,
      paidAmount: 0,
      status: "Appointment",
      version: 0,
      lineItems: [],
    };
    const staff = toAppointmentView(actorOf(ROLES.ADMINISTRATOR), bare, { petName: "Rex" });
    expect(Object.keys(staff).sort()).toEqual(
      ["allowedTransitions", "balanceDue", "createdAt", "id", "lineItems", "ownerId", "paidAmount", "permissions", "petId", "petName", "scheduledAt", "status", "total", "updatedAt", "version"],
    );
    const owner = toAppointmentView(actorOf(ROLES.PET_OWNER), bare, { petName: "Rex" });
    expect(Object.keys(owner).sort()).toEqual(["balanceDue", "id", "paidAmount", "petName", "scheduledAt", "status", "total"]);
  });

  it("falls back to the narrowest view for an unknown role", () => {
    const view = toAppointmentView({ role: "Stranger" as Role }, RECORD, NAMES);
    expect(Object.keys(view).sort()).toEqual(OWNER_KEYS);
  });
});

// ---------------------------------------------------------------------------------------------
// allowedTransitions and permissions (Increment 19)
// ---------------------------------------------------------------------------------------------

const DOCTOR = "64b7f0c2a1b2c3d4e5f60005";
const OTHER_DOCTOR = "64b7f0c2a1b2c3d4e5f60099";
const ADMIN = { role: ROLES.ADMINISTRATOR, employeeId: "64b7f0c2a1b2c3d4e5f60004" };
const ASSIGNED_VET = { role: ROLES.VETERINARIAN, employeeId: DOCTOR };
const OTHER_VET = { role: ROLES.VETERINARIAN, employeeId: OTHER_DOCTOR };

type TestActor = { role: Role; employeeId?: string };

function record(status: AppointmentStatus, extra: Partial<AppointmentRecord> = {}): AppointmentRecord {
  return { ...RECORD, status, lineItems: [], total: 0, paidAmount: 0, diagnosis: "sprain", doctorId: DOCTOR, ...extra };
}

function staff(actor: TestActor, status: AppointmentStatus, extra: Partial<AppointmentRecord> = {}) {
  return toAppointmentView(actor, record(status, extra), NAMES) as StaffAppointmentView;
}

const edgesOf = (view: StaffAppointmentView) => view.allowedTransitions.map((entry) => entry.edgeId).sort();

describe("allowedTransitions", () => {
  it("lists the edges per role and status (an Administrator is not bound by the assignment, never gets T3)", () => {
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
    for (const status of STATUSES) expect(edgesOf(staff(ADMIN, status)), `Administrator in ${status}`).toEqual(expected[status]);
  });

  it("lists T2, T3, T6, T7 for the assigned Veterinarian only, and nothing for an unassigned one", () => {
    const expected: Partial<Record<AppointmentStatus, string[]>> = {
      CheckIn: ["T2"],
      InProgress: ["T3", "T6"],
      OnHold: ["T7"],
    };
    for (const status of STATUSES) {
      expect(edgesOf(staff(ASSIGNED_VET, status)), `assigned in ${status}`).toEqual(expected[status] ?? []);
      expect(edgesOf(staff(OTHER_VET, status)), `unassigned in ${status}`).toEqual([]);
    }
  });

  it("exposes exactly {to, edgeId, requiresReason, rollback, blockedReason}: no guard name, no failure code", () => {
    for (const status of STATUSES) {
      for (const entry of staff(ADMIN, status, { total: 100, paidAmount: 40 }).allowedTransitions) {
        expect(Object.keys(entry).sort()).toEqual(["blockedReason", "edgeId", "requiresReason", "rollback", "to"]);
      }
    }
    expect(JSON.stringify(staff(ADMIN, STATUS.READY, { paidAmount: 40, total: 100 }).allowedTransitions)).not.toMatch(
      /noMoneyHeld|balanceIsZero|doctorIsSet|diagnosisNotEmpty|GUARD_FAILED|NO_EDGE|FORBIDDEN/,
    );
  });

  it("flags rollbacks R1-R4 only; T8/T9 are cancellations that require a reason", () => {
    const entry = (status: AppointmentStatus, edgeId: string) =>
      staff(ADMIN, status).allowedTransitions.find((candidate) => candidate.edgeId === edgeId);
    expect(entry(STATUS.CHECK_IN, "R1")).toMatchObject({ to: STATUS.APPOINTMENT, rollback: true, requiresReason: true });
    expect(entry(STATUS.CHECK_IN, "T9")).toMatchObject({ to: STATUS.CANCELLED, rollback: false, requiresReason: true });
    expect(entry(STATUS.APPOINTMENT, "T8")).toMatchObject({ rollback: false, requiresReason: true });
    expect(entry(STATUS.CHECK_IN, "T2")).toMatchObject({ rollback: false, requiresReason: false });
    expect(entry(STATUS.PAID, "R4")).toMatchObject({ to: STATUS.READY, rollback: true });
  });

  it("previews the data guards: the message of the first failing guard, else null", () => {
    const blocked = (view: StaffAppointmentView, edgeId: string) =>
      view.allowedTransitions.find((candidate) => candidate.edgeId === edgeId)?.blockedReason;
    expect(blocked(staff(ADMIN, STATUS.READY, { total: 5000, paidAmount: 1000 }), "T4")).toBe(
      "The balance must be zero: record the outstanding payment first",
    );
    expect(blocked(staff(ADMIN, STATUS.READY, { total: 5000, paidAmount: 5000 }), "T4")).toBeNull();
    expect(blocked(staff(ADMIN, STATUS.READY), "T4")).toBeNull(); // zero total (rule 3)
    // R3 needs a reason AND the money guard: the guard text shows although no reason is given yet.
    expect(blocked(staff(ADMIN, STATUS.READY, { total: 5000, paidAmount: 1000 }), "R3")).toBe("Refund the recorded payments first");
    expect(blocked(staff(ADMIN, STATUS.READY), "R3")).toBeNull();
    expect(blocked(staff(ADMIN, STATUS.APPOINTMENT, { doctorId: null }), "T1")).toBe("Assign a doctor before checking the pet in");
    expect(blocked(staff(ASSIGNED_VET, STATUS.IN_PROGRESS, { diagnosis: "  " }), "T3")).toBe(
      "Enter a diagnosis before signing off the treatment",
    );
    expect(blocked(staff(ASSIGNED_VET, STATUS.IN_PROGRESS), "T3")).toBeNull();
    expect(blocked(staff(ADMIN, STATUS.CHECK_IN, { paidAmount: 1, total: 1 }), "T9")).toBe("Refund the recorded payments first");
  });

  it("gives the Pet Owner neither key", () => {
    const view = toAppointmentView({ role: ROLES.PET_OWNER }, record(STATUS.CHECK_IN), NAMES);
    expect(view).not.toHaveProperty("allowedTransitions");
    expect(view).not.toHaveProperty("permissions");
  });
});

describe("permissions", () => {
  const flags = (actor: TestActor, status: AppointmentStatus, extra: Partial<AppointmentRecord> = {}) =>
    staff(actor, status, extra).permissions;
  const trueKeys = (permissions: object) =>
    Object.entries(permissions)
      .filter(([, value]) => value)
      .map(([key]) => key)
      .sort();

  it("has exactly the seven stable keys", () => {
    expect(Object.keys(flags(ADMIN, STATUS.CHECK_IN)).sort()).toEqual(
      [
        "canEditClinical",
        "canEditLineItems",
        "canRecordPayment",
        "canRecordRefund",
        "canReassignDoctor",
        "canUploadAttachment",
        "canWritePrescription",
      ].sort(),
    );
  });

  it("canEditClinical and canWritePrescription: only a Veterinarian in CheckIn, InProgress, OnHold", () => {
    const window: AppointmentStatus[] = [STATUS.CHECK_IN, STATUS.IN_PROGRESS, STATUS.ON_HOLD];
    for (const status of STATUSES) {
      const inWindow = window.includes(status);
      expect(flags(ASSIGNED_VET, status).canEditClinical, `vet ${status}`).toBe(inWindow);
      expect(flags(ASSIGNED_VET, status).canWritePrescription, `vet ${status}`).toBe(inWindow);
      expect(flags(ADMIN, status).canEditClinical, `admin ${status}`).toBe(false);
      expect(flags(ADMIN, status).canWritePrescription, `admin ${status}`).toBe(false);
    }
  });

  it("canEditLineItems needs a role that may, an editable status and paidAmount 0", () => {
    const editable: AppointmentStatus[] = [STATUS.APPOINTMENT, STATUS.CHECK_IN, STATUS.IN_PROGRESS, STATUS.ON_HOLD];
    for (const status of STATUSES) {
      for (const actor of [ADMIN, ASSIGNED_VET]) {
        expect(flags(actor, status).canEditLineItems, `${actor.role} ${status}`).toBe(editable.includes(status));
        expect(flags(actor, status, { paidAmount: 1, total: 1 }).canEditLineItems).toBe(false);
      }
    }
  });

  it("canReassignDoctor: Administrator only, in Appointment, CheckIn, InProgress, OnHold", () => {
    const reassignable: AppointmentStatus[] = [STATUS.APPOINTMENT, STATUS.CHECK_IN, STATUS.IN_PROGRESS, STATUS.ON_HOLD];
    for (const status of STATUSES) {
      expect(flags(ADMIN, status).canReassignDoctor, status).toBe(reassignable.includes(status));
      expect(flags(ASSIGNED_VET, status).canReassignDoctor, status).toBe(false);
    }
  });

  it("canRecordPayment: Administrator, Ready, balance > 0; canRecordRefund: Administrator, Ready, paidAmount > 0", () => {
    expect(flags(ADMIN, STATUS.READY, { total: 100, paidAmount: 0 })).toMatchObject({ canRecordPayment: true, canRecordRefund: false });
    expect(flags(ADMIN, STATUS.READY, { total: 100, paidAmount: 40 })).toMatchObject({ canRecordPayment: true, canRecordRefund: true });
    expect(flags(ADMIN, STATUS.READY, { total: 100, paidAmount: 100 })).toMatchObject({ canRecordPayment: false, canRecordRefund: true });
    expect(flags(ADMIN, STATUS.READY, { total: 0, paidAmount: 0 })).toMatchObject({ canRecordPayment: false, canRecordRefund: false });
    for (const status of STATUSES.filter((candidate) => candidate !== STATUS.READY)) {
      expect(flags(ADMIN, status, { total: 100, paidAmount: 40 })).toMatchObject({ canRecordPayment: false, canRecordRefund: false });
    }
    expect(flags(ASSIGNED_VET, STATUS.READY, { total: 100, paidAmount: 40 })).toMatchObject({
      canRecordPayment: false,
      canRecordRefund: false,
    });
  });

  it("canUploadAttachment: staff, not in a terminal status", () => {
    for (const status of STATUSES) {
      const terminal = status === STATUS.CLOSED || status === STATUS.CANCELLED;
      expect(flags(ADMIN, status).canUploadAttachment, status).toBe(!terminal);
      expect(flags(ASSIGNED_VET, status).canUploadAttachment, status).toBe(!terminal);
    }
  });

  it("no flag is true in a terminal status", () => {
    for (const status of [STATUS.CLOSED, STATUS.CANCELLED]) {
      for (const actor of [ADMIN, ASSIGNED_VET]) expect(trueKeys(flags(actor, status)), `${actor.role} ${status}`).toEqual([]);
    }
  });
});

describe("import graph of the view mapper", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

  /** Value imports of a file; type-only imports are erased and cannot reach the database. */
  function valueImports(file: string): string[] {
    const source = readFileSync(file, "utf8");
    return [...source.matchAll(/^import\s+(?!type\b)[\s\S]*?from\s+["']([^"']+)["']/gm)].map((match) => match[1]);
  }

  function resolveImport(from: string, specifier: string): string | null {
    const base = specifier.startsWith("@/")
      ? path.join(ROOT, specifier.slice(2))
      : specifier.startsWith(".")
        ? path.resolve(path.dirname(from), specifier)
        : null;
    if (!base) return null;
    return [`${base}.ts`, path.join(base, "index.ts")].find((candidate) => existsSync(candidate)) ?? null;
  }

  it("reaches no Mongoose, model, database, audit, other service or transition.ts from appointment-view.ts", () => {
    const seen = new Set<string>();
    const external = new Set<string>();
    const queue = [path.join(ROOT, "server/services/appointment-view.ts")];
    while (queue.length > 0) {
      const file = queue.pop() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of valueImports(file)) {
        const next = resolveImport(file, specifier);
        if (next) queue.push(next);
        else external.add(specifier);
      }
    }
    const reached = [...seen].map((file) => path.relative(ROOT, file).replaceAll("\\", "/"));
    expect(reached).toContain("server/state-machine/snapshot.ts");
    expect(reached).toContain("server/state-machine/evaluate.ts");
    expect([...external]).not.toContain("mongoose");
    expect(reached.filter((file) => /^server\/(models|db|audit)\/|state-machine\/transition|^server\/services\/(?!appointment-view)/.test(file))).toEqual([]);
  });
});
