import { describe, expect, it } from "vitest";
import { assertMinorUnits, formatMoney, parseMoney } from "./money";

describe("parseMoney", () => {
  it.each([
    ["12", 1200],
    ["12.5", 1250],
    ["12.50", 1250],
    ["0", 0],
    ["0.05", 5],
    ["0.5", 50],
    [" 7.99 ", 799],
    ["1234567.89", 123456789],
  ])("accepts %j as %d minor units", (input, expected) => {
    expect(parseMoney(input)).toBe(expected);
  });

  it.each(["12.345", "12.", ".5", "-1", "+1", "1,5", "1 000", "abc", "", "  ", "1e3", "NaN", "0x10"])(
    "rejects %j",
    (input) => {
      expect(parseMoney(input)).toBeNull();
    },
  );

  it("rejects amounts beyond the safe-integer range", () => {
    expect(parseMoney("90071992547409.92")).toBeNull();
    expect(parseMoney("999999999999999999999")).toBeNull();
    expect(parseMoney("90071992547409.91")).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("is exact where floating point is not (0.07 and 1.15)", () => {
    expect(parseMoney("0.07")).toBe(7);
    expect(parseMoney("1.15")).toBe(115);
    expect(parseMoney("19.99")).toBe(1999);
  });
});

describe("assertMinorUnits", () => {
  it("accepts zero and positive safe integers", () => {
    expect(() => assertMinorUnits(0)).not.toThrow();
    expect(() => assertMinorUnits(1250)).not.toThrow();
    expect(() => assertMinorUnits(Number.MAX_SAFE_INTEGER)).not.toThrow();
  });

  it.each([12.5, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "12", null, undefined])(
    "rejects %j",
    (value) => {
      expect(() => assertMinorUnits(value)).toThrow(RangeError);
    },
  );

  it("names the field in the message", () => {
    expect(() => assertMinorUnits(1.5, "price")).toThrow(/price/);
  });
});

describe("formatMoney", () => {
  it("formats minor units with two decimals and the currency symbol", () => {
    expect(formatMoney(123450, "EUR", "en")).toBe("€1,234.50");
    expect(formatMoney(5, "EUR", "en")).toBe("€0.05");
    expect(formatMoney(0, "USD", "en")).toBe("$0.00");
    expect(formatMoney(1250, "USD", "en")).toBe("$12.50");
  });

  it("round-trips with parseMoney", () => {
    for (const minor of [0, 1, 99, 100, 101, 123456789]) {
      const plain = formatMoney(minor, "EUR", "en").replace(/[^0-9.]/g, "");
      expect(parseMoney(plain)).toBe(minor);
    }
  });

  it("rejects non-integer and negative amounts", () => {
    expect(() => formatMoney(12.5, "EUR")).toThrow(RangeError);
    expect(() => formatMoney(-1, "EUR")).toThrow(RangeError);
  });
});
