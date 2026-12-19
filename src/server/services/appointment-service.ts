import type { QueryFilter, UpdateQuery } from "mongoose";
import { commitAudited, flushOutbox, newAuditEntry } from "@/server/audit/outbox";
import type { Actor } from "@/server/auth/actor";
import {
  assertActionAllowed,
  assertRoleCan,
  assertRoleCanAny,
  CLINICAL_FIELDS,
  scopeFilter,
} from "@/server/auth/policy";
import { connectDb } from "@/server/db/connect";
import { notDeleted } from "@/server/db/soft-delete";
import { Appointment, type AppointmentAttrs } from "@/server/models/appointment";
import { Employee } from "@/server/models/employee";
import { Owner } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { ConflictError, NotFoundError, ValidationError } from "@/server/http/errors";
import {
  CLINICAL_EDITABLE,
  DOCTOR_REASSIGNABLE,
  isTerminal,
  STATUS,
  TERMINAL,
  type AppointmentStatus,
} from "@/shared/appointment-status";
import { paginated, type Paginated } from "@/shared/pagination";
import { ROLES } from "@/shared/roles";
import type {
  CreateAppointmentInput,
  ListAppointmentsQuery,
  PatchAppointmentInput,
} from "@/shared/schemas/appointment";
import { syncAfterAppointmentWeight } from "./current-weight-service";
import {
  toAppointmentView,
  type AppointmentNames,
  type AppointmentRecord,
  type AppointmentView,
} from "./appointment-view";

/** A stored appointment as `.lean()` returns it. */
export type AppointmentDoc = AppointmentRecord;

/** The scoped filter of every read of one appointment (TASK § 5.4 step 4): by id AND inside the actor's scope. */
function visibleById(actor: Actor, id: string): QueryFilter<AppointmentAttrs> {
  return { $and: [{ _id: id }, scopeFilter(actor, "appointment")] };
}

/**
 * The scoped fetch (TASK § 5.4 step 4): the appointment when it exists AND lies inside the actor's
 * scope, otherwise `NotFoundError` with the one standard body, so "missing", "an unassigned
 * Veterinarian's" and "another owner's" are indistinguishable. Role-level permission (403) comes
 * first and takes no resource. Every sub-resource of an appointment (line items, payments,
 * prescriptions, attachments, transitions) loads its parent through this function.
 *
 * Appointments are never soft-deleted or removed, so there is no deleted-state to filter here.
 */
export async function getForActor(actor: Actor, id: string): Promise<AppointmentDoc> {
  assertRoleCan(actor, "appointment:read");
  await connectDb();
  const doc = await Appointment.findOne(visibleById(actor, id)).lean();
  if (!doc) throw new NotFoundError();
  return doc as unknown as AppointmentDoc;
}

type NameRow = { _id: unknown; name?: string; fullName?: string };

function nameMap(rows: NameRow[], key: "name" | "fullName"): Map<string, string> {
  return new Map(rows.map((row) => [String(row._id), row[key] ?? ""]));
}

/**
 * Display names for a page of appointments in three batched reads (never one query per row).
 * Pets and owners are looked up WITHOUT the soft-delete filter: a historical appointment keeps
 * resolving its pet and owner after they were deleted (rule 12, DB-3).
 */
