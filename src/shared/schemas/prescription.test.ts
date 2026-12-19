import { describe, expect, it } from "vitest";
import {
  createPrescriptionSchema,
  listPrescriptionsQuerySchema,
  MAX_COURSE_DURATION_DAYS,
  MAX_DOSAGE_LENGTH,
  MAX_FREQUENCY_LENGTH,
  updatePrescriptionSchema,
} from "./prescription";

const MED = "64b7f0c2a1b2c3d4e5f60718";
const valid = { medicationId: MED, dosage: "1 tablet", frequency: "twice a day", courseDurationDays: 7 };

const failingFields = (error: { issues: { path: PropertyKey[] }[] }) =>
  [...new Set(error.issues.map((issue) => String(issue.path[0])))].sort();

describe("createPrescriptionSchema", () => {
  it("accepts a complete prescription and trims the text", () => {
    expect(createPrescriptionSchema.parse(valid)).toEqual(valid);
    expect(createPrescriptionSchema.parse({ ...valid, dosage: "  5 ml ", frequency: " daily " })).toMatchObject({
      dosage: "5 ml",
      frequency: "daily",
    });
  });

  it.each(["medicationId", "dosage", "frequency", "courseDurationDays"])("requires %s", (field) => {
    const rest = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== field));
    const result = createPrescriptionSchema.safeParse(rest);
    expect(result.success).toBe(false);
    expect(result.error && failingFields(result.error)).toEqual([field]);
  });

  it.each([0, -1, -30, 1.5, "7", null, MAX_COURSE_DURATION_DAYS + 1, Number.NaN])(
    "rejects courseDurationDays %j",
    (courseDurationDays) => {
      const result = createPrescriptionSchema.safeParse({ ...valid, courseDurationDays });
      expect(result.success).toBe(false);
      expect(result.error && failingFields(result.error)).toEqual(["courseDurationDays"]);
    },
  );

  it("accepts the course duration boundaries 1 and the maximum", () => {
    expect(createPrescriptionSchema.safeParse({ ...valid, courseDurationDays: 1 }).success).toBe(true);
    expect(createPrescriptionSchema.safeParse({ ...valid, courseDurationDays: MAX_COURSE_DURATION_DAYS }).success).toBe(true);
  });

  it.each([
    ["dosage", "", "blank"],
    ["dosage", "   ", "whitespace"],
    ["dosage", "x".repeat(MAX_DOSAGE_LENGTH + 1), "too long"],
    ["frequency", "", "blank"],
    ["frequency", "   ", "whitespace"],
    ["frequency", "x".repeat(MAX_FREQUENCY_LENGTH + 1), "too long"],
    ["dosage", 5, "not text"],
  ] as [string, unknown, string][])("rejects %s that is %s", (field, value) => {
    const result = createPrescriptionSchema.safeParse({ ...valid, [field]: value });
    expect(result.success).toBe(false);
    expect(result.error && failingFields(result.error)).toEqual([field]);
  });

  it("rejects a malformed medication id", () => {
    for (const medicationId of ["", "abc", "64b7f0c2a1b2c3d4e5f6071", 5]) {
      expect(createPrescriptionSchema.safeParse({ ...valid, medicationId }).success).toBe(false);
    }
  });

  it.each(["appointmentId", "prescribedBy", "id", "createdAt"])("rejects the server-owned field %s", (field) => {
    const result = createPrescriptionSchema.safeParse({ ...valid, [field]: MED });
    expect(result.success).toBe(false);
    expect((result.error?.issues[0] as { code: string }).code).toBe("unrecognized_keys");
  });
});

describe("updatePrescriptionSchema", () => {
  it("accepts any single field and several together", () => {
    expect(updatePrescriptionSchema.parse({ dosage: "2 tablets" })).toEqual({ dosage: "2 tablets" });
    expect(updatePrescriptionSchema.parse({ courseDurationDays: 3, frequency: "daily" })).toEqual({
      courseDurationDays: 3,
      frequency: "daily",
    });
    expect(updatePrescriptionSchema.parse({ medicationId: MED })).toEqual({ medicationId: MED });
  });

  it("needs at least one field", () => {
    expect(updatePrescriptionSchema.safeParse({}).success).toBe(false);
  });

  it("cannot clear a field", () => {
    for (const body of [{ dosage: null }, { dosage: "" }, { frequency: "  " }, { courseDurationDays: null }]) {
      expect(updatePrescriptionSchema.safeParse(body).success).toBe(false);
    }
  });

  it.each([0, -1, 1.5, MAX_COURSE_DURATION_DAYS + 1])("rejects courseDurationDays %j", (courseDurationDays) => {
    expect(updatePrescriptionSchema.safeParse({ courseDurationDays }).success).toBe(false);
  });

  it("rejects server-owned and unknown keys", () => {
    expect(updatePrescriptionSchema.safeParse({ dosage: "1", appointmentId: MED }).success).toBe(false);
    expect(updatePrescriptionSchema.safeParse({ dosage: "1", prescribedBy: MED }).success).toBe(false);
  });
});

describe("listPrescriptionsQuerySchema", () => {
  it("uses the shared pagination defaults", () => {
    expect(listPrescriptionsQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(listPrescriptionsQuerySchema.safeParse({ status: "x" }).success).toBe(false);
  });
});
