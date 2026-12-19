import { Types } from "mongoose";
import { auditFault } from "@/server/audit/fault";
import { commitAudited, newAuditEntry } from "@/server/audit/outbox";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan, type Permission } from "@/server/auth/policy";
import { connectDb } from "@/server/db/connect";
import { ConflictError } from "@/server/http/errors";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import { Employee } from "@/server/models/employee";
import { Payment } from "@/server/models/payment";
import { PAYABLE } from "@/shared/appointment-status";
import { paginated, type Paginated } from "@/shared/pagination";
import type { ListPaymentsQuery, PaymentInput, PaymentKind, PaymentMethod, RefundInput } from "@/shared/schemas/payment";
import type { AppointmentRecord, AppointmentView } from "./appointment-view";
import { balanceDue } from "./appointment-view";
import { flushAfterWrite, getForActor, viewOf } from "./appointment-service";
import { toPaymentView, type PaymentRecord, type PaymentView } from "./payment-view";

/**
 * Payments and refunds (TASK § 4.4 rules 8, 9, 14, BE-1, BE-5). The design, without transactions:
 *
 * 1. insert the `Payment` as `pending` (invisible in lists, not counted anywhere);
 * 2. ONE `findOneAndUpdate` on the appointment through `commitAudited`: it changes `paidAmount`, bumps
 *    `version` and `$push`es the audit entry `pay:<paymentId>` into the outbox. Its filter holds
 *    `status: PAYABLE`, the bound (`paidAmount + amount <= total`, or `paidAmount >= amount` for a refund)
 *    and the `paidAmount` that was read, so `from` and `to` of the entry are exact and a concurrent
 *    payment makes this one re-read and retry, never overshoot;
 * 3. flip the `Payment` to `applied` (native collection: the model refuses updates), then flush the outbox.
 *
 * `paidAmount` can therefore never exceed what existing `Payment` documents back (rule 14.1): a crash after
 * step 1 leaves a pending document and an unchanged `paidAmount`; a crash after step 2 leaves a pending
 * document whose entry exists. `reconcilePending` resolves both: it marks the second applied and deletes
 * the first. There is no "write, then compensate" step; the only deletion is of a document that no
 * committed change refers to.
 *
 * Order (TASK § 5.4): role-level 403 (handler and here) -> body 400 (a refund's blank reason is structural)
 * -> scoped fetch 404 (an unassigned Veterinarian, another owner's appointment, an unknown id) -> 409
 * (status, bound). Only the Administrator records; a Veterinarian or Pet Owner reads what they can see.
 */

const RETRY_MESSAGE = "The appointment was changed by someone else; reload and try again";
/** Each lost compare-and-set means another payment or refund committed, so N parallel requests need at most N attempts. */
const MAX_APPLY_ATTEMPTS = 8;

/**
 * A `pending` document is deleted only when it is older than this (an in-flight request must not have
 * its document taken away between its insert and its apply). Marking applied needs no grace period:
 * the entry exists, so the apply committed. Configurable per call.
 */
export const PENDING_GRACE_MS = 60_000;

const PENDING = "pending" as const;
const APPLIED = "applied" as const;

const entryIdOf = (paymentId: unknown) => `pay:${String(paymentId)}`;

/** The 409 text of a payment or refund that the appointment cannot take now, or `null`. Plain, no internals. */
function rejectionOf(doc: AppointmentRecord, kind: PaymentKind, amount: number): string | null {
  if (doc.status !== PAYABLE) {
    return kind === "payment"
      ? `Payments can be recorded only while the appointment is in status ${PAYABLE}`
      : `Refunds can be recorded only while the appointment is in status ${PAYABLE}`;
  }
  if (kind === "payment" && amount > balanceDue(doc)) return "The payment is larger than the balance due";
  if (kind === "refund" && amount > doc.paidAmount) return "The refund is larger than the amount paid";
  return null;
}

function logError(event: string, paymentId: unknown, error: unknown): void {
  console.error(
    JSON.stringify({
      level: "error",
      event,
      paymentId: String(paymentId),
      name: error instanceof Error ? error.name : typeof error,
    }),
  );
}

/** Deletes a `pending` document that no committed change refers to. Never touches an applied one. */
async function dropPending(paymentId: Types.ObjectId): Promise<void> {
  try {
    await Payment.collection.deleteOne({ _id: paymentId, state: PENDING });
  } catch (error) {
    logError("payment_pending_delete_failed", paymentId, error); // `reconcilePending` removes it later
  }
}

