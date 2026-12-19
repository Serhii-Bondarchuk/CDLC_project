import { commitAudited, newAuditEntry } from "@/server/audit/outbox";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan } from "@/server/auth/policy";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/http/errors";
import { Appointment } from "@/server/models/appointment";
import type { AppointmentRecord, AppointmentView } from "@/server/services/appointment-view";
import { flushAfterWrite, getForActor, viewOf } from "@/server/services/appointment-service";
import { STATUS, type AppointmentStatus } from "@/shared/appointment-status";
import { evaluate, type TransitionFailure } from "./evaluate";
import type { AppointmentSnapshot } from "./guards";

/**
 * BE-2: one status change = ONE `findOneAndUpdate` on `{ _id, status: from, version }` that sets the new
 * status (and `cancellationReason` for T8/T9), bumps `version` and `$push`es the audit entry into the
 * embedded outbox (`commitAudited`). After that write the status and its audit record exist together;
 * the projection into `AuditLog` is idempotent and runs afterwards (`flushAfterWrite`, the lazy flush
 * of `GET /api/audit-log`, start-up recovery). There is no revert or compensation path: a failure
 * after the commit leaves the entry in the outbox, never a status without a record.
 *
 * Order (TASK § 5.4): role-level 403 (Pet Owner) -> scoped fetch 404 (missing, or an unassigned
 * Veterinarian) -> `evaluate`: no edge 409, role 403, blank reason 400, data guard 409 -> compare-and-set
 * miss 409. Every committed write of an appointment bumps `version` (booking, clinical, doctor, line
 * items, transitions), so a miss can come from an unrelated concurrent edit: the service re-reads,
 * re-evaluates and tries once more (the loser of two parallel identical transitions then finds no edge
 * and answers 409), then answers 409 "concurrent update".
 */

const RETRY_MESSAGE = "The appointment was changed by someone else; reload and try again";

/** What the pure state machine reads from a stored appointment. */
export function snapshotOf(doc: AppointmentRecord): AppointmentSnapshot {
  return {
    status: doc.status as AppointmentStatus,
    doctorId: doc.doctorId ? String(doc.doctorId) : null,
    diagnosis: doc.diagnosis ?? null,
    total: doc.total,
    paidAmount: doc.paidAmount,
  };
}

/** Maps an `evaluate` failure to the TASK § 5.4 status: 409 no edge / guard, 403 role, 400 reason. */
function toError(failure: TransitionFailure): Error {
  if (failure.httpStatus === 403) return new ForbiddenError(failure.message);
  if (failure.httpStatus === 400) return new ValidationError({ reason: [failure.message] }, failure.message);
  return new ConflictError(failure.message);
}

/** `POST /api/appointments/:id/transitions`: returns the updated appointment view for the actor's role. */
export async function transitionAppointment(
  actor: Actor,
  id: string,
  to: AppointmentStatus,
  reason?: string | null,
): Promise<AppointmentView> {
  assertRoleCan(actor, "transition:post");
  let doc = await getForActor(actor, id);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const snapshot = snapshotOf(doc);
    const result = evaluate(snapshot, to, actor, reason);
    if (!result.ok) throw toError(result.failure);

    const { edge } = result;
    const updated = await commitAudited({
      model: Appointment,
      filter: { _id: id, status: edge.from, version: doc.version },
      update: {
        $set: { status: edge.to, ...(edge.to === STATUS.CANCELLED ? { cancellationReason: result.reason } : {}) },
        $inc: { version: 1 },
      },
      entries: [
        newAuditEntry({
          entityType: "Appointment",
          entityId: id,
          action: "status.changed",
          field: "status",
          from: edge.from,
          to: edge.to,
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
          actor,
        }),
      ],
    });
    if (updated) {
      await flushAfterWrite(id);
      return viewOf(actor, updated.toObject() as unknown as AppointmentRecord);
    }
    doc = await getForActor(actor, id); // lost the compare-and-set: re-read and re-evaluate once
  }
  throw new ConflictError(RETRY_MESSAGE);
}
