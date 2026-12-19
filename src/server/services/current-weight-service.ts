import { connectDb } from "@/server/db/connect";
import { Appointment } from "@/server/models/appointment";
import { STATUS } from "@/shared/appointment-status";
import { petService } from "./pet-service";

/** The part of a stored appointment the rule needs. */
export interface WeightSource {
  _id: unknown;
  petId: unknown;
  weightKg?: number | null;
}

/**
 * Id of the pet's latest non-cancelled appointment by `scheduledAt` (the newest `_id` wins a tie), or
 * `null` when the pet has none. Served by the `petId_scheduledAt_idx` index.
 */
export async function latestNonCancelledAppointmentId(petId: string): Promise<string | null> {
  await connectDb();
  const latest = await Appointment.findOne({ petId, status: { $ne: STATUS.CANCELLED } }, { _id: 1 })
    .sort({ scheduledAt: -1, _id: -1 })
    .lean();
  return latest ? String(latest._id) : null;
}

/**
 * TASK § 3.4 *Current weight*: after a veterinarian saved `weightKg` on `appointment`, the pet's
 * current weight follows only when that appointment is the pet's latest non-cancelled one by
 * `scheduledAt`. Saving or correcting an older appointment never touches the pet. Returns `true`
 * when the pet was written.
 *
 * The appointment write and this pet write are intentionally not atomic: the pet value is an
 * idempotent function of current data, so a lost or failed pet write self-heals on the next weight
 * save of the latest appointment. An unknown or soft-deleted pet (`setCurrentWeight` answers `false`)
 * is a no-op, never an error for the clinical save.
 *
 * Limitation: the rule is evaluated when a weight is saved. Rescheduling an appointment (PATCH
 * `scheduledAt`), or booking a newer one afterwards, can change which appointment is the latest, and
 * the pet weight is not recomputed then.
 */
export async function syncAfterAppointmentWeight(appointment: WeightSource): Promise<boolean> {
  const kg = appointment.weightKg;
  if (typeof kg !== "number" || !Number.isFinite(kg) || kg <= 0) return false;

  const petId = String(appointment.petId);
  const latestId = await latestNonCancelledAppointmentId(petId);
  if (latestId === null || latestId !== String(appointment._id)) return false;
  return petService.setCurrentWeight(petId, kg);
}

export const currentWeightService = { latestNonCancelledAppointmentId, syncAfterAppointmentWeight };
