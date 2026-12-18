import { describe, expect, it } from "vitest";
import { createMedicationSchema, listMedicationsQuerySchema, updateMedicationSchema } from "./medication";
import { createServiceSchema, listServicesQuerySchema, updateServiceSchema } from "./service";

const fieldsOf = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join(".")) ?? [];

const service = { code: "EXAM-1", name: "General exam", category: "examination", durationMinutes: 30, price: 4500 };
const medication = { sku: "AMX-250", name: "Amoxicillin", dosageForm: "tablet", purchasePrice: 300, salePrice: 550 };

describe("createServiceSchema", () => {
  it("trims, defaults active to true and keeps minor-unit prices", () => {
    expect(createServiceSchema.parse({ ...service, code: "  EXAM-1 " })).toEqual({ ...service, active: true });
  });

  it("rejects a non-integer or negative price", () => {
    expect(fieldsOf(createServiceSchema.safeParse({ ...service, price: 12.5 }))).toEqual(["price"]);
    expect(fieldsOf(createServiceSchema.safeParse({ ...service, price: -1 }))).toEqual(["price"]);
    expect(fieldsOf(createServiceSchema.safeParse({ ...service, price: "12" }))).toEqual(["price"]);
  });

  it("rejects an unknown category, a blank code and unknown keys", () => {
    expect(fieldsOf(createServiceSchema.safeParse({ ...service, category: "dental" }))).toEqual(["category"]);
    expect(fieldsOf(createServiceSchema.safeParse({ ...service, code: "  " }))).toEqual(["code"]);
    expect(createServiceSchema.safeParse({ ...service, total: 1 }).success).toBe(false);
  });

  it("rejects a duration that is not a whole number of minutes in range", () => {
    expect(fieldsOf(createServiceSchema.safeParse({ ...service, durationMinutes: 0 }))).toEqual(["durationMinutes"]);
    expect(fieldsOf(createServiceSchema.safeParse({ ...service, durationMinutes: 1.5 }))).toEqual(["durationMinutes"]);
    expect(fieldsOf(createServiceSchema.safeParse({ ...service, durationMinutes: 1441 }))).toEqual(["durationMinutes"]);
  });
});

describe("updateServiceSchema", () => {
  it("needs at least one field and is strict", () => {
    expect(updateServiceSchema.safeParse({}).success).toBe(false);
    expect(updateServiceSchema.safeParse({ price: 100 }).success).toBe(true);
    expect(updateServiceSchema.safeParse({ price: 100, extra: 1 }).success).toBe(false);
  });
});

describe("listServicesQuerySchema", () => {
  it("applies pagination defaults and coerces the flags", () => {
    expect(listServicesQuerySchema.parse({ active: "true", category: "vaccination", q: " rab " })).toEqual({
      page: 1,
      pageSize: 20,
      active: true,
      category: "vaccination",
      q: "rab",
    });
  });

  it("rejects bad filters and unknown keys", () => {
    expect(listServicesQuerySchema.safeParse({ active: "yes" }).success).toBe(false);
    expect(listServicesQuerySchema.safeParse({ category: "x" }).success).toBe(false);
    expect(listServicesQuerySchema.safeParse({ q: "   " }).success).toBe(false);
    expect(listServicesQuerySchema.safeParse({ foo: "1" }).success).toBe(false);
  });
});

describe("createMedicationSchema", () => {
  it("accepts a valid medication and defaults active", () => {
    expect(createMedicationSchema.parse(medication)).toEqual({ ...medication, active: true });
  });

  it("rejects non-integer prices on both price fields", () => {
    expect(fieldsOf(createMedicationSchema.safeParse({ ...medication, salePrice: 5.5 }))).toEqual(["salePrice"]);
    expect(fieldsOf(createMedicationSchema.safeParse({ ...medication, purchasePrice: -1 }))).toEqual([
      "purchasePrice",
    ]);
  });

  it("rejects a missing dosage form and unknown keys", () => {
    const withoutForm: Partial<typeof medication> = { ...medication };
    delete withoutForm.dosageForm;
    expect(fieldsOf(createMedicationSchema.safeParse(withoutForm))).toEqual(["dosageForm"]);
    expect(createMedicationSchema.safeParse({ ...medication, unitPrice: 1 }).success).toBe(false);
  });
});

describe("updateMedicationSchema and list query", () => {
  it("needs at least one field", () => {
    expect(updateMedicationSchema.safeParse({}).success).toBe(false);
    expect(updateMedicationSchema.safeParse({ active: false }).success).toBe(true);
  });

  it("parses the list filters", () => {
    expect(listMedicationsQuerySchema.parse({ active: "false", q: "amox" })).toMatchObject({
      active: false,
      q: "amox",
    });
    expect(listMedicationsQuerySchema.safeParse({ category: "x" }).success).toBe(false);
  });
});