async function namesFor(docs: readonly AppointmentRecord[]): Promise<Map<string, AppointmentNames>> {
  const unique = (values: unknown[]) => [...new Set(values.filter(Boolean).map(String))];
  const [pets, owners, employees] = await Promise.all([
    Pet.find({ _id: { $in: unique(docs.map((d) => d.petId)) } }, { name: 1 }).lean(),
    Owner.find({ _id: { $in: unique(docs.map((d) => d.ownerId)) } }, { fullName: 1 }).lean(),
    Employee.find(
      { _id: { $in: unique(docs.flatMap((d) => [d.doctorId, d.responsibleAdminId])) } },
      { fullName: 1 },
    ).lean(),
  ]);
  const petNames = nameMap(pets, "name");
  const ownerNames = nameMap(owners, "fullName");
  const employeeNames = nameMap(employees, "fullName");

  return new Map(
    docs.map((doc) => {
      const names: AppointmentNames = { petName: petNames.get(String(doc.petId)) ?? "" };
      const ownerName = ownerNames.get(String(doc.ownerId));
      if (ownerName) names.ownerName = ownerName;
      const doctorName = doc.doctorId ? employeeNames.get(String(doc.doctorId)) : undefined;
      if (doctorName) names.doctorName = doctorName;
      const adminName = doc.responsibleAdminId ? employeeNames.get(String(doc.responsibleAdminId)) : undefined;
      if (adminName) names.responsibleAdminName = adminName;
      return [String(doc._id), names];
    }),
  );
}

async function toViews(actor: Actor, docs: readonly AppointmentRecord[]): Promise<AppointmentView[]> {
  const names = await namesFor(docs);
  return docs.map((doc) => toAppointmentView(actor, doc, names.get(String(doc._id)) as AppointmentNames));
}

/** `GET /api/appointments/:id`: the scoped fetch plus the view of the actor's role. */
export async function get(actor: Actor, id: string): Promise<AppointmentView> {
  const doc = await getForActor(actor, id);
  const [view] = await toViews(actor, [doc]);
  return view;
}

/** UI-3 / TASK § 5.2: filters are AND-ed with the actor's scope; newest first. */
export async function list(actor: Actor, query: ListAppointmentsQuery): Promise<Paginated<AppointmentView>> {
  assertRoleCan(actor, "appointment:read");
  await connectDb();

  const and: QueryFilter<AppointmentAttrs>[] = [scopeFilter(actor, "appointment")];
  if (query.from !== undefined || query.to !== undefined) {
    and.push({
      scheduledAt: {
        ...(query.from !== undefined ? { $gte: query.from } : {}),
        ...(query.to !== undefined ? { $lte: query.to } : {}),
      },
    });
  }
  if (query.doctorId !== undefined) and.push({ doctorId: query.doctorId });
  if (query.petId !== undefined) and.push({ petId: query.petId });
  if (query.status !== undefined) and.push({ status: query.status });
  const filter: QueryFilter<AppointmentAttrs> = { $and: and };

  const [docs, total] = await Promise.all([
    Appointment.find(filter)
      .sort({ scheduledAt: -1, _id: -1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    Appointment.countDocuments(filter),
  ]);
  return paginated(await toViews(actor, docs as unknown as AppointmentRecord[]), total, query);
}

/** A doctor (at booking or on reassignment) must be an active Veterinarian: 400 on field `doctorId`. */
async function assertActiveVeterinarian(doctorId: string): Promise<void> {
  const doctor = await Employee.exists({ _id: doctorId, role: ROLES.VETERINARIAN, active: true });
  if (!doctor) throw new ValidationError({ doctorId: ["Doctor must be an active Veterinarian"] });
}

/**
 * Booking (Administrator only). Order: role-level 403 (the caller's body was already parsed after
 * that check), 400 for a pet or doctor that does not qualify (field errors `petId` / `doctorId`),
 * then the write. `ownerId` comes from the pet, `responsibleAdminId` from the actor, and the
 * server-owned fields start at their initial values. The doctor is optional (rule 13).
 */
export async function create(actor: Actor, input: CreateAppointmentInput): Promise<AppointmentView> {
  assertRoleCan(actor, "appointment:create");
  await connectDb();

  const pet = await Pet.findOne({ $and: [{ _id: input.petId }, notDeleted] }, { ownerId: 1 }).lean();
  if (!pet) throw new ValidationError({ petId: ["Pet does not exist"] });

  if (input.doctorId !== undefined) await assertActiveVeterinarian(input.doctorId);
  if (!actor.employeeId) throw new Error("An Administrator session always carries an employeeId");

  const created = await Appointment.create({
    scheduledAt: input.scheduledAt,
    petId: input.petId,
    ownerId: pet.ownerId,
    ...(input.complaint !== undefined ? { complaint: input.complaint } : {}),
    ...(input.doctorId !== undefined ? { doctorId: input.doctorId } : {}),
    responsibleAdminId: actor.employeeId,
    status: STATUS.APPOINTMENT,
    version: 0,
    total: 0,
    paidAmount: 0,
  });
  const [view] = await toViews(actor, [created.toObject() as unknown as AppointmentRecord]);
  return view;
}

const FROZEN_MESSAGE = "A closed or cancelled appointment cannot be changed";
const RETRY_MESSAGE = "The appointment was changed by someone else; reload and try again";

/** `null` (blank text) removes the field with `$unset`; the views omit unset fields, `""` is never stored. */
function setAndUnset(entries: [string, unknown][]): Pick<UpdateQuery<AppointmentAttrs>, "$set" | "$unset"> {
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const [key, value] of entries) {
    if (value === null) unset[key] = 1;
    else set[key] = value;
  }
  return {
    ...(Object.keys(set).length > 0 ? { $set: set } : {}),
    ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
  };
}

/** The outbox is flushed after the write; a failure never fails an already committed request (the next flush retries it). */
export async function flushAfterWrite(id: string): Promise<void> {
  try {
    await flushOutbox(Appointment, id);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "audit_flush_failed",
        model: "Appointment",
        id,
        name: error instanceof Error ? error.name : typeof error,
      }),
    );
  }
}

