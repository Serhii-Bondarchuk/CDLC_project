import { describe, expect, it } from "vitest";
import { STATUS } from "@/shared/appointment-status";
import { GUARD, GUARDS, type AppointmentSnapshot } from "./guards";

function snapshot(overrides: Partial<AppointmentSnapshot> = {}): AppointmentSnapshot {
  return { status: STATUS.APPOINTMENT, total: 0, paidAmount: 0, ...overrides };
}

describe("doctorIsSet", () => {
  const check = GUARDS[GUARD.DOCTOR_IS_SET].check;

  it("passes with a doctor and fails without one", () => {
    expect(check(snapshot({ doctorId: "64b000000000000000000001" }))).toBe(true);
    expect(check(snapshot())).toBe(false);
    expect(check(snapshot({ doctorId: null }))).toBe(false);
    expect(check(snapshot({ doctorId: "" }))).toBe(false);
  });
});

describe("diagnosisNotEmpty", () => {
  const check = GUARDS[GUARD.DIAGNOSIS_NOT_EMPTY].check;

  it("passes with text", () => {
    expect(check(snapshot({ diagnosis: "Otitis externa" }))).toBe(true);
  });

  it.each([undefined, null, "", "   ", "\n\t "])("fails for %j", (diagnosis) => {
    expect(check(snapshot({ diagnosis }))).toBe(false);
  });
});

describe("balanceIsZero", () => {
  const check = GUARDS[GUARD.BALANCE_IS_ZERO].check;

  it("passes when total equals paidAmount, including a zero total", () => {
    expect(check(snapshot({ total: 0, paidAmount: 0 }))).toBe(true);
    expect(check(snapshot({ total: 12_500, paidAmount: 12_500 }))).toBe(true);
  });

  it("fails while a balance is outstanding", () => {
    expect(check(snapshot({ total: 12_500, paidAmount: 0 }))).toBe(false);
    expect(check(snapshot({ total: 12_500, paidAmount: 12_499 }))).toBe(false);
  });

  it("fails when more than the total is recorded (never reachable, but never a pass)", () => {
    expect(check(snapshot({ total: 100, paidAmount: 101 }))).toBe(false);
  });
});

describe("noMoneyHeld", () => {
  const check = GUARDS[GUARD.NO_MONEY_HELD].check;

  it("passes only for paidAmount 0, whatever the total", () => {
    expect(check(snapshot({ paidAmount: 0 }))).toBe(true);
    expect(check(snapshot({ total: 5000, paidAmount: 0 }))).toBe(true);
    expect(check(snapshot({ total: 5000, paidAmount: 1 }))).toBe(false);
    expect(check(snapshot({ total: 5000, paidAmount: 5000 }))).toBe(false);
  });
});

describe("guard messages", () => {
  it("are human-readable and name the next step", () => {
    expect(GUARDS[GUARD.NO_MONEY_HELD].message).toBe("Refund the recorded payments first");
    for (const guard of Object.values(GUARDS)) {
      expect(guard.message.length).toBeGreaterThan(10);
      expect(guard.name in GUARDS).toBe(true);
    }
  });
});
