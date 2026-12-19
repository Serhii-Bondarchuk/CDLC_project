import { describe, expect, it } from "vitest";
import { MAX_REASON_LENGTH } from "./transition";
import { listPaymentsQuerySchema, PAYMENT_KINDS, PAYMENT_METHODS, paymentSchema, refundSchema } from "./payment";

describe("paymentSchema", () => {
  it.each(PAYMENT_METHODS)("accepts the method %s", (method) => {
    expect(paymentSchema.parse({ amount: 1500, method })).toEqual({ amount: 1500, method });
  });

  it("rejects an amount that is not a positive whole number of minor units", () => {
    for (const amount of [0, -1, 0.5, 12.34, "100", null, undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 2]) {
      expect(paymentSchema.safeParse({ amount, method: "cash" }).success, String(amount)).toBe(false);
    }
    expect(paymentSchema.safeParse({ amount: Number.MAX_SAFE_INTEGER, method: "cash" }).success).toBe(true);
  });

  it("rejects an unknown or missing method", () => {
    for (const method of ["bitcoin", "CASH", "", null, undefined, 1]) {
      expect(paymentSchema.safeParse({ amount: 100, method }).success, String(method)).toBe(false);
    }
  });

  it("is strict: server-owned fields are a 400", () => {
    for (const extra of [
      { kind: "refund" },
      { appointmentId: "507f1f77bcf86cd799439011" },
      { recordedBy: "507f1f77bcf86cd799439011" },
      { state: "applied" },
      { paidAmount: 100 },
      { balanceDue: 0 },
      { reason: "text" },
    ]) {
      expect(paymentSchema.safeParse({ amount: 100, method: "cash", ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });

  it("turns an ISO paidAt with an offset into a UTC Date and refuses other forms", () => {
    const parsed = paymentSchema.parse({ amount: 100, method: "card", paidAt: "2026-05-01T09:30:00+02:00" });
    expect(parsed.paidAt).toEqual(new Date("2026-05-01T07:30:00Z"));
    for (const paidAt of ["2026-05-01", "yesterday", "", 5, null]) {
      expect(paymentSchema.safeParse({ amount: 100, method: "card", paidAt }).success, String(paidAt)).toBe(false);
    }
  });

  it("refuses a paidAt in the future beyond the clock-skew tolerance", () => {
    const soon = new Date(Date.now() + 60_000).toISOString();
    const later = new Date(Date.now() + 3_600_000).toISOString();
    expect(paymentSchema.safeParse({ amount: 100, method: "cash", paidAt: soon }).success).toBe(true);
    expect(paymentSchema.safeParse({ amount: 100, method: "cash", paidAt: later }).success).toBe(false);
  });
});

describe("refundSchema", () => {
  it("requires a reason, trims it and keeps the amount and method", () => {
    expect(refundSchema.parse({ amount: 500, method: "cash", reason: "  Wrong amount  " })).toEqual({
      amount: 500,
      method: "cash",
      reason: "Wrong amount",
    });
  });

  it("rejects a missing, empty or blank reason and one above the transition limit", () => {
    for (const reason of [undefined, null, "", "   ", "\n", 5]) {
      expect(refundSchema.safeParse({ amount: 500, method: "cash", reason }).success, String(reason)).toBe(false);
    }
    expect(refundSchema.safeParse({ amount: 500, method: "cash", reason: "x".repeat(MAX_REASON_LENGTH) }).success).toBe(true);
    expect(refundSchema.safeParse({ amount: 500, method: "cash", reason: "x".repeat(MAX_REASON_LENGTH + 1) }).success).toBe(false);
  });

  it("has the same amount rules as a payment and is strict (no paidAt, no kind)", () => {
    expect(refundSchema.safeParse({ amount: 0, method: "cash", reason: "r" }).success).toBe(false);
    expect(refundSchema.safeParse({ amount: 1.5, method: "cash", reason: "r" }).success).toBe(false);
    expect(refundSchema.safeParse({ amount: 5, method: "cash", reason: "r", kind: "payment" }).success).toBe(false);
    expect(refundSchema.safeParse({ amount: 5, method: "cash", reason: "r", paidAt: "2026-05-01T09:30:00Z" }).success).toBe(false);
  });
});

describe("constants and the list query", () => {
  it("names the two kinds", () => {
    expect([...PAYMENT_KINDS]).toEqual(["payment", "refund"]);
  });

  it("paginates with the shared defaults and rejects unknown keys", () => {
    expect(listPaymentsQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(listPaymentsQuerySchema.safeParse({ kind: "refund" }).success).toBe(false);
  });
});
