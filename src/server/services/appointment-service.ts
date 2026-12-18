import type { QueryFilter } from "mongoose";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan, scopeFilter } from "@/server/auth/policy";
import { connectDb } from "@/server/db/connect";
import { notDeleted } from "@/server/db/soft-delete";
import { Appointment, type AppointmentAttrs } from "@/server/models/appointment";
import { Employee } from "@/server/models/employee";
import { Owner } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { NotFoundError, ValidationError } from "@/server/http/errors";
import { STATUS } from "@/shared/appointment-status";
import { paginated, type Paginated } from "@/shared/pagination";
import { ROLES } from "@/shared/roles";
import type { CreateAppointmentInput, ListAppointmentsQuery } from "@/shared/schemas/appointment";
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

  if (input.doctorId !== undefined) {
    const doctor = await Employee.exists({ _id: input.doctorId, role: ROLES.VETERINARIAN, active: true });
    if (!doctor) throw new ValidationError({ doctorId: ["Doctor must be an active Veterinarian"] });
  }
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

export const appointmentService = { create, list, get, getForActor };
