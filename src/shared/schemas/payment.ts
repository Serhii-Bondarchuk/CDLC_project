import { z } from "zod";
import { paginationQuerySchema } from "@/shared/pagination";
import { requiredReasonSchema } from "./transition";

export const PAYMENT_KINDS = ["payment", "refund"] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

export const PAYMENT_METHODS = ["cash", "card", "transfer"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Lifecycle of a `Payment` document: `pending` until the atomic `paidAmount` change succeeded (server-owned). */
export const PAYMENT_STATES = ["pending", "applied"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

/** A recorded `paidAt` may run this far ahead of the server clock (clock skew of the client). */
export const PAID_AT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

const DATE_TIME_MESSAGE = "Enter a valid date and time, for example 2026-05-01T09:30:00Z";
const dateTime = z.iso.datetime({ offset: true });

/** Positive whole number of minor units (TASK § 3: `amount` > 0). Zod's `int()` also refuses unsafe integers. */
const amount = z
  .number({ error: "Amount must be a number" })
  .int("Amount must be a whole number of minor units")
  .positive("Amount must be greater than 0");

const method = z.enum(PAYMENT_METHODS, { error: "Must be cash, card or transfer" });

/** An ISO date-time with `Z` or an offset, stored as a UTC `Date`; not (noticeably) in the future. */
const paidAt = z
  .string({ error: DATE_TIME_MESSAGE })
  .trim()
  .refine((value) => dateTime.safeParse(value).success, DATE_TIME_MESSAGE)
  .transform((value) => new Date(value))
  .refine((date) => date.getTime() <= Date.now() + PAID_AT_FUTURE_TOLERANCE_MS, "The payment date cannot be in the future");

/**
 * `POST /api/appointments/:id/payments`. Strict: `kind`, `appointmentId`, `recordedBy`, `state`,
 * `paidAmount`, `balanceDue` are server-owned, so a client that sends one gets a 400. `paidAt` defaults to now.
 */
export const paymentSchema = z.strictObject({
  amount,
  method,
  paidAt: paidAt.optional(),
});

/**
 * `POST /api/appointments/:id/refunds`. The `reason` is structurally required (blank is a 400); it uses
 * `requiredReasonSchema`, the same limit as transition reasons (an assumption: TASK is silent).
 */
export const refundSchema = z.strictObject({
  amount,
  method,
  reason: requiredReasonSchema,
});

/** `GET /api/appointments/:id/payments`: payments and refunds, oldest first, paginated like every list. */
export const listPaymentsQuerySchema = paginationQuerySchema;

export type PaymentInput = z.output<typeof paymentSchema>;
export type RefundInput = z.output<typeof refundSchema>;
export type ListPaymentsQuery = z.output<typeof listPaymentsQuerySchema>;
