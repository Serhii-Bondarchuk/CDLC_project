import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";
import { auditEntrySchema, registerOutboxHost } from "@/server/audit/outbox";
import { STATUS, STATUSES } from "@/shared/appointment-status";
import { SERVICE_CATEGORIES } from "@/shared/schemas/service";

/** Minor units: a non-negative safe integer (mirrors the Zod rules; never a float). */
const minorUnits = {
  type: Number,
  required: true,
  min: 0,
  validate: { validator: Number.isSafeInteger, message: "must be an integer in minor units" },
};

/**
 * A line item embedded in the appointment (TASK § 3). Prices are snapshots of the price list at the
 * time of adding. Its own `_id` is the `:itemId` of the line-item endpoints (Increment 16).
 */
const lineItemSchema = new Schema(
  {
    type: { type: String, enum: ["service", "medication"], required: true },
    refId: { type: Schema.Types.ObjectId, required: true },
    nameSnapshot: { type: String, required: true },
    // Service category at the time of adding; derives "vaccinations" (TASK § 3.4) without the price list.
    categorySnapshot: { type: String, enum: SERVICE_CATEGORIES },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isSafeInteger, message: "quantity must be an integer" },
    },
    unitPrice: minorUnits,
    performerId: { type: Schema.Types.ObjectId, ref: "Employee" },
    lineTotal: minorUnits,
  },
  {},
);

const appointmentSchema = new Schema(
  {
    scheduledAt: { type: Date, required: true },
    petId: { type: Schema.Types.ObjectId, ref: "Pet", required: true },
    // The pet's owner at booking time, copied from the pet by the service; never client input.
    ownerId: { type: Schema.Types.ObjectId, ref: "Owner", required: true },
    complaint: { type: String, maxlength: 2000 },
    // Clinical fields: written by the assigned Veterinarian only (TASK § 2).
    anamnesis: { type: String },
    diagnosis: { type: String },
    examinationNotes: { type: String },
    weightKg: {
      type: Number,
      validate: { validator: (value: number) => Number.isFinite(value) && value > 0, message: "weightKg must be greater than 0" },
    },
    lineItems: { type: [lineItemSchema], default: [] },
    // Computed and kept consistent by the services (`calculateTotal`, payments); never client input.
    total: { ...minorUnits, default: 0 },
    paidAmount: { ...minorUnits, default: 0 },
    status: { type: String, enum: STATUSES, required: true, default: STATUS.APPOINTMENT },
    cancellationReason: { type: String },
    responsibleAdminId: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    // Optional at booking, required for T1 (rule 13).
    doctorId: { type: Schema.Types.ObjectId, ref: "Employee" },
    // Optimistic concurrency: the compare-and-set of every state-changing write (rule 10). Replaces `__v`.
    version: { type: Number, required: true, default: 0, min: 0 },
    // Audit entries committed with a change and not yet projected into `AuditLog` (Increment 11).
    // Server-only: no view ever exposes it.
    auditOutbox: { type: [auditEntrySchema], default: [] },
  },
  { timestamps: true, versionKey: false },
);

// DB-2: `Appointment.scheduledAt`, `status`, `doctorId`, `petId` (+ `ownerId` for the Pet Owner scope).
// Created at start-up through `registerModel` (db/models.ts); keep the default `autoIndex`.
appointmentSchema.index({ scheduledAt: 1 }, { name: "scheduledAt_idx" });
appointmentSchema.index({ status: 1 }, { name: "status_idx" });
appointmentSchema.index({ doctorId: 1 }, { name: "doctorId_idx" });
appointmentSchema.index({ petId: 1 }, { name: "petId_idx" });
appointmentSchema.index({ ownerId: 1 }, { name: "ownerId_idx" });
// The "latest non-cancelled appointment of a pet" lookup of the current-weight rule (TASK § 3.4).
appointmentSchema.index({ petId: 1, scheduledAt: -1 }, { name: "petId_scheduledAt_idx" });

export type AppointmentAttrs = InferSchemaType<typeof appointmentSchema>;

// `models.Appointment` survives hot reloads, so the model is not compiled twice.
export const Appointment: Model<AppointmentAttrs> =
  (models.Appointment as Model<AppointmentAttrs> | undefined) ?? model<AppointmentAttrs>("Appointment", appointmentSchema);

// Its `auditOutbox` is flushed by audit reads and by start-up recovery.
registerOutboxHost(Appointment);
