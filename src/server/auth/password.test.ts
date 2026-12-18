import { describe, expect, it } from "vitest";
import { burnPasswordCheck, hashPassword, verifyPassword } from "./password";

describe("password hashing", () => {
  it("never stores the plain text and salts every hash", async () => {
    const a = await hashPassword("correct horse", 4);
    const b = await hashPassword("correct horse", 4);
    expect(a).not.toContain("correct horse");
    expect(a).toMatch(/^\$2[aby]\$04\$/);
    expect(a).not.toBe(b);
  });

  it("verifies the right password and rejects the wrong one", async () => {
    const hash = await hashPassword("correct horse", 4);
    expect(await verifyPassword("correct horse", hash)).toBe(true);
    expect(await verifyPassword("wrong horse", hash)).toBe(false);
    expect(await verifyPassword("", hash)).toBe(false);
  });

  it("treats a missing or malformed hash as a mismatch", async () => {
    expect(await verifyPassword("x", undefined)).toBe(false);
    expect(await verifyPassword("x", null)).toBe(false);
    expect(await verifyPassword("x", "")).toBe(false);
    expect(await verifyPassword("x", "plain-text-not-a-hash")).toBe(false);
  });

  it("burnPasswordCheck resolves without a result", async () => {
    await expect(burnPasswordCheck("anything")).resolves.toBeUndefined();
  });
});