export async function viewOf(actor: Actor, doc: AppointmentRecord): Promise<AppointmentView> {
  const [view] = await toViews(actor, [doc]);
  return view;
}

/**
 * Clinical fields (assigned Veterinarian). One `findOneAndUpdate` on `{ _id, scope, status in
 * CLINICAL_EDITABLE }` that also bumps `version`, so a concurrent T3 (Increment 18) evaluated on the
 * old diagnosis loses its compare-and-set (409). No audit entry: TASK § 4.4 rule 9 lists none.
 */
async function patchClinical(
  actor: Actor,
  id: string,
  doc: AppointmentRecord,
  input: PatchAppointmentInput,
): Promise<AppointmentView> {
  const status = doc.status as AppointmentStatus;
  if (isTerminal(status)) throw new ConflictError(FROZEN_MESSAGE);
  if (!CLINICAL_EDITABLE.includes(status)) {
    throw new ConflictError(`Clinical fields cannot be edited while the appointment is in status ${status}`);
  }

  const fields = Object.entries(input).filter(([key, value]) => value !== undefined && CLINICAL_FIELDS.includes(key));
  const updated = await Appointment.findOneAndUpdate(
    { $and: [visibleById(actor, id), { status: { $in: [...CLINICAL_EDITABLE] } }] },
    { ...setAndUnset(fields), $inc: { version: 1 } },
    { returnDocument: "after", runValidators: true },
  ).lean();
  if (!updated) {
    // Access lost meanwhile (reassigned) is a 404; otherwise the status left the edit window.
    await getForActor(actor, id);
    throw new ConflictError(RETRY_MESSAGE);
  }
  if (input.weightKg !== undefined) await syncPetWeight(updated);
  return viewOf(actor, updated as unknown as AppointmentRecord);
}

/**
 * The current-weight rule (TASK § 3.4) runs after the clinical save committed. A failure of this
 * second, idempotent write never fails the request (the next weight save of the latest appointment
 * repairs it); only the error name is logged.
 */
async function syncPetWeight(saved: { _id: unknown; petId: unknown; weightKg?: number | null }): Promise<void> {
  try {
    await syncAfterAppointmentWeight(saved);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "current_weight_sync_failed",
        appointmentId: String(saved._id),
        name: error instanceof Error ? error.name : typeof error,
      }),
    );
  }
}

