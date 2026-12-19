import { describe, expect, it } from "vitest";
import { STATUS } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { EDGES } from "./edges";
import { evaluate } from "./evaluate";
import { GUARD, GUARDS, type AppointmentSnapshot } from "./guards";
import { blockedReasonOf, isRollback, snapshotOf } from "./snapshot";

const edge = (id: string) => {
  const found = EDGES.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no edge ${id}`);
  return found;
};

const base: AppointmentSnapshot = {
  status: STATUS.READY,
  doctorId: "64b000000000000000000001",
  diagnosis: "Otitis",
  total: 5000,
  paidAmount: 0,
};

describe("snapshotOf", () => {
  it("maps a stored record: ids to strings, a missing doctor or diagnosis to null", () => {
    expect(
      snapshotOf({ status: "InProgress", doctorId: { toString: () => "abc" }, diagnosis: "x", total: 10, paidAmount: 4 }),
    ).toEqual({ status: "InProgress", doctorId: "abc", diagnosis: "x", total: 10, paidAmount: 4 });
    expect(snapshotOf({ status: "Appointment", total: 0, paidAmount: 0 })).toEqual({
      status: "Appointment",
      doctorId: null,
      diagnosis: null,
      total: 0,
      paidAmount: 0,
    });
  });
});

describe("blockedReasonOf", () => {
  it("is null when every data guard of the edge passes, and for an edge without guards", () => {
    expect(blockedReasonOf(base, edge("R3"))).toBeNull();
    expect(blockedReasonOf({ ...base, paidAmount: 5000 }, edge("T4"))).toBeNull();
    expect(blockedReasonOf({ ...base, paidAmount: 1 }, edge("R4"))).toBeNull();
  });

  it("returns the message of the guard that fails, the same text evaluate() answers with", () => {
    const cases: [string, Partial<AppointmentSnapshot>, string][] = [
      ["T1", { status: STATUS.APPOINTMENT, doctorId: null }, GUARDS[GUARD.DOCTOR_IS_SET].message],
      ["T3", { status: STATUS.IN_PROGRESS, diagnosis: "  " }, GUARDS[GUARD.DIAGNOSIS_NOT_EMPTY].message],
      ["T4", { paidAmount: 100 }, GUARDS[GUARD.BALANCE_IS_ZERO].message],
      ["R3", { paidAmount: 100 }, GUARDS[GUARD.NO_MONEY_HELD].message],
      ["T8", { status: STATUS.APPOINTMENT, paidAmount: 100 }, GUARDS[GUARD.NO_MONEY_HELD].message],
      ["T9", { status: STATUS.CHECK_IN, paidAmount: 100 }, GUARDS[GUARD.NO_MONEY_HELD].message],
    ];
    for (const [id, overrides, message] of cases) {
      const snapshot = { ...base, ...overrides };
      expect(blockedReasonOf(snapshot, edge(id)), id).toBe(message);
      const actor = id === "T3" ? { role: ROLES.VETERINARIAN, employeeId: "64b000000000000000000001" } : { role: ROLES.ADMINISTRATOR };
      const result = evaluate(snapshot, edge(id).to, actor, "a reason");
      expect(result.ok ? null : result.failure.message, `${id} 409 text`).toBe(message);
    }
  });

  it("shows the guard even where evaluate() would answer REASON_REQUIRED first", () => {
    const snapshot = { ...base, paidAmount: 100 };
    const result = evaluate(snapshot, STATUS.IN_PROGRESS, { role: ROLES.ADMINISTRATOR });
    expect(result.ok ? null : result.failure.code).toBe("REASON_REQUIRED");
    expect(blockedReasonOf(snapshot, edge("R3"))).toBe("Refund the recorded payments first");
  });
});

describe("isRollback", () => {
  it("is true for R1-R4 only", () => {
    expect(EDGES.filter(isRollback).map((candidate) => candidate.id)).toEqual(["R1", "R2", "R3", "R4"]);
    expect(isRollback(edge("T8"))).toBe(false);
    expect(isRollback(edge("T9"))).toBe(false);
  });
});