/** Flips `pending` to `applied`. Idempotent; false when it was not pending (already applied or gone). */
async function markApplied(paymentId: Types.ObjectId): Promise<boolean> {
  const result = await Payment.collection.updateOne({ _id: paymentId, state: PENDING }, { $set: { state: APPLIED } });
  return result.modifiedCount === 1;
}

interface Movement {
  kind: PaymentKind;
  amount: number;
  method: PaymentMethod;
  paidAt: Date;
  reason?: string;
}

export interface PaymentOutcome {
  payment: PaymentView;
  /** The updated appointment in the caller's view (`paidAmount`, `balanceDue`, `allowedTransitions`, `permissions`). */
  appointment: AppointmentView;
  paidAmount: number;
  balanceDue: number;
}

async function post(actor: Actor, id: string, permission: Permission, movement: Movement): Promise<PaymentOutcome> {
  assertRoleCan(actor, permission);
  let doc = await getForActor(actor, id);
  if (!actor.employeeId) throw new Error("An Administrator session always carries an employeeId");

  const { kind, amount } = movement;
  const early = rejectionOf(doc, kind, amount);
  if (early) throw new ConflictError(early);

  const created = await Payment.create({
    appointmentId: id,
    kind,
    amount,
    paidAt: movement.paidAt,
    method: movement.method,
    ...(movement.reason !== undefined ? { reason: movement.reason } : {}),
    recordedBy: actor.employeeId,
    state: PENDING,
  });
  const paymentId = created._id as Types.ObjectId;
  await auditFault("payment:afterInsert", { paymentId: String(paymentId) });

  for (let attempt = 0; attempt < MAX_APPLY_ATTEMPTS; attempt += 1) {
    const rejection = rejectionOf(doc, kind, amount);
    if (rejection) {
      await dropPending(paymentId);
      throw new ConflictError(rejection);
    }

    const before = doc.paidAmount;
    const after = kind === "payment" ? before + amount : before - amount;
    const updated = await commitAudited({
      model: Appointment,
      filter: {
        _id: id,
        status: PAYABLE,
        paidAmount: before,
        $expr: kind === "payment" ? { $lte: [{ $add: ["$paidAmount", amount] }, "$total"] } : { $gte: ["$paidAmount", amount] },
      },
      update: { $inc: { paidAmount: after - before, version: 1 } },
      entries: [
        newAuditEntry({
          entryId: entryIdOf(paymentId),
          entityType: "Appointment",
          entityId: id,
          action: kind === "payment" ? "payment.recorded" : "refund.recorded",
          field: "paidAmount",
          from: before,
          to: after,
          ...(movement.reason !== undefined ? { reason: movement.reason } : {}),
          actor,
        }),
      ],
    });

    if (updated) {
      await auditFault("payment:afterApply", { paymentId: String(paymentId) });
      try {
        await markApplied(paymentId);
      } catch (error) {
        // The change is committed: answering 500 would invite a second, double recording. Reconciliation fixes the flag.
        logError("payment_mark_applied_failed", paymentId, error);
      }
      await flushAfterWrite(id);

      const record = updated.toObject() as unknown as AppointmentRecord;
      return {
        payment: toPaymentView(actor, created.toObject() as unknown as PaymentRecord, await recorderName(actor)),
        appointment: await viewOf(actor, record),
        paidAmount: record.paidAmount,
        balanceDue: balanceDue(record),
      };
    }
    doc = await getForActor(actor, id); // lost the compare-and-set: re-read and re-evaluate
  }
  await dropPending(paymentId);
  throw new ConflictError(RETRY_MESSAGE);
}

async function recorderName(actor: Actor): Promise<string | undefined> {
  if (!actor.employeeId) return undefined;
  const employee = await Employee.findById(actor.employeeId, { fullName: 1 }).lean();
  return employee?.fullName;
}

/** `POST /api/appointments/:id/payments` (Administrator): records a payment in `PAYABLE`, never above `total`. */
export async function record(actor: Actor, id: string, input: PaymentInput): Promise<PaymentOutcome> {
  return post(actor, id, "payment:create", {
    kind: "payment",
    amount: input.amount,
    method: input.method,
    paidAt: input.paidAt ?? new Date(),
  });
}

/** `POST /api/appointments/:id/refunds` (Administrator): in `PAYABLE` only, never above `paidAmount`, with a reason. */
export async function refund(actor: Actor, id: string, input: RefundInput): Promise<PaymentOutcome> {
  return post(actor, id, "refund:create", {
    kind: "refund",
    amount: input.amount,
    method: input.method,
    paidAt: new Date(),
    reason: input.reason,
  });
}

