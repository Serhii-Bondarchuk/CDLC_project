import { Types } from "mongoose";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan } from "@/server/auth/policy";
import { ConflictError, NotFoundError, ValidationError } from "@/server/http/errors";
import { Employee } from "@/server/models/employee";
import { Medication } from "@/server/models/medication";
import { Prescription } from "@/server/models/prescription";
import { CLINICAL_EDITABLE, isTerminal, type AppointmentStatus } from "@/shared/appointment-status";
import { paginated, type Paginated } from "@/shared/pagination";
import { ROLES } from "@/shared/roles";
import type {
  CreatePrescriptionInput,
  ListPrescriptionsQuery,
  UpdatePrescriptionInput,
} from "@/shared/schemas/prescription";
import type { AppointmentRecord } from "./appointment-view";
import { getForActor } from "./appointment-service";

/**
 * Prescriptions (TASK § 2, § 3, BE-1): the assigned Veterinarian creates and updates them, the
 * Administrator and the owner of the pet read them. There is no delete.
 *
 * Order (TASK § 5.4): role-level 403 (handler and here: `prescription:create|update` is Veterinarian-only,
 * so the Administrator and a Pet Owner are refused before the appointment is loaded) -> body 400 ->
 * scoped fetch 404 (`getForActor`: an unassigned Veterinarian, a foreign Pet Owner, an unknown id; an
 * unknown `rxId` of a visible appointment) -> reference check 400 (the medication) -> status 409
 * (`CLINICAL_EDITABLE` only; a closed or cancelled appointment is frozen, rule 4).
 *
 * A prescription write is not an audited change (rule 9 lists status, total, doctor, payment, refund)
 * and the documents live in their own collection: no audit entry, no `version` bump of the appointment.
 * Because of that the status check cannot be part of the write filter; a transition committed between
 * the check and the insert can let one prescription through (documented limitation, Increment 43).
 */

const FROZEN_MESSAGE = "A closed or cancelled appointment cannot be changed";

function assertWritable(doc: Pick<AppointmentRecord, "status">): void {
  const status = doc.status as AppointmentStatus;
  if (isTerminal(status)) throw new ConflictError(FROZEN_MESSAGE);
  if (!CLINICAL_EDITABLE.includes(status)) {
    throw new ConflictError(
      `Prescriptions can be changed only while the appointment is in status ${CLINICAL_EDITABLE.join(", ")} (now ${status})`,
    );
  }
}

/** The medication must exist and be active; anything else is a 400 on `medicationId`. */
async function assertActiveMedication(medicationId: string): Promise<void> {
  const medication = await Medication.findById(medicationId, { active: 1 }).lean();
  if (!medication) throw new ValidationError({ medicationId: ["No medication with this id exists"] });
  if (!medication.active) throw new ValidationError({ medicationId: ["This medication is inactive and cannot be prescribed"] });
}

