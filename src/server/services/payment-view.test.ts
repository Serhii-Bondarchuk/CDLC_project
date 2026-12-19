import { describe, expect, it } from "vitest";
import { ROLES } from "@/shared/roles";
import { toPaymentView, type PaymentRecord } from "./payment-view";

const record: PaymentRecord = {
  _id: "507f1f77bcf86cd799439011",
  appointmentId: "507f1f77bcf86cd799439012",
  kind: "refund",
  amount: 700,
  paidAt: new Date("2026-06-01T10:00:00Z"),
  method: "card",
  reason: "Wrong amount entered",
  recordedBy: "507f1f77bcf86cd799439013",
};

const keys = (value: unknown) => Object.keys(value as object).sort();

describe("toPaymentView", () => {
  it("gives staff the recorder and the refund reason, with the recorder's name resolved", () => {
    for (const role of [ROLES.ADMINISTRATOR, ROLES.VETERINARIAN]) {
      const view = toPaymentView({ role }, record, "Admin Reception");
      expect(keys(view)).toEqual(
        ["amount", "appointmentId", "id", "kind", "method", "paidAt", "reason", "recordedBy", "recordedByName"].sort(),
      );
      expect(view).toMatchObject({ paidAt: "2026-06-01T10:00:00.000Z", amount: 700, kind: "refund" });
    }
  });

  it("omits what is not set: no reason on a payment, no name when it could not be resolved", () => {
    const view = toPaymentView({ role: ROLES.ADMINISTRATOR }, { ...record, kind: "payment", reason: undefined });
    expect(keys(view)).toEqual(["amount", "appointmentId", "id", "kind", "method", "paidAt", "recordedBy"]);
  });

  it("gives the Pet Owner the money movement only: no staff id, no reason, no appointment id", () => {
    const view = toPaymentView({ role: ROLES.PET_OWNER }, record, "Admin Reception");
    expect(keys(view)).toEqual(["amount", "id", "kind", "method", "paidAt"]);
    expect(JSON.stringify(view)).not.toContain("Wrong amount");
  });
});