export interface ReconcileOptions {
  /** Limit the work to one appointment; default: every pending document. */
  appointmentId?: string;
  /** Pending documents younger than this are not deleted (see `PENDING_GRACE_MS`). 0 in tests. */
  graceMs?: number;
  now?: Date;
}

export interface ReconcileResult {
  /** Pending documents whose audit entry exists: marked applied. */
  applied: number;
  /** Pending documents nothing refers to: deleted. */
  deleted: number;
}

/** True when the entry `pay:<id>` exists in the appointment's outbox or in `AuditLog` (outbox first: see below). */
async function entryExists(appointmentId: unknown, entryId: string): Promise<boolean> {
  // The outbox is read first: an entry is written to `AuditLog` before it is pulled from the outbox, so
  // "not in the outbox" followed by "in AuditLog" cannot miss an entry that moves between the two reads.
  const inOutbox = await Appointment.collection.findOne(
    { _id: appointmentId as Types.ObjectId, "auditOutbox.entryId": entryId },
    { projection: { _id: 1 } },
  );
  if (inOutbox) return true;
  return (await AuditLog.collection.findOne({ sourceEntryId: entryId }, { projection: { _id: 1 } })) !== null;
}

/**
 * Resolves `pending` Payments left by a failed or crashed request: an entry `pay:<id>` exists (outbox or
 * `AuditLog`) -> the apply committed, mark it applied; no entry and older than the grace period -> the apply
 * never ran, delete it. Idempotent and safe to run in parallel: both writes are filtered on `state: pending`.
 */
export async function reconcilePending(options: ReconcileOptions = {}): Promise<ReconcileResult> {
  await connectDb();
  const { graceMs = PENDING_GRACE_MS, now = new Date() } = options;
  const staleBefore = new Date(now.getTime() - graceMs);

  const filter: Record<string, unknown> = { state: PENDING };
  if (options.appointmentId !== undefined) filter.appointmentId = new Types.ObjectId(options.appointmentId);
  const pending = await Payment.collection.find(filter).toArray();

  const result: ReconcileResult = { applied: 0, deleted: 0 };
  for (const entry of pending) {
    const paymentId = entry._id as Types.ObjectId;
    const createdAt = (entry.createdAt as Date | undefined) ?? new Date(0);
    if (await entryExists(entry.appointmentId, entryIdOf(paymentId))) {
      if (await markApplied(paymentId)) result.applied += 1;
    } else if (createdAt <= staleBefore) {
      const removed = await Payment.collection.deleteOne({ _id: paymentId, state: PENDING });
      result.deleted += removed.deletedCount;
    }
  }
  return result;
}

export interface PaymentList extends Paginated<PaymentView> {
  paidAmount: number;
  balanceDue: number;
}

/**
 * `GET /api/appointments/:id/payments`: the applied payments and refunds, oldest first. Pending entries
 * are invisible. A Pet Owner reads their own appointment's entries (another owner's is a 404), a
 * Veterinarian the assigned appointment's. Stale pending documents of this appointment are reconciled first.
 */
export async function list(actor: Actor, id: string, query: ListPaymentsQuery): Promise<PaymentList> {
  assertRoleCan(actor, "payment:read");
  await connectDb();
  const doc = await getForActor(actor, id);

  try {
    await reconcilePending({ appointmentId: id });
  } catch (error) {
    logError("payment_reconcile_failed", id, error); // reading must not depend on housekeeping
  }

  const filter = { appointmentId: new Types.ObjectId(id), state: APPLIED };
  const [rows, total] = await Promise.all([
    Payment.find(filter)
      .sort({ paidAt: 1, _id: 1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    Payment.countDocuments(filter),
  ]);

  const recorderIds = [...new Set(rows.map((row) => String(row.recordedBy)))];
  const recorders = await Employee.find({ _id: { $in: recorderIds } }, { fullName: 1 }).lean();
  const names = new Map(recorders.map((employee) => [String(employee._id), employee.fullName]));

  const items = rows.map((row) => toPaymentView(actor, row as unknown as PaymentRecord, names.get(String(row.recordedBy))));
  return { ...paginated(items, total, query), paidAmount: doc.paidAmount, balanceDue: balanceDue(doc) };
}

export const paymentService = { record, refund, list, reconcilePending };