/**
 * Booking fields (Administrator): `scheduledAt`, `complaint`, `doctorId`. Everything is frozen in a
 * terminal status (rule 4); `doctorId` only in `DOCTOR_REASSIGNABLE` (rule 13). A change of `doctorId`
 * (including the first assignment, `from: null`) is audited atomically through `commitAudited` on
 * `{ _id, version, status }`; a lost compare-and-set is retried once on fresh data, then 409.
 */
async function patchBooking(
  actor: Actor,
  id: string,
  first: AppointmentRecord,
  input: PatchAppointmentInput,
): Promise<AppointmentView> {
  const { scheduledAt, complaint, doctorId } = input;
  const fields: [string, unknown][] = [];
  if (scheduledAt !== undefined) fields.push(["scheduledAt", scheduledAt]);
  if (complaint !== undefined) fields.push(["complaint", complaint]);

  let doc = first;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const status = doc.status as AppointmentStatus;
    if (isTerminal(status)) throw new ConflictError(FROZEN_MESSAGE);
    if (doctorId !== undefined && !DOCTOR_REASSIGNABLE.includes(status)) {
      throw new ConflictError(`The doctor cannot be reassigned while the appointment is in status ${status}`);
    }

    const current = doc.doctorId ? String(doc.doctorId) : null;
    const reassign = doctorId !== undefined && doctorId !== current;
    const change = setAndUnset(reassign ? [...fields, ["doctorId", doctorId]] : fields);
    if (!change.$set && !change.$unset) return viewOf(actor, doc); // nothing differs from what is stored

    if (reassign) {
      const updated = await commitAudited({
        model: Appointment,
        filter: { _id: id, version: doc.version, status: { $in: [...DOCTOR_REASSIGNABLE] } },
        update: { ...change, $inc: { version: 1 } },
        entries: [
          newAuditEntry({
            entityType: "Appointment",
            entityId: id,
            action: "doctor.reassigned",
            field: "doctorId",
            from: current,
            to: doctorId,
            actor,
          }),
        ],
      });
      if (updated) {
        await flushAfterWrite(id);
        return viewOf(actor, updated.toObject() as unknown as AppointmentRecord);
      }
      doc = await getForActor(actor, id); // lost the compare-and-set: re-read and re-evaluate once
      continue;
    }

    const updated = await Appointment.findOneAndUpdate(
      { _id: id, status: { $nin: [...TERMINAL] } },
      { ...change, $inc: { version: 1 } },
      { returnDocument: "after", runValidators: true },
    ).lean();
    if (!updated) throw new ConflictError(FROZEN_MESSAGE);
    return viewOf(actor, updated as unknown as AppointmentRecord);
  }
  throw new ConflictError(RETRY_MESSAGE);
}

/**
 * `PATCH /api/appointments/:id` (TASK § 5.4 order): role-level 403 (Pet Owner) -> body already
 * validated (400) -> scoped fetch (404, also an unassigned Veterinarian) -> action-specific 403
 * (the Administrator writes booking fields only, the Veterinarian clinical fields only) -> reference
 * check of a new doctor (400 `doctorId`) -> status rules and the write (409).
 */
export async function patch(actor: Actor, id: string, input: PatchAppointmentInput): Promise<AppointmentView> {
  assertRoleCanAny(actor, ["appointment:update", "appointment:clinical:update"]);
  const doc = await getForActor(actor, id);

  const sent = Object.entries(input)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  const clinical = sent.some((key) => CLINICAL_FIELDS.includes(key));
  if (clinical) assertActionAllowed(actor, "appointment:clinical-write");
  if (sent.some((key) => !CLINICAL_FIELDS.includes(key))) assertActionAllowed(actor, "appointment:booking-write");

  if (input.doctorId !== undefined && input.doctorId !== (doc.doctorId ? String(doc.doctorId) : null)) {
    await assertActiveVeterinarian(input.doctorId);
  }
  return clinical ? patchClinical(actor, id, doc, input) : patchBooking(actor, id, doc, input);
}

export const appointmentService = { create, list, get, getForActor, patch };
