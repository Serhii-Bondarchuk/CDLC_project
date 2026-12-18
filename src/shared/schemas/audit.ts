import { z } from "zod";
import { paginationQuerySchema } from "@/shared/pagination";

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, "Must be a valid id");

const DATE_MESSAGE = "Must be a date (YYYY-MM-DD) or an ISO date-time with offset";

const dateOnly = z.iso.date();
const dateTime = z.iso.datetime({ offset: true });

/**
 * A date-only value covers its whole UTC day: it is the start of the day for `from` and the end of
 * the day for `to`. A date-time is taken exactly. The result is a UTC `Date`.
 */
function boundary(edge: "start" | "end") {
  return z.string().transform((value, ctx): Date => {
    if (dateOnly.safeParse(value).success) {
      return new Date(`${value}T${edge === "start" ? "00:00:00.000" : "23:59:59.999"}Z`);
    }
    if (dateTime.safeParse(value).success) return new Date(value);
    ctx.addIssue({ code: "custom", message: DATE_MESSAGE });
    return z.NEVER;
  });
}

/** `GET /api/audit-log` filters (BE-5). Strict: an unknown query key is a 400. */
export const listAuditLogQuerySchema = paginationQuerySchema
  .extend({
    entityType: z.string().trim().min(1).max(50).optional(),
    entityId: objectId.optional(),
    actorId: objectId.optional(),
    from: boundary("start").optional(),
    to: boundary("end").optional(),
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    message: "from must not be after to",
    path: ["from"],
  });

export type ListAuditLogQuery = z.output<typeof listAuditLogQuerySchema>;
