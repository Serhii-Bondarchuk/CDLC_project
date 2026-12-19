import { describe, expect, it } from "vitest";
import { STATUSES } from "@/shared/appointment-status";
import { MAX_REASON_LENGTH, requiredReasonSchema, transitionSchema } from "./transition";

describe("transitionSchema", () => {
  it.each(STATUSES)("accepts the status %s as the target", (to) => {
    expect(transitionSchema.parse({ to })).toEqual({ to });
  });

  it("keeps the reason as sent: blank handling depends on the edge, not on the schema", () => {
    expect(transitionSchema.parse({ to: "Cancelled", reason: "  Owner called  " })).toEqual({
      to: "Cancelled",
      reason: "  Owner called  ",
    });
    expect(transitionSchema.parse({ to: "Cancelled", reason: "" })).toEqual({ to: "Cancelled", reason: "" });
    expect(transitionSchema.parse({ to: "Cancelled", reason: "   " })).toEqual({ to: "Cancelled", reason: "   " });
  });

  it("rejects a missing, unknown or non-string target", () => {
    for (const body of [{}, { to: "Nonsense" }, { to: 3 }, { to: null }, { to: "paid" }]) {
      expect(transitionSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });

  it("rejects a reason that is not text or is too long", () => {
    expect(transitionSchema.safeParse({ to: "Cancelled", reason: 5 }).success).toBe(false);
    expect(transitionSchema.safeParse({ to: "Cancelled", reason: null }).success).toBe(false);
    expect(transitionSchema.safeParse({ to: "Cancelled", reason: "x".repeat(MAX_REASON_LENGTH) }).success).toBe(true);
    expect(transitionSchema.safeParse({ to: "Cancelled", reason: "x".repeat(MAX_REASON_LENGTH + 1) }).success).toBe(false);
  });

  it("is strict: server-owned and unknown fields are rejected", () => {
    for (const extra of [{ status: "Paid" }, { version: 1 }, { total: 0 }, { paidAmount: 0 }, { from: "CheckIn" }]) {
      expect(transitionSchema.safeParse({ to: "InProgress", ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });
});

describe("requiredReasonSchema", () => {
  it("trims the text and keeps it", () => {
    expect(requiredReasonSchema.parse("  Wrong amount entered  ")).toBe("Wrong amount entered");
  });

  it("rejects an empty, blank, missing or non-text reason, unlike transitionSchema", () => {
    for (const value of ["", "   ", "\n\t ", undefined, null, 5]) {
      expect(requiredReasonSchema.safeParse(value).success, String(value)).toBe(false);
    }
  });

  it("allows exactly MAX_REASON_LENGTH characters and rejects one more", () => {
    expect(requiredReasonSchema.safeParse("x".repeat(MAX_REASON_LENGTH)).success).toBe(true);
    expect(requiredReasonSchema.safeParse("x".repeat(MAX_REASON_LENGTH + 1)).success).toBe(false);
  });

  it("measures the limit after trimming", () => {
    expect(requiredReasonSchema.safeParse(` ${"x".repeat(MAX_REASON_LENGTH)} `).success).toBe(true);
  });
});
