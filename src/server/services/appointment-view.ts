import type { Actor } from "@/server/auth/actor";
import { roleCan } from "@/server/auth/policy";
import { listAllowed } from "@/server/state-machine/evaluate";
import { blockedReasonOf, isRollback, snapshotOf } from "@/server/state-machine/snapshot";
import {
  CLINICAL_EDITABLE,
  DOCTOR_REASSIGNABLE,
  isTerminal,
  LINE_ITEM_EDITABLE,
  PAYABLE,
  type AppointmentStatus,
} from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";

/**
 * Allow-list views of an appointment, one per audience (TASK § 2, F-14). A view lists the fields it
 * exposes; the stored document is never returned. `auditOutbox` is server-only and appears in no view.
 * The staff view also carries `allowedTransitions` and `permissions`, computed here from the record and
 * the actor alone (rule 11: the UI renders them and decides nothing). The Pet Owner view has neither.
 *
 * This module imports only the pure core of the state machine (`evaluate.ts`, `snapshot.ts`), never
 * `transition.ts`: that file imports the appointment service, which imports this mapper.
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

/** One action the actor is offered from the current status. Opaque to the UI: no guard name, no failure code. */
export interface AllowedTransitionView {
  to: AppointmentStatus;
  /** Identifier of the edge (T1-T9, R1-R4) for display and test selectors; the UI must not branch on it. */
  edgeId: string;
  requiresReason: boolean;
  /** R1-R4; a cancellation (T8, T9) is `false` here and `true` for `requiresReason`. */
  rollback: boolean;
  /** The data guard's message when the action is offered but would currently fail with 409, else `null`. */
  blockedReason: string | null;
}

/** What the actor may do with this appointment right now; every flag is computed by the server. */
export interface AppointmentPermissions {
  canEditLineItems: boolean;
  canEditClinical: boolean;
  canReassignDoctor: boolean;
  canWritePrescription: boolean;
  canUploadAttachment: boolean;
  canRecordPayment: boolean;
  canRecordRefund: boolean;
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
  allowedTransitions: AllowedTransitionView[];
  permissions: AppointmentPermissions;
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

/** The part of the actor the mapper needs: the role and, for the assignment check of a Veterinarian, the employee id. */
export type ViewActor = Pick<Actor, "role" | "employeeId">;

/** Edges out of the current status that this actor may take by role and assignment, with the guard preview. */
function allowedTransitionsOf(actor: ViewActor, record: AppointmentRecord): AllowedTransitionView[] {
  const snapshot = snapshotOf(record);
  return listAllowed(snapshot, actor).map((edge) => ({
    to: edge.to,
    edgeId: edge.id,
    requiresReason: edge.requiresReason,
    rollback: isRollback(edge),
    blockedReason: blockedReasonOf(snapshot, edge),
  }));
}

/**
 * Role comes from the policy matrix and the status facts from `src/shared/appointment-status.ts`; no
 * transition rule is decided here. Visibility already limits a Veterinarian to the assigned appointments.
 */
function permissionsOf(actor: ViewActor, record: AppointmentRecord): AppointmentPermissions {
  const status = record.status as AppointmentStatus;
  const { role } = actor;
  const clinicalWindow = CLINICAL_EDITABLE.includes(status);
  const payable = status === PAYABLE;
  return {
    canEditLineItems: roleCan(role, "lineItem:update") && LINE_ITEM_EDITABLE.includes(status) && record.paidAmount === 0,
    canEditClinical: roleCan(role, "appointment:clinical:update") && clinicalWindow,
    canReassignDoctor: roleCan(role, "appointment:update") && DOCTOR_REASSIGNABLE.includes(status),
    canWritePrescription: roleCan(role, "prescription:create") && clinicalWindow,
    canUploadAttachment: roleCan(role, "attachment:create") && !isTerminal(status),
    canRecordPayment: roleCan(role, "payment:create") && payable && balanceDue(record) > 0,
    canRecordRefund: roleCan(role, "refund:create") && payable && record.paidAmount > 0,
  };
}

function toStaffView(actor: ViewActor, record: AppointmentRecord, names: AppointmentNames): StaffAppointmentView {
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
    allowedTransitions: allowedTransitionsOf(actor, record),
    permissions: permissionsOf(actor, record),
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
export function toAppointmentView(actor: ViewActor, record: AppointmentRecord, names: AppointmentNames): AppointmentView {
  if (actor.role === ROLES.ADMINISTRATOR || actor.role === ROLES.VETERINARIAN) return toStaffView(actor, record, names);
  return toOwnerView(record, names);
}
