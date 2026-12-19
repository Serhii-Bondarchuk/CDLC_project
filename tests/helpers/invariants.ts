import mongoose from "mongoose";
import { expect } from "vitest";
import { Appointment } from "@/server/models/appointment";
import { Payment } from "@/server/models/payment";
import { reconcilePending } from "@/server/services/payment-service";
import { STATUS, type AppointmentStatus } from "@/shared/appointment-status";
import { assertAuditConsistent, auditTrail } from "./audit-consistency";

/** Statuses in which money may be held (`paidAmount > 0`, TASK § 4.4 rule 14). */
const MONEY_STATUSES: readonly AppointmentStatus[] = [STATUS.READY, STATUS.PAID, STATUS.CLOSED];

export interface FinancialInvariantOptions {
  /** The status the appointment had when the test started (see `assertAuditConsistent`). */
  initialStatus?: AppointmentStatus;
  /** `paidAmount` when the test started; the `paidAmount` audit chain begins here. Default 0. */
  initialPaidAmount?: number;
  /** Audited writes the test committed, counted from its own operation log (never from `version`). */
  expectedEntries?: number;
}

interface StoredAppointment {
  status: string;
  total: number;
  paidAmount: number;
  lineItems?: { quantity: number; unitPrice: number; lineTotal: number }[];
}

/**
 * Rule 14 (TASK § 4.4) as a whole, to be called after EVERY operation of a test:
 *
 * 1. `reconcilePending({ appointmentId, graceMs: 0 })` first: a pending Payment whose entry exists is
 *    marked applied, one without is deleted (the default 60-second grace would leave a stale document;
 *    callers must not run payments in parallel with this, `graceMs: 0` would delete an in-flight one);
 * 2. `0 <= paidAmount <= total`; `paidAmount > 0` only in Ready / Paid / Closed;
 * 3. `paidAmount == sum(applied payments) - sum(applied refunds)`, no pending document is left;
 * 4. `total == sum(quantity x unitPrice)`;
 * 5. `assertAuditConsistent` (status chain, no duplicate projection, expected entry count);
 * 6. the `paidAmount` audit chain: the entries with `field: 'paidAmount'` form an unbroken `from -> to` chain
 *    from `initialPaidAmount`, each one moves by +/- the amount of the Payment `pay:<id>` it names (and
 *    its action says payment or refund), the last `to` is the stored `paidAmount`.
 */
export async function assertFinancialInvariants(appointmentId: string, options: FinancialInvariantOptions = {}): Promise<void> {
  const _id = new mongoose.Types.ObjectId(appointmentId);
  await reconcilePending({ appointmentId, graceMs: 0 });

  const stored = (await Appointment.collection.findOne({ _id })) as StoredAppointment | null;
  expect(stored, "the appointment exists").not.toBeNull();
  const { status, total, paidAmount } = stored as StoredAppointment;

  expect(Number.isSafeInteger(total) && Number.isSafeInteger(paidAmount), "money is whole minor units").toBe(true);
  expect(paidAmount, "paidAmount >= 0").toBeGreaterThanOrEqual(0);
  expect(paidAmount, `paidAmount <= total (status ${status})`).toBeLessThanOrEqual(total);
  if (paidAmount > 0) {
    expect(MONEY_STATUSES, `paidAmount ${paidAmount} > 0 is held only in Ready / Paid / Closed, status is ${status}`).toContain(status);
  }

  const items = stored?.lineItems ?? [];
  for (const item of items) expect(item.lineTotal, "lineTotal = quantity x unitPrice").toBe(item.quantity * item.unitPrice);
  expect(total, "total = sum of quantity x unitPrice").toBe(items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0));

  expect(await Payment.countDocuments({ appointmentId: _id, state: "pending" }), "no pending Payment survives the reconcile").toBe(0);
  const applied = await Payment.find({ appointmentId: _id, state: "applied" }).lean();
  for (const row of applied) expect(Number.isSafeInteger(row.amount) && row.amount > 0, "payment amounts are positive integers").toBe(true);
  const backed = applied.reduce((sum, row) => sum + (row.kind === "payment" ? row.amount : -row.amount), 0);
  expect(paidAmount, "paidAmount = sum of applied payments - sum of applied refunds").toBe(backed);

  await assertAuditConsistent(appointmentId, { initialStatus: options.initialStatus, expectedEntries: options.expectedEntries });

  const byEntryId = new Map(applied.map((row) => [`pay:${String(row._id)}`, row]));
  const chain = (await auditTrail(appointmentId)).filter((entry) => entry.field === "paidAmount");
  expect(chain.length, "one paidAmount entry per applied payment or refund").toBe(applied.length);
  let expectedFrom = options.initialPaidAmount ?? 0;
  for (const entry of chain) {
    expect(entry.from, "the paidAmount chain has no gap").toBe(expectedFrom);
    const movement = byEntryId.get(entry.id);
    expect(movement, `entry ${entry.id} names an applied Payment`).toBeDefined();
    const sign = movement?.kind === "payment" ? 1 : -1;
    expect(entry.action).toBe(movement?.kind === "payment" ? "payment.recorded" : "refund.recorded");
    expect((entry.to as number) - (entry.from as number), "the entry moves paidAmount by the amount of its Payment").toBe(sign * (movement?.amount ?? 0));
    expectedFrom = entry.to as number;
  }
  expect(expectedFrom, "the last paidAmount entry ends at the stored paidAmount").toBe(paidAmount);
}
