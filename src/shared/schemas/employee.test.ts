import { describe, expect, it } from "vitest";
import { ROLES } from "@/shared/roles";
import { createEmployeeSchema, listEmployeesQuerySchema, updateEmployeeSchema } from "./employee";

const fieldsOf = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join(".")) ?? [];

describe("createEmployeeSchema", () => {
  it("applies defaults and trims the name", () => {
    expect(createEmployeeSchema.parse({ fullName: "  Dr. Who ", role: ROLES.ADMINISTRATOR })).toEqual({
      fullName: "Dr. Who",
      role: ROLES.ADMINISTRATOR,
      rate: 0,
      active: true,
    });
  });

  it("accepts a specialization for a Veterinarian", () => {
    const parsed = createEmployeeSchema.parse({
      fullName: "Vet",
      role: ROLES.VETERINARIAN,
      specialization: "surgeon",
      rate: 4500,
    });
    expect(parsed.specialization).toBe("surgeon");
    expect(parsed.rate).toBe(4500);
  });

  it("rejects a specialization on an Administrator", () => {
    const result = createEmployeeSchema.safeParse({
      fullName: "Admin",
      role: ROLES.ADMINISTRATOR,
      specialization: "dentist",
    });
    expect(result.success).toBe(false);
    expect(fieldsOf(result)).toEqual(["specialization"]);
  });

  it.each([
    ["decimal rate", { rate: 10.5 }, "rate"],
    ["negative rate", { rate: -1 }, "rate"],
    ["string rate", { rate: "10" }, "rate"],
    ["blank name", { fullName: "   " }, "fullName"],
    ["unknown role", { role: "PetOwner" }, "role"],
    ["unknown specialization", { specialization: "wizard" }, "specialization"],
    ["unknown key", { passwordHash: "x" }, ""],
    ["client-supplied id", { _id: "abc" }, ""],
  ])("rejects %s", (_name, patch, field) => {
    const result = createEmployeeSchema.safeParse({
      fullName: "Vet",
      role: ROLES.VETERINARIAN,
      ...patch,
    });
    expect(result.success).toBe(false);
    if (field) expect(fieldsOf(result)).toContain(field);
  });
});

describe("updateEmployeeSchema", () => {
  it("accepts a partial update and null to clear the specialization", () => {
    expect(updateEmployeeSchema.parse({ specialization: null })).toEqual({ specialization: null });
    expect(updateEmployeeSchema.parse({ active: false, rate: 100 })).toEqual({ active: false, rate: 100 });
  });

  it("rejects an empty body, a role change and unknown keys", () => {
    expect(updateEmployeeSchema.safeParse({}).success).toBe(false);
    expect(updateEmployeeSchema.safeParse({ role: ROLES.ADMINISTRATOR }).success).toBe(false);
    expect(updateEmployeeSchema.safeParse({ id: "x", rate: 1 }).success).toBe(false);
  });

  it("rejects a decimal rate", () => {
    expect(updateEmployeeSchema.safeParse({ rate: 1.5 }).success).toBe(false);
  });
});

describe("listEmployeesQuerySchema", () => {
  it("parses filters and pagination from a query string", () => {
    expect(listEmployeesQuerySchema.parse({ role: "Veterinarian", active: "true", page: "2" })).toEqual({
      role: ROLES.VETERINARIAN,
      active: true,
      page: 2,
      pageSize: 20,
    });
    expect(listEmployeesQuerySchema.parse({ active: "false" }).active).toBe(false);
  });

  it("rejects invalid filters and unknown keys", () => {
    expect(listEmployeesQuerySchema.safeParse({ active: "yes" }).success).toBe(false);
    expect(listEmployeesQuerySchema.safeParse({ role: "PetOwner" }).success).toBe(false);
    expect(listEmployeesQuerySchema.safeParse({ q: "x" }).success).toBe(false);
  });
});
