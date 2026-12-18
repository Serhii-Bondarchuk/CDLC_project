import { describe, expect, it } from "vitest";
import { isValidPhone, normalizePhone, PHONE_INPUT_PATTERN } from "./phone";

describe("normalizePhone", () => {
  it.each([
    "(555) 123-4567",
    "555.123.4567",
    "555 123 4567",
    "555-123-4567",
    "555/123/4567",
    "  5551234567  ",
    "5551234567",
  ])("turns %j into one national value", (input) => {
    expect(normalizePhone(input)).toBe("5551234567");
  });

  it.each([
    ["+1 (555) 123-4567", "+15551234567"],
    ["+1-555-123-4567", "+15551234567"],
    ["+ 44 20 7946 0958", "+442079460958"],
    ["0044 20 7946 0958", "+442079460958"],
    ["+442079460958", "+442079460958"],
  ])("keeps the international form of %j as %j", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it("does not turn a national number into an international one", () => {
    expect(normalizePhone("020 7946 0958")).toBe("02079460958");
  });

  it("is idempotent", () => {
    for (const input of ["(555) 123-4567", "0044 20 7946 0958", "+1 555 123 4567", "", "abc"]) {
      const once = normalizePhone(input);
      expect(normalizePhone(once)).toBe(once);
    }
  });

  it("returns an empty string when there are no digits", () => {
    expect(normalizePhone("")).toBe("");
    expect(normalizePhone("   ")).toBe("");
    expect(normalizePhone("call me")).toBe("");
    expect(normalizePhone("+")).toBe("");
  });
});

describe("isValidPhone", () => {
  it("accepts 7 to 15 digits with an optional leading plus", () => {
    expect(isValidPhone("5551234")).toBe(true);
    expect(isValidPhone("5551234567")).toBe(true);
    expect(isValidPhone("+442079460958")).toBe(true);
    expect(isValidPhone("+123456789012345")).toBe(true);
  });

  it("rejects too short, too long, empty and non-normalised values", () => {
    expect(isValidPhone("")).toBe(false);
    expect(isValidPhone("+")).toBe(false);
    expect(isValidPhone("555123")).toBe(false);
    expect(isValidPhone("1234567890123456")).toBe(false);
    expect(isValidPhone("555-123-4567")).toBe(false);
    expect(isValidPhone("00442079460958")).toBe(false);
  });
});

describe("PHONE_INPUT_PATTERN", () => {
  it("allows the usual separators and a leading plus only", () => {
    expect(PHONE_INPUT_PATTERN.test("+1 (555) 123-4567")).toBe(true);
    expect(PHONE_INPUT_PATTERN.test("555.123.4567")).toBe(true);
    expect(PHONE_INPUT_PATTERN.test("555 123 4567 ext 12")).toBe(false);
    expect(PHONE_INPUT_PATTERN.test("555+123")).toBe(false);
    expect(PHONE_INPUT_PATTERN.test("abc")).toBe(false);
  });
});
