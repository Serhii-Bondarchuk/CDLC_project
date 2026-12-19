import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";
import {
  MAX_COURSE_DURATION_DAYS,
  MAX_DOSAGE_LENGTH,
  MAX_FREQUENCY_LENGTH,
} from "@/shared/schemas/prescription";

/**
 * A prescription of one medication within an appointment (TASK § 3 Prescription). It lives in its own
 * collection, so writing one does not touch the appointment (no `version` bump, no audit entry: it is
 * not an audited change of TASK § 4.4 rule 9). There is no delete (BE-1).
 */
const prescriptionSchema = new Schema(
  {
    appointmentId: { type: Schema.Types.ObjectId, ref: "Appointment", required: true },
    medicationId: { type: Schema.Types.ObjectId, ref: "Medication", required: true },
    dosage: { type: String, required: true, trim: true, minlength: 1, maxlength: MAX_DOSAGE_LENGTH },
    frequency: { type: String, required: true, trim: true, minlength: 1, maxlength: MAX_FREQUENCY_LENGTH },
    courseDurationDays: {
      type: Number,
      required: true,
      min: 1,
      max: MAX_COURSE_DURATION_DAYS,
      validate: { validator: Number.isInteger, message: "courseDurationDays must be a whole number" },
    },
    // The Employee who wrote it first; a later edit by a reassigned doctor does not change it.
    prescribedBy: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
  },
  { timestamps: true, versionKey: false },
);

// The prescriptions of an appointment are always read by `appointmentId`. Created at start-up through
// `registerModel` (db/models.ts); keep the default `autoIndex`.
prescriptionSchema.index({ appointmentId: 1, createdAt: 1 }, { name: "appointmentId_createdAt" });

export type PrescriptionAttrs = InferSchemaType<typeof prescriptionSchema>;

// `models.Prescription` survives hot reloads, so the model is not compiled twice.
export const Prescription: Model<PrescriptionAttrs> =
  (models.Prescription as Model<PrescriptionAttrs> | undefined) ??
  model<PrescriptionAttrs>("Prescription", prescriptionSchema);
