import { z } from "zod";
import { STATUSES } from "@/shared/appointment-status";

export const MAX_REASON_LENGTH = 2000;

/**
 * `POST /api/appointments/:id/transitions`. `reason` is only type-checked here: whether a blank reason
 * is acceptable depends on the edge (rollbacks and cancellations need one, other edges ignore it), and
 * that is decided by the state machine after the 404 (TASK § 5.4 step 6), never by this schema.
 */
export const transitionSchema = z.strictObject({
  to: z.enum(STATUSES, { error: "Must be an appointment status" }),
  reason: z
    .string({ error: "Reason must be text" })
    .max(MAX_REASON_LENGTH, `Reason must be at most ${MAX_REASON_LENGTH} characters`)
    .optional(),
});

export type TransitionInput = z.output<typeof transitionSchema>;

/**
 * A reason that must be there: trimmed, not blank, at most `MAX_REASON_LENGTH` characters. For forms and
 * payloads where the reason is structurally required (the refund, the reason dialog), unlike
 * `transitionSchema`, which leaves the blank check to the state machine.
 */
export const requiredReasonSchema = z
  .string({ error: "A reason is required" })
  .trim()
  .min(1, "A reason is required")
  .max(MAX_REASON_LENGTH, `Reason must be at most ${MAX_REASON_LENGTH} characters`);
