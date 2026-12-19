import type { Actor } from "@/server/auth/actor";
import { ROLES } from "@/shared/roles";
import type { PaymentKind, PaymentMethod } from "@/shared/schemas/payment";

/**
 * Allow-list views of a payment or refund (TASK § 2, F-14). Never the stored document: `state` and
 * `createdAt` are server bookkeeping. Staff (Administrator, Veterinarian) see who recorded the entry and
 * the refund reason; the Pet Owner sees the money movement only (no staff id, no internal reason).
 */

/** What the mapper reads from a stored Payment (a `.lean()` document or the created one). */
export interface PaymentRecord {
  _id: unknown;
  appointmentId: unknown;
  kind: string;
  amount: number;
  paidAt: Date;
  method: string;
  reason?: string | null;
  recordedBy?: unknown;
}

export interface StaffPaymentView {
  id: string;
  appointmentId: string;
  kind: PaymentKind;
  amount: number;
  /** ISO UTC. */
  paidAt: string;
  method: PaymentMethod;
  /** Refunds only. */
  reason?: string;
  recordedBy?: string;
  recordedByName?: string;
}

export interface OwnerPaymentView {
  id: string;
  kind: PaymentKind;
  amount: number;
  paidAt: string;
  method: PaymentMethod;
}

export type PaymentView = StaffPaymentView | OwnerPaymentView;

function toStaffView(record: PaymentRecord, recorderName?: string): StaffPaymentView {
  const view: StaffPaymentView = {
    id: String(record._id),
    appointmentId: String(record.appointmentId),
    kind: record.kind as PaymentKind,
    amount: record.amount,
    paidAt: record.paidAt.toISOString(),
    method: record.method as PaymentMethod,
  };
  if (record.reason) view.reason = record.reason;
  if (record.recordedBy) view.recordedBy = String(record.recordedBy);
  if (recorderName) view.recordedByName = recorderName;
  return view;
}

function toOwnerView(record: PaymentRecord): OwnerPaymentView {
  return {
    id: String(record._id),
    kind: record.kind as PaymentKind,
    amount: record.amount,
    paidAt: record.paidAt.toISOString(),
    method: record.method as PaymentMethod,
  };
}

/** The view of an entry for this actor's role. An unknown role falls back to the narrowest view. */
export function toPaymentView(actor: Pick<Actor, "role">, record: PaymentRecord, recorderName?: string): PaymentView {
  if (actor.role === ROLES.ADMINISTRATOR || actor.role === ROLES.VETERINARIAN) return toStaffView(record, recorderName);
  return toOwnerView(record);
}
