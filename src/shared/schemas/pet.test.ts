import { describe, expect, it } from "vitest";
import type { ZodError } from "zod";
import {
  createPetSchema,
  listPetsQuerySchema,
  normalizeChipNumber,
  updatePetSchema,
  vetUpdatePetSchema,
} from "./pet";

const fieldsWithIssues = (error: ZodError) => new Set(error.issues.map((issue) => String(issue.path[0])));

function expectFieldError(result: { success: boolean; error?: ZodError }, field: string) {
  expect(result.success).toBe(false);
  expect(result.error && fieldsWithIssues(result.error).has(field)).toBe(true);
}

const OWNER_ID = "64b7f0c2a1b2c3d4e5f60718";
const valid = { ownerId: OWNER_ID, name: "  Rex ", species: "dog", weightKg: 12.5 };

describe("normalizeChipNumber", () => {
  it("trims and upper-cases", () => {
    expect(normalizeChipNumber("  ab-12 ")).toBe("AB-12");
  });

  it.each([[""], ["   "], [null], [undefined]])("treats %j as no chip", (value) => {
    expect(normalizeChipNumber(value)).toBeUndefined();
  });
});

describe("createPetSchema", () => {
  it("trims the name and defaults the sex to unknown", () => {
    const parsed = createPetSchema.parse(valid);
    expect(parsed).toMatchObject({ ownerId: OWNER_ID, name: "Rex", species: "dog", sex: "unknown", weightKg: 12.5 });
    expect(parsed.chipNumber).toBeUndefined();
  });

  it("normalises the chip number: trim and upper-case", () => {
    expect(createPetSchema.parse({ ...valid, chipNumber: "  abc 123  " }).chipNumber).toBe("ABC 123");
  });

  it.each([[""], ["   "], [null]])("leaves the chip unset for %j", (chipNumber) => {
    expect(createPetSchema.parse({ ...valid, chipNumber }).chipNumber).toBeUndefined();
  });

  it("leaves other optional text unset when blank or null", () => {
    const parsed = createPetSchema.parse({ ...valid, breed: " ", coloring: null, tattooNumber: "" });
    expect(parsed.breed).toBeUndefined();
    expect(parsed.coloring).toBeUndefined();
    expect(parsed.tattooNumber).toBeUndefined();
  });

  it("accepts a calendar date and an ISO date-time as date of birth", () => {
    expect(createPetSchema.parse({ ...valid, dateOfBirth: "2020-02-29" }).dateOfBirth?.toISOString()).toBe("2020-02-29T00:00:00.000Z");
    expect(createPetSchema.parse({ ...valid, dateOfBirth: "2020-02-29T10:00:00Z" }).dateOfBirth?.toISOString()).toBe("2020-02-29T10:00:00.000Z");
  });

  it("rejects a future date of birth, but accepts today", () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    expectFieldError(createPetSchema.safeParse({ ...valid, dateOfBirth: tomorrow }), "dateOfBirth");
    expectFieldError(createPetSchema.safeParse({ ...valid, dateOfBirth: "2999-01-01" }), "dateOfBirth");
    const today = new Date().toISOString().slice(0, 10);
    expect(createPetSchema.safeParse({ ...valid, dateOfBirth: today }).success).toBe(true);
  });

  it.each([["not a date"], ["2021-02-30"], ["30/04/2021"], [""], [20200101]])("rejects the date of birth %j", (dateOfBirth) => {
    expectFieldError(createPetSchema.safeParse({ ...valid, dateOfBirth }), "dateOfBirth");
  });

  it.each([[0], [-1], [-0.5], ["12"], [null]])("rejects the weight %j", (weightKg) => {
    expectFieldError(createPetSchema.safeParse({ ...valid, weightKg }), "weightKg");
  });

  it("rejects an unknown species or sex, a missing owner and a missing name", () => {
    expectFieldError(createPetSchema.safeParse({ ...valid, species: "bird" }), "species");
    expectFieldError(createPetSchema.safeParse({ ...valid, sex: "x" }), "sex");
    expectFieldError(createPetSchema.safeParse({ ...valid, ownerId: "nope" }), "ownerId");
    expectFieldError(createPetSchema.safeParse({ ...valid, ownerId: undefined }), "ownerId");
    expectFieldError(createPetSchema.safeParse({ ...valid, name: "  " }), "name");
  });

  it("rejects a chip number that is too long or not text", () => {
    expectFieldError(createPetSchema.safeParse({ ...valid, chipNumber: "x".repeat(51) }), "chipNumber");
    expectFieldError(createPetSchema.safeParse({ ...valid, chipNumber: 123 }), "chipNumber");
  });

  it.each([["photo"], ["deletedAt"], ["isDeleted"], ["id"], ["version"]])("rejects the unknown or computed key %s", (key) => {
    expect(createPetSchema.safeParse({ ...valid, [key]: "x" }).success).toBe(false);
  });
});

describe("updatePetSchema", () => {
  it("needs at least one field", () => {
    expect(updatePetSchema.safeParse({}).success).toBe(false);
    expect(updatePetSchema.safeParse({ name: undefined }).success).toBe(false);
  });

  it("never changes the owner", () => {
    const result = updatePetSchema.safeParse({ ownerId: OWNER_ID });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ code: "unrecognized_keys", keys: ["ownerId"] });
  });

  it.each([[""], ["  "], [null]])("turns %j for the chip number into null (clear)", (chipNumber) => {
    expect(updatePetSchema.parse({ chipNumber }).chipNumber).toBeNull();
  });

  it("normalises a new chip number and leaves it absent when not sent", () => {
    expect(updatePetSchema.parse({ chipNumber: " ab1 " }).chipNumber).toBe("AB1");
    expect(updatePetSchema.parse({ name: "Max" })).toEqual({ name: "Max" });
  });

  it("clears the optional fields with null", () => {
    const parsed = updatePetSchema.parse({ breed: null, coloring: "", tattooNumber: " ", dateOfBirth: null });
    expect(parsed).toEqual({ breed: null, coloring: null, tattooNumber: null, dateOfBirth: null });
  });

  it("applies the same value rules as create", () => {
    expectFieldError(updatePetSchema.safeParse({ weightKg: 0 }), "weightKg");
    expectFieldError(updatePetSchema.safeParse({ species: "fish" }), "species");
    expectFieldError(updatePetSchema.safeParse({ dateOfBirth: "2999-01-01" }), "dateOfBirth");
    expectFieldError(updatePetSchema.safeParse({ name: "" }), "name");
  });
});

describe("vetUpdatePetSchema", () => {
  it("allows only weightKg", () => {
    expect(vetUpdatePetSchema.parse({ weightKg: 7.2 })).toEqual({ weightKg: 7.2 });
    expect(vetUpdatePetSchema.safeParse({ weightKg: 7.2, name: "Max" }).success).toBe(false);
    expect(vetUpdatePetSchema.safeParse({}).success).toBe(false);
    expect(vetUpdatePetSchema.safeParse({ weightKg: 0 }).success).toBe(false);
  });
});

describe("listPetsQuerySchema", () => {
  it("accepts ownerId and q with pagination defaults", () => {
    expect(listPetsQuerySchema.parse({ ownerId: OWNER_ID, q: " rex " })).toEqual({ page: 1, pageSize: 20, ownerId: OWNER_ID, q: "rex" });
  });

  it("rejects a malformed ownerId and unknown keys", () => {
    expectFieldError(listPetsQuerySchema.safeParse({ ownerId: "x" }), "ownerId");
    expect(listPetsQuerySchema.safeParse({ includeDeleted: "true" }).success).toBe(false);
  });
});
