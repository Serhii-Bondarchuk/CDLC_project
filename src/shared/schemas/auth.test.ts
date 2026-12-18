import { describe, expect, it } from "vitest";
import { loginSchema, MAX_PASSWORD_LENGTH } from "./auth";

describe("loginSchema", () => {
  it("trims and lower-cases the e-mail", () => {
    const parsed = loginSchema.parse({ email: "  Admin@Clinic.Test ", password: "secret" });
    expect(parsed).toEqual({ email: "admin@clinic.test", password: "secret" });
  });

  it("keeps the password untouched", () => {
    expect(loginSchema.parse({ email: "a@b.co", password: "  spaced  " }).password).toBe("  spaced  ");
  });

  it.each([
    [{ email: "not-an-email", password: "x" }, "email"],
    [{ email: "", password: "x" }, "email"],
    [{ email: "a@b.co", password: "" }, "password"],
    [{ email: "a@b.co", password: "x".repeat(MAX_PASSWORD_LENGTH + 1) }, "password"],
    [{ email: "a@b.co" }, "password"],
    [{ password: "x" }, "email"],
  ])("rejects %o with an error on %s", (input, field) => {
    const result = loginSchema.safeParse(input);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.some((issue) => issue.path[0] === field)).toBe(true);
  });

  it("rejects unknown keys (strict object)", () => {
    expect(loginSchema.safeParse({ email: "a@b.co", password: "x", role: "Administrator" }).success).toBe(
      false,
    );
  });
});
