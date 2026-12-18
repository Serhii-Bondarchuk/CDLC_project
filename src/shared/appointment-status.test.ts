import { describe, expect, it } from "vitest";
import {
  CLINICAL_EDITABLE,
  DOCTOR_REASSIGNABLE,
  isTerminal,
  LINE_ITEM_EDITABLE,
  MAIN_CHAIN,
  PAYABLE,
  STATUS,
  STATUSES,
  TERMINAL,
} from "./appointment-status";

describe("appointment status constants", () => {
  it("lists the eight statuses of TASK § 4.1 once each", () => {
    expect([...STATUSES].sort()).toEqual(
      ["Appointment", "Cancelled", "CheckIn", "Closed", "InProgress", "OnHold", "Paid", "Ready"].sort(),
    );
    expect(new Set(STATUSES).size).toBe(STATUSES.length);
    expect(Object.values(STATUS).sort()).toEqual([...STATUSES].sort());
  });

  it("keeps the main chain in order and without the additional statuses", () => {
    expect(MAIN_CHAIN).toEqual(["Appointment", "CheckIn", "InProgress", "Ready", "Paid", "Closed"]);
  });

  it("marks Closed and Cancelled as the terminal statuses", () => {
    expect([...TERMINAL].sort()).toEqual(["Cancelled", "Closed"]);
    expect(STATUSES.filter(isTerminal).sort()).toEqual(["Cancelled", "Closed"]);
  });

  it("allows line items and doctor reassignment in Appointment, CheckIn, InProgress and OnHold only (rules 7, 13)", () => {
    const expected = ["Appointment", "CheckIn", "InProgress", "OnHold"];
    expect([...LINE_ITEM_EDITABLE].sort()).toEqual(expected);
    expect([...DOCTOR_REASSIGNABLE].sort()).toEqual(expected);
  });

  it("never allows clinical edits or line items in a terminal status or from Ready onwards (rule 4, 7)", () => {
    for (const status of [...TERMINAL, STATUS.READY, STATUS.PAID]) {
      expect(LINE_ITEM_EDITABLE).not.toContain(status);
      expect(CLINICAL_EDITABLE).not.toContain(status);
    }
    expect(CLINICAL_EDITABLE).not.toContain(STATUS.APPOINTMENT);
  });

  it("records payments only in Ready (rule 8)", () => {
    expect(PAYABLE).toBe("Ready");
  });
});
