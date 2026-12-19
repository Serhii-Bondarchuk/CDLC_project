import { describe, expect, it } from "vitest";
import { calculateLineTotal, calculateTotal } from "./total";

describe("calculateLineTotal", () => {
  it("multiplies quantity by the unit price in minor units", () => {
    expect(calculateLineTotal(1, 1250)).toBe(1250);
    expect(calculateLineTotal(3, 1999)).toBe(5997);
    expect(calculateLineTotal(7, 0)).toBe(0);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "rejects quantity %s",
    (quantity) => {
      expect(() => calculateLineTotal(quantity, 100)).toThrow(RangeError);
    },
  );

  it.each([-1, 0.5, 12.34, Number.NaN, Number.MAX_SAFE_INTEGER + 1])("rejects unit price %s", (unitPrice) => {
    expect(() => calculateLineTotal(1, unitPrice)).toThrow(RangeError);
  });

  it("rejects a product beyond the safe integer range", () => {
    expect(calculateLineTotal(1, Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => calculateLineTotal(2, Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
  });
});

describe("calculateTotal", () => {
  it("is 0 for no line items", () => {
    expect(calculateTotal([])).toBe(0);
  });

  it("sums quantity x unitPrice over every line", () => {
    expect(
      calculateTotal([
        { quantity: 2, unitPrice: 1500 },
        { quantity: 1, unitPrice: 2599 },
        { quantity: 10, unitPrice: 5 },
      ]),
    ).toBe(3000 + 2599 + 50);
  });

  it("stays an exact integer where floating-point decimals would drift", () => {
    // 3 x 0.10 + 3 x 0.20 is 0.9000000000000001 in floating point; in minor units it is exactly 90.
    const total = calculateTotal([
      { quantity: 3, unitPrice: 10 },
      { quantity: 3, unitPrice: 20 },
    ]);
    expect(total).toBe(90);
    expect(Number.isInteger(total)).toBe(true);
  });

  it("handles large quantities exactly", () => {
    expect(calculateTotal([{ quantity: 1_000_000, unitPrice: 999_999 }])).toBe(999_999_000_000);
  });

  it("ignores any lineTotal carried on the item: it is recomputed", () => {
    const items = [{ quantity: 2, unitPrice: 100, lineTotal: 1 }];
    expect(calculateTotal(items)).toBe(200);
  });

  it("throws when the sum leaves the safe integer range", () => {
    const half = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
    expect(() =>
      calculateTotal([
        { quantity: 1, unitPrice: half },
        { quantity: 1, unitPrice: half },
      ]),
    ).toThrow(RangeError);
  });

  it("rejects an invalid line instead of skipping it", () => {
    expect(() => calculateTotal([{ quantity: 1, unitPrice: 10.5 }])).toThrow(RangeError);
    expect(() => calculateTotal([{ quantity: 0, unitPrice: 10 }])).toThrow(RangeError);
  });
});
