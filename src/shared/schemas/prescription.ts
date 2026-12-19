import { z } from "zod";
import { paginationQuerySchema } from "@/shared/pagination";

const objectId = z.string({ error: "Must be a valid id" }).regex(/^[0-9a-fA-F]{24}$/, "Must be a valid id");

/** Upper bounds of the free-text fields (assumptions: TASK § 3 only names the fields). */
export const MAX_DOSAGE_LENGTH = 200;
export const MAX_FREQUENCY_LENGTH = 200;
/** One year; a longer course is written as a new prescription (assumption). */
export const MAX_COURSE_DURATION_DAYS = 365;

function requiredText(label: string, max: number) {
  return z
    .string({ error: `${label} must be text` })
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);
}

const dosage = requiredText("Dosage", MAX_DOSAGE_LENGTH);
const frequency = requiredText("Frequency", MAX_FREQUENCY_LENGTH);

const courseDurationDays = z
  .number({ error: "Course duration must be a number of days" })
  .int("Course duration must be a whole number of days")
  .min(1, "Course duration must be at least 1 day")
  .max(MAX_COURSE_DURATION_DAYS, `Course duration must be at most ${MAX_COURSE_DURATION_DAYS} days`);

/**
 * `POST /api/appointments/:id/prescriptions` (assigned Veterinarian). Strict: `appointmentId`,
 * `prescribedBy`, `id` ... are server-owned, so a client that sends one gets a 400.
 */
export const createPrescriptionSchema = z.strictObject({
  medicationId: objectId,
  dosage,
  frequency,
  courseDurationDays,
});

/** `PATCH .../prescriptions/:rxId`: any of the four fields; none can be cleared. */
export const updatePrescriptionSchema = z
  .strictObject({
    medicationId: objectId.optional(),
    dosage: dosage.optional(),
    frequency: frequency.optional(),
    courseDurationDays: courseDurationDays.optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: "Provide at least one field to change",
  });

/** `GET /api/appointments/:id/prescriptions`: paginated like every list, oldest first. */
export const listPrescriptionsQuerySchema = paginationQuerySchema;

export type CreatePrescriptionInput = z.output<typeof createPrescriptionSchema>;
export type UpdatePrescriptionInput = z.output<typeof updatePrescriptionSchema>;
export type ListPrescriptionsQuery = z.output<typeof listPrescriptionsQuerySchema>;
