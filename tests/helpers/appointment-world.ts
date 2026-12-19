import mongoose from "mongoose";
import { Appointment } from "@/server/models/appointment";
import { Owner } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { STATUS, type AppointmentStatus } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { createUser, loginCookie, type TestUser } from "./users";

/** Staff, an owner with a pet, and their login cookies: the fixture of the transition tests. */
export interface AppointmentWorld {
  admin: TestUser;
  adminCookie: string;
  /** The Veterinarian that `seedAppointment` assigns by default. */
  vet: TestUser;
  vetCookie: string;
  otherVet: TestUser;
  otherVetCookie: string;
  ownerCookie: string;
  ownerId: string;
  petId: string;
}

export async function createAppointmentWorld(): Promise<AppointmentWorld> {
  const admin = await createUser(ROLES.ADMINISTRATOR, { fullName: "Admin Reception" });
  const vet = await createUser(ROLES.VETERINARIAN, { fullName: "Dr. Assigned" });
  const otherVet = await createUser(ROLES.VETERINARIAN, { fullName: "Dr. Other" });
  const owner = await Owner.create({ fullName: "Ann Owner", phone: "5550100001" });
  const ownerId = String(owner._id);
  const ownerUser = await createUser(ROLES.PET_OWNER, { ownerId });
  const pet = await Pet.create({ ownerId, name: "Rex", species: "dog", weightKg: 10 });
  return {
    admin,
    adminCookie: await loginCookie(admin),
    vet,
    vetCookie: await loginCookie(vet),
    otherVet,
    otherVetCookie: await loginCookie(otherVet),
    ownerCookie: await loginCookie(ownerUser),
    ownerId,
    petId: String(pet._id),
  };
}

export interface SeedAppointment {
  status?: AppointmentStatus;
  /** Default: the world's `vet`. `null` leaves the appointment without a doctor. */
  doctor?: TestUser | null;
  /** Extra stored fields: `diagnosis`, `total`, `paidAmount`, ... Written directly, so any combination can be arranged. */
  extra?: Record<string, unknown>;
}

/** Direct insert: arranges statuses and money the API cannot (or must not) reach in one step. */
export async function seedAppointment(world: AppointmentWorld, input: SeedAppointment = {}): Promise<string> {
  const doctor = input.doctor === undefined ? world.vet : input.doctor;
  const doc = await Appointment.create({
    scheduledAt: new Date("2026-06-01T09:00:00Z"),
    petId: world.petId,
    ownerId: world.ownerId,
    responsibleAdminId: world.admin.employeeId,
    ...(doctor ? { doctorId: doctor.employeeId } : {}),
    status: input.status ?? STATUS.CHECK_IN,
    ...input.extra,
  });
  return String(doc._id);
}

/** The stored document as the driver returns it (no Mongoose casting, outbox included). */
export const rawAppointment = (id: string) =>
  Appointment.collection.findOne({ _id: new mongoose.Types.ObjectId(id) }) as Promise<
    (Record<string, unknown> & { status: string; version: number; auditOutbox: Record<string, unknown>[] }) | null
  >;
