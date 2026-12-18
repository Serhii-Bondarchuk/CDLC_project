import { z } from "zod";
import { STATUSES } from "@/shared/appointment-status";
import { paginationQuerySchema } from "@/shared/pagination";

const objectId = z.string({ error: "Must be a valid id" }).regex(/^[0-9a-fA-F]{24}$/, "Must be a valid id");

export const MAX_COMPLAINT_LENGTH = 2000;

const DATE_TIME_MESSAGE = "Enter a valid date and time, for example 2026-05-01T09:30:00Z";
const FILTER_DATE_MESSAGE = "Must be a date (YYYY-MM-DD) or an ISO date-time with offset";

const dateOnly = z.iso.date();
const dateTime = z.iso.datetime({ offset: true });

/** An ISO date-time with `Z` or an offset; stored as a UTC `Date`. A date alone is not enough for a booking. */
const scheduledAt = z
  .string({ error: DATE_TIME_MESSAGE })
  .trim()
  .refine((value) => dateTime.safeParse(value).success, DATE_TIME_MESSAGE)
  .transform((value) => new Date(value));

/** Free text; a blank value means "not given" and is omitted. */
const complaint = z
  .string({ error: "Complaint must be text" })
  .trim()
  .max(MAX_COMPLAINT_LENGTH, `Complaint must be at most ${MAX_COMPLAINT_LENGTH} characters`)
  .transform((value) => (value === "" ? undefined : value));

/**
 * `POST /api/appointments` (TASK § 3 Appointment, booking fields only). Strict: `ownerId` (taken from
 * the pet), `status`, `total`, `paidAmount`, `version`, `lineItems` ... are server-owned and a client
 * that sends one gets a 400. `doctorId` is optional at booking (rule 13).
 */
export const createAppointmentSchema = z.strictObject({
  scheduledAt,
  petId: objectId,
  doctorId: objectId.optional(),
  complaint: complaint.optional(),
});

/**
 * A date alone covers its whole UTC day: the start of the day for `from`, the end of the day for `to`.
 * A date-time is taken exactly. Both bounds are inclusive.
 */
function boundary(edge: "start" | "end") {
  return z.string().transform((value, ctx): Date => {
    if (dateOnly.safeParse(value).success) {
      return new Date(`${value}T${edge === "start" ? "00:00:00.000" : "23:59:59.999"}Z`);
    }
    if (dateTime.safeParse(value).success) return new Date(value);
    ctx.addIssue({ code: "custom", message: FILTER_DATE_MESSAGE });
    return z.NEVER;
  });
}

/** `GET /api/appointments` filters (UI-3); strict, so an unknown query key is a 400. */
export const listAppointmentsQuerySchema = paginationQuerySchema
  .extend({
    from: boundary("start").optional(),
    to: boundary("end").optional(),
    doctorId: objectId.optional(),
    petId: objectId.optional(),
    status: z.enum(STATUSES, { error: "Must be a valid appointment status" }).optional(),
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    message: "from must not be after to",
    path: ["from"],
  });

export type CreateAppointmentInput = z.output<typeof createAppointmentSchema>;
export type ListAppointmentsQuery = z.output<typeof listAppointmentsQuerySchema>;