/** What the mapper reads from a stored prescription (a `.lean()` document). */
interface PrescriptionRecord {
  _id: unknown;
  appointmentId: unknown;
  medicationId: unknown;
  dosage: string;
  frequency: string;
  courseDurationDays: number;
  prescribedBy: unknown;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface StaffPrescriptionView {
  id: string;
  appointmentId: string;
  medicationId: string;
  /** Resolved server-side, also for an inactive medication (history). */
  medicationName?: string;
  dosage: string;
  frequency: string;
  courseDurationDays: number;
  prescribedBy: string;
  prescribedByName?: string;
  createdAt: string;
  updatedAt: string;
}

/** The portal view: what to give, how often, for how long, and by whom. No ids of staff or price-list records. */
export interface OwnerPrescriptionView {
  id: string;
  appointmentId: string;
  medicationName?: string;
  dosage: string;
  frequency: string;
  courseDurationDays: number;
  prescribedByName?: string;
  createdAt: string;
}

export type PrescriptionView = StaffPrescriptionView | OwnerPrescriptionView;

interface Names {
  medications: Map<string, string>;
  employees: Map<string, string>;
}

async function namesFor(records: readonly PrescriptionRecord[]): Promise<Names> {
  const unique = (values: unknown[]) => [...new Set(values.map(String))];
  const [medications, employees] = await Promise.all([
    Medication.find({ _id: { $in: unique(records.map((r) => r.medicationId)) } }, { name: 1 }).lean(),
    Employee.find({ _id: { $in: unique(records.map((r) => r.prescribedBy)) } }, { fullName: 1 }).lean(),
  ]);
  return {
    medications: new Map(medications.map((m) => [String(m._id), m.name])),
    employees: new Map(employees.map((e) => [String(e._id), e.fullName])),
  };
}

function toView(actor: Pick<Actor, "role">, record: PrescriptionRecord, names: Names): PrescriptionView {
  const medicationName = names.medications.get(String(record.medicationId));
  const prescribedByName = names.employees.get(String(record.prescribedBy));
  const createdAt = (record.createdAt ?? new Date(0)).toISOString();

  if (actor.role === ROLES.ADMINISTRATOR || actor.role === ROLES.VETERINARIAN) {
    return {
      id: String(record._id),
      appointmentId: String(record.appointmentId),
      medicationId: String(record.medicationId),
      ...(medicationName ? { medicationName } : {}),
      dosage: record.dosage,
      frequency: record.frequency,
      courseDurationDays: record.courseDurationDays,
      prescribedBy: String(record.prescribedBy),
      ...(prescribedByName ? { prescribedByName } : {}),
      createdAt,
      updatedAt: (record.updatedAt ?? record.createdAt ?? new Date(0)).toISOString(),
    };
  }
  return {
    id: String(record._id),
    appointmentId: String(record.appointmentId),
    ...(medicationName ? { medicationName } : {}),
    dosage: record.dosage,
    frequency: record.frequency,
    courseDurationDays: record.courseDurationDays,
    ...(prescribedByName ? { prescribedByName } : {}),
    createdAt,
  };
}

async function viewOne(actor: Actor, record: PrescriptionRecord): Promise<PrescriptionView> {
  return toView(actor, record, await namesFor([record]));
}

const DEFAULT_QUERY: ListPrescriptionsQuery = { page: 1, pageSize: 20 };

/**
 * `GET /api/appointments/:id/prescriptions`: the prescriptions of a visible appointment, oldest first.
 * Administrator: any appointment; Veterinarian: assigned ones; Pet Owner: own pets' appointments
 * (anything else is a 404 with the body of an unknown id).
 */
export async function list(
  actor: Actor,
  appointmentId: string,
  query: ListPrescriptionsQuery = DEFAULT_QUERY,
): Promise<Paginated<PrescriptionView>> {
  assertRoleCan(actor, "prescription:read");
  await getForActor(actor, appointmentId);

  const filter = { appointmentId: new Types.ObjectId(appointmentId) };
  const [rows, total] = await Promise.all([
    Prescription.find(filter)
      .sort({ createdAt: 1, _id: 1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    Prescription.countDocuments(filter),
  ]);
  const records = rows as unknown as PrescriptionRecord[];
  const names = await namesFor(records);
  return paginated(
    records.map((record) => toView(actor, record, names)),
    total,
    query,
  );
}

/** `POST /api/appointments/:id/prescriptions`: the assigned Veterinarian, in `CLINICAL_EDITABLE` only. */
export async function create(
  actor: Actor,
  appointmentId: string,
  input: CreatePrescriptionInput,
): Promise<PrescriptionView> {
  assertRoleCan(actor, "prescription:create");
  const doc = await getForActor(actor, appointmentId);
  if (!actor.employeeId) throw new Error("A Veterinarian session always carries an employeeId");

  await assertActiveMedication(input.medicationId);
  assertWritable(doc);

  const created = await Prescription.create({
    appointmentId,
    medicationId: input.medicationId,
    dosage: input.dosage,
    frequency: input.frequency,
    courseDurationDays: input.courseDurationDays,
    prescribedBy: actor.employeeId,
  });
  return viewOne(actor, created.toObject() as unknown as PrescriptionRecord);
}

/**
 * `PATCH .../prescriptions/:rxId`: changes any of medication, dosage, frequency and course length. An
 * unchanged request is a 200 without a write (but still a 409 in a frozen status). The medication is
 * checked only when it actually changes, so a prescription for a since-deactivated medication stays editable.
 */
export async function update(
  actor: Actor,
  appointmentId: string,
  rxId: string,
  input: UpdatePrescriptionInput,
): Promise<PrescriptionView> {
  assertRoleCan(actor, "prescription:update");
  const doc = await getForActor(actor, appointmentId);

  const current = (await Prescription.findOne({
    _id: rxId,
    appointmentId: new Types.ObjectId(appointmentId),
  }).lean()) as unknown as PrescriptionRecord | null;
  if (!current) throw new NotFoundError();

  if (input.medicationId !== undefined && input.medicationId !== String(current.medicationId)) {
    await assertActiveMedication(input.medicationId);
  }
  assertWritable(doc);

  const changes: Record<string, unknown> = {};
  if (input.medicationId !== undefined && input.medicationId !== String(current.medicationId)) {
    changes.medicationId = new Types.ObjectId(input.medicationId);
  }
  for (const key of ["dosage", "frequency", "courseDurationDays"] as const) {
    if (input[key] !== undefined && input[key] !== current[key]) changes[key] = input[key];
  }
  if (Object.keys(changes).length === 0) return viewOne(actor, current);

  const updated = (await Prescription.findOneAndUpdate(
    { _id: rxId, appointmentId: new Types.ObjectId(appointmentId) },
    { $set: changes },
    { returnDocument: "after", runValidators: true },
  ).lean()) as unknown as PrescriptionRecord | null;
  if (!updated) throw new NotFoundError();
  return viewOne(actor, updated);
}

export const prescriptionService = { list, create, update };
