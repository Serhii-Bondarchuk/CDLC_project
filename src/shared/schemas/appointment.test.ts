import { describe, expect, it } from "vitest";
import {
  createAppointmentSchema,
  listAppointmentsQuerySchema,
  patchAppointmentSchema,
  patchBookingSchema,
  patchClinicalSchema,
} from "./appointment";

const PET = "64b7f0c2a1b2c3d4e5f60718";
const DOCTOR = "64b7f0c2a1b2c3d4e5f60719";

const failingFields = (error: { issues: { path: PropertyKey[] }[] }) =>
  [...new Set(error.issues.map((issue) => String(issue.path[0])))].sort();

describe("createAppointmentSchema", () => {
  it("accepts a booking with and without a doctor, and stores the time as a UTC Date", () => {
    const withDoctor = createAppointmentSchema.parse({
      scheduledAt: "2026-05-01T09:30:00+02:00",
      petId: PET,
      doctorId: DOCTOR,
      complaint: "  limping  ",
    });
    expect(withDoctor.scheduledAt.toISOString()).toBe("2026-05-01T07:30:00.000Z");
    expect(withDoctor.complaint).toBe("limping");
    expect(withDoctor.doctorId).toBe(DOCTOR);

    const bare = createAppointmentSchema.parse({ scheduledAt: "2026-05-01T09:30:00Z", petId: PET });
    expect(bare.doctorId).toBeUndefined();
    expect(bare.complaint).toBeUndefined();
  });

  it("treats a blank complaint as not given", () => {
    expect(createAppointmentSchema.parse({ scheduledAt: "2026-05-01T09:30:00Z", petId: PET, complaint: "   " }).complaint).toBeUndefined();
  });

  it("rejects every server-owned field the client might send", () => {
    for (const key of ["ownerId", "status", "total", "paidAmount", "version", "lineItems", "responsibleAdminId", "auditOutbox"]) {
      const result = createAppointmentSchema.safeParse({ scheduledAt: "2026-05-01T09:30:00Z", petId: PET, [key]: 1 });
      expect(result.success, key).toBe(false);
    }
  });

  it("names the failing fields", () => {
    const result = createAppointmentSchema.safeParse({ scheduledAt: "2026-05-01", petId: "nope", doctorId: "x" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(failingFields(result.error)).toEqual(["doctorId", "petId", "scheduledAt"]);
    }
  });

  it("requires scheduledAt and petId", () => {
    const result = createAppointmentSchema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) expect(failingFields(result.error)).toEqual(["petId", "scheduledAt"]);
  });
});

describe("listAppointmentsQuerySchema", () => {
  it("defaults the pagination and accepts no filter", () => {
    expect(listAppointmentsQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
  });

  it("turns a date-only from/to into the whole UTC day", () => {
    const query = listAppointmentsQuerySchema.parse({ from: "2026-05-01", to: "2026-05-02" });
    expect(query.from?.toISOString()).toBe("2026-05-01T00:00:00.000Z");
    expect(query.to?.toISOString()).toBe("2026-05-02T23:59:59.999Z");
  });

  it("takes a date-time exactly and accepts every status", () => {
    const query = listAppointmentsQuerySchema.parse({ from: "2026-05-01T10:00:00Z", status: "OnHold", doctorId: DOCTOR, petId: PET });
    expect(query.from?.toISOString()).toBe("2026-05-01T10:00:00.000Z");
    expect(query.status).toBe("OnHold");
  });

  it("rejects an unknown status, a bad date, from after to, and an unknown key", () => {
    expect(listAppointmentsQuerySchema.safeParse({ status: "Open" }).success).toBe(false);
    expect(listAppointmentsQuerySchema.safeParse({ from: "yesterday" }).success).toBe(false);
    expect(listAppointmentsQuerySchema.safeParse({ from: "2026-05-03", to: "2026-05-01" }).success).toBe(false);
    expect(listAppointmentsQuerySchema.safeParse({ ownerId: PET }).success).toBe(false);
  });
});

describe("patch schemas", () => {
  it("parses booking fields; scheduledAt becomes a UTC Date, doctorId stays an id", () => {
    const parsed = patchBookingSchema.parse({ scheduledAt: "2026-05-01T09:30:00+02:00", doctorId: DOCTOR, complaint: "  cough " });
    expect(parsed.scheduledAt?.toISOString()).toBe("2026-05-01T07:30:00.000Z");
    expect(parsed.doctorId).toBe(DOCTOR);
    expect(parsed.complaint).toBe("cough");
  });

  it("turns blank and null text into null (clear), never into an empty string", () => {
    expect(patchBookingSchema.parse({ complaint: "   " }).complaint).toBeNull();
    expect(patchBookingSchema.parse({ complaint: null }).complaint).toBeNull();
    const clinical = patchClinicalSchema.parse({ anamnesis: "", diagnosis: null, examinationNotes: " rash " });
    expect(clinical).toEqual({ anamnesis: null, diagnosis: null, examinationNotes: "rash" });
  });

  it("cannot clear or blank the doctor and refuses a bad id, a date without time and a non-positive weight", () => {
    expect(patchBookingSchema.safeParse({ doctorId: null }).success).toBe(false);
    expect(patchBookingSchema.safeParse({ doctorId: "" }).success).toBe(false);
    expect(patchBookingSchema.safeParse({ doctorId: "x" }).success).toBe(false);
    expect(patchBookingSchema.safeParse({ scheduledAt: "2026-05-01" }).success).toBe(false);
    for (const weightKg of [0, -1, "5", null, Number.NaN]) {
      expect(patchClinicalSchema.safeParse({ weightKg }).success, String(weightKg)).toBe(false);
    }
    expect(patchClinicalSchema.parse({ weightKg: 12.5 }).weightKg).toBe(12.5);
  });

  it("requires at least one field", () => {
    expect(patchBookingSchema.safeParse({}).success).toBe(false);
    expect(patchClinicalSchema.safeParse({}).success).toBe(false);
    expect(patchAppointmentSchema.safeParse({}).success).toBe(false);
  });

  it("rejects every server-owned field and, per part, the other part's fields", () => {
    for (const key of ["ownerId", "petId", "status", "total", "paidAmount", "version", "lineItems", "responsibleAdminId", "auditOutbox", "cancellationReason"]) {
      expect(patchAppointmentSchema.safeParse({ complaint: "x", [key]: 1 }).success, key).toBe(false);
    }
    expect(patchBookingSchema.safeParse({ diagnosis: "x" }).success).toBe(false);
    expect(patchClinicalSchema.safeParse({ complaint: "x" }).success).toBe(false);
  });

  it("the combined schema accepts booking and clinical fields together (the service decides who may send which)", () => {
    const parsed = patchAppointmentSchema.parse({ complaint: "x", diagnosis: "y", weightKg: 3 });
    expect(parsed).toEqual({ complaint: "x", diagnosis: "y", weightKg: 3 });
  });

  it("limits the length of clinical text", () => {
    expect(patchClinicalSchema.safeParse({ diagnosis: "a".repeat(10000) }).success).toBe(true);
    expect(patchClinicalSchema.safeParse({ diagnosis: "a".repeat(10001) }).success).toBe(false);
  });
});
