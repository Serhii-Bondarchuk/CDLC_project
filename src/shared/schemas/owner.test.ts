import { describe, expect, it } from "vitest";
import type { ZodError } from "zod";
import { createOwnerSchema, listOwnersQuerySchema, updateOwnerSchema } from "./owner";

/** Top-level field names that carry an issue. */
const fieldsWithIssues = (error: ZodError) => new Set(error.issues.map((issue) => String(issue.path[0])));

function expectFieldError(result: ReturnType<typeof createOwnerSchema.safeParse>, field: string) {
  expect(result.success).toBe(false);
  if (!result.success) expect(fieldsWithIssues(result.error).has(field)).toBe(true);
}

const valid = { fullName: "  Ada Lovelace ", phone: "(555) 123-4567" };

describe("createOwnerSchema", () => {
  it("trims the name, normalises the phone and lower-cases the e-mail", () => {
    const parsed = createOwnerSchema.parse({ ...valid, email: "  Ada@Example.COM " });
    expect(parsed).toEqual({ fullName: "Ada Lovelace", phone: "5551234567", email: "ada@example.com" });
  });

  it("makes the e-mail optional", () => {
    expect(createOwnerSchema.parse(valid)).toEqual({ fullName: "Ada Lovelace", phone: "5551234567" });
  });

  it("gives one stored value for every phone format", () => {
    const phones = ["(555) 123-4567", "555.123.4567", "555 123 4567", "5551234567"];
    expect(new Set(phones.map((phone) => createOwnerSchema.parse({ ...valid, phone }).phone))).toEqual(
      new Set(["5551234567"]),
    );
  });

  it.each([
    ["blank", "   "],
    ["too long", "x".repeat(201)],
  ])("rejects a %s full name", (_label, fullName) => {
    expectFieldError(createOwnerSchema.safeParse({ ...valid, fullName }), "fullName");
  });

  it("rejects a missing full name and a missing phone", () => {
    expectFieldError(createOwnerSchema.safeParse({ phone: valid.phone }), "fullName");
    expectFieldError(createOwnerSchema.safeParse({ fullName: "Ada" }), "phone");
  });

  it.each(["", "abc", "12345", "555 123 4567 ext 12", "1234567890123456", "+"])("rejects the phone %j", (phone) => {
    expectFieldError(createOwnerSchema.safeParse({ ...valid, phone }), "phone");
  });

  it.each(["not-an-email", "a@b", "@example.com", "a b@example.com", ""])("rejects the e-mail %j", (email) => {
    expectFieldError(createOwnerSchema.safeParse({ ...valid, email }), "email");
  });

  it("rejects unknown and client-supplied fields", () => {
    for (const extra of [{ ownerId: "x" }, { deletedAt: null }, { isDeleted: true }, { id: "x" }]) {
      expect(createOwnerSchema.safeParse({ ...valid, ...extra }).success).toBe(false);
    }
  });
});

describe("updateOwnerSchema", () => {
  it("accepts one field and normalises the phone", () => {
    expect(updateOwnerSchema.parse({ phone: "+1 555 123 4567" })).toEqual({ phone: "+15551234567" });
  });

  it("clears the e-mail with null", () => {
    expect(updateOwnerSchema.parse({ email: null })).toEqual({ email: null });
  });

  it("needs at least one field and rejects unknown keys", () => {
    expect(updateOwnerSchema.safeParse({}).success).toBe(false);
    expect(updateOwnerSchema.safeParse({ deletedAt: null }).success).toBe(false);
    expect(updateOwnerSchema.safeParse({ fullName: "Ada", ownerId: "x" }).success).toBe(false);
  });

  it("rejects an invalid phone or e-mail", () => {
    expect(updateOwnerSchema.safeParse({ phone: "12" }).success).toBe(false);
    expect(updateOwnerSchema.safeParse({ email: "nope" }).success).toBe(false);
  });
});

describe("listOwnersQuerySchema", () => {
  it("defaults the paging and trims q", () => {
    expect(listOwnersQuerySchema.parse({ q: "  ada " })).toMatchObject({ page: 1, pageSize: 20, q: "ada" });
  });

  it("rejects an empty q and unknown keys", () => {
    expect(listOwnersQuerySchema.safeParse({ q: "  " }).success).toBe(false);
    expect(listOwnersQuerySchema.safeParse({ includeDeleted: "true" }).success).toBe(false);
  });
});
