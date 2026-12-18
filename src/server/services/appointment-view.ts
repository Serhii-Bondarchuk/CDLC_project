import type { Actor } from "@/server/auth/actor";
import type { AppointmentStatus } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";

/**
 * Allow-list views of an appointment, one per audience (TASK § 2, F-14). A view lists the fields it
 * exposes; the stored document is never returned. `auditOutbox` is server-only and appears in no view.
 * Increment 19 extends the staff and Pet Owner views with `allowedTransitions` and `permissions`.
 */

/** What the mapper reads from a stored appointment (a `.lean()` document); extra fields are ignored. */
export interface AppointmentRecord {
  _id: unknown;
  scheduledAt: Date;
  petId: unknown;
  ownerId: unknown;
  complaint?: string | null;
  anamnesis?: string | null;
  diagnosis?: string | null;
  examinationNotes?: string | null;
  weightKg?: number | null;
  lineItems?: readonly LineItemRecord[] | null;
  total: number;
  paidAmount: number;
  status: string;
  cancellationReason?: string | null;
  responsibleAdminId?: unknown;
  doctorId?: unknown;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface LineItemRecord {
  _id: unknown;
  type: string;
  refId: unknown;
  nameSnapshot: string;
  categorySnapshot?: string | null;
  quantity: number;
  unitPrice: number;
  performerId?: unknown;
  lineTotal: number;
}

/** Display names resolved by the service, including soft-deleted pets and owners (rule 12). */
export interface AppointmentNames {
  petName: string;
  ownerName?: string;
  doctorName?: string;
  responsibleAdminName?: string;
}

export interface LineItemView {
  id: string;
  type: string;
  refId: string;
  nameSnapshot: string;
  categorySnapshot?: string;
  quantity: number;
  unitPrice: number;
  performerId?: string;
  lineTotal: number;
}

/** Administrator and Veterinarian: every booking, financial and clinical field. */
export interface StaffAppointmentView {
  id: string;
  /** ISO UTC. */
  scheduledAt: string;
  status: AppointmentStatus;
  petId: string;
  petName: string;
  ownerId: string;
  ownerName?: string;
  doctorId?: string;
  doctorName?: string;
  responsibleAdminId?: string;
  responsibleAdminName?: string;
  complaint?: string;
  anamnesis?: string;
  diagnosis?: string;
  examinationNotes?: string;
  weightKg?: number;
  lineItems: LineItemView[];
  total: number;
  paidAmount: number;
  balanceDue: number;
  cancellationReason?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Pet Owner: the portal fields only. No clinical notes except the diagnosis, no staff ids, no `version`. */
export interface OwnerAppointmentView {
  id: string;
  scheduledAt: string;
  status: AppointmentStatus;
  petName: string;
  doctorName?: string;
  complaint?: string;
  diagnosis?: string;
  total: number;
  paidAmount: number;
  balanceDue: number;
}

export type AppointmentView = StaffAppointmentView | OwnerAppointmentView;

/** `balanceDue` = `total − paidAmount` (TASK § 3.4). */
export function balanceDue(record: Pick<AppointmentRecord, "total" | "paidAmount">): number {
  return record.total - record.paidAmount;
}

function toLineItemView(item: LineItemRecord): LineItemView {
  const view: LineItemView = {
    id: String(item._id),
    type: item.type,
    refId: String(item.refId),
    nameSnapshot: item.nameSnapshot,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    lineTotal: item.lineTotal,
  };
  if (item.categorySnapshot) view.categorySnapshot = item.categorySnapshot;
  if (item.performerId) view.performerId = String(item.performerId);
  return view;
}

function toStaffView(record: AppointmentRecord, names: AppointmentNames): StaffAppointmentView {
  const view: StaffAppointmentView = {
    id: String(record._id),
    scheduledAt: record.scheduledAt.toISOString(),
    status: record.status as AppointmentStatus,
    petId: String(record.petId),
    petName: names.petName,
    ownerId: String(record.ownerId),
    lineItems: (record.lineItems ?? []).map(toLineItemView),
    total: record.total,
    paidAmount: record.paidAmount,
    balanceDue: balanceDue(record),
    version: record.version,
    createdAt: (record.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (record.updatedAt ?? new Date(0)).toISOString(),
  };
  if (names.ownerName) view.ownerName = names.ownerName;
  if (record.doctorId) view.doctorId = String(record.doctorId);
  if (names.doctorName) view.doctorName = names.doctorName;
  if (record.responsibleAdminId) view.responsibleAdminId = String(record.responsibleAdminId);
  if (names.responsibleAdminName) view.responsibleAdminName = names.responsibleAdminName;
  if (record.complaint) view.complaint = record.complaint;
  if (record.anamnesis) view.anamnesis = record.anamnesis;
  if (record.diagnosis) view.diagnosis = record.diagnosis;
  if (record.examinationNotes) view.examinationNotes = record.examinationNotes;
  if (record.weightKg != null) view.weightKg = record.weightKg;
  if (record.cancellationReason) view.cancellationReason = record.cancellationReason;
  return view;
}

function toOwnerView(record: AppointmentRecord, names: AppointmentNames): OwnerAppointmentView {
  const view: OwnerAppointmentView = {
    id: String(record._id),
    scheduledAt: record.scheduledAt.toISOString(),
    status: record.status as AppointmentStatus,
    petName: names.petName,
    total: record.total,
    paidAmount: record.paidAmount,
    balanceDue: balanceDue(record),
  };
  if (names.doctorName) view.doctorName = names.doctorName;
  if (record.complaint) view.complaint = record.complaint;
  if (record.diagnosis) view.diagnosis = record.diagnosis;
  return view;
}

/** The view of an appointment for this actor's role. An unknown role falls back to the narrowest view. */
export function toAppointmentView(actor: Pick<Actor, "role">, record: AppointmentRecord, names: AppointmentNames): AppointmentView {
  if (actor.role === ROLES.ADMINISTRATOR || actor.role === ROLES.VETERINARIAN) return toStaffView(record, names);
  return toOwnerView(record, names);
}
