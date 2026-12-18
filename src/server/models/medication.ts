import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";

/** Minor units, an integer (mirrors the Zod rule). */
const minorUnits = {
  type: Number,
  required: true,
  min: 0,
  validate: { validator: Number.isSafeInteger, message: "must be an integer in minor units" },
};

const medicationSchema = new Schema(
  {
    sku: { type: String, required: true, trim: true, minlength: 1, maxlength: 50 },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 200 },
    dosageForm: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    purchasePrice: minorUnits,
    salePrice: minorUnits,
    active: { type: Boolean, required: true, default: true },
  },
  { timestamps: true },
);

// DB-2: `Medication.sku` is unique. Created at start-up through `registerModel` (db/models.ts).
medicationSchema.index({ sku: 1 }, { unique: true, name: "sku_unique" });
medicationSchema.index({ active: 1 }, { name: "active" });

export type MedicationAttrs = InferSchemaType<typeof medicationSchema>;

// `models.Medication` survives hot reloads, so the model is not compiled twice.
export const Medication: Model<MedicationAttrs> =
  (models.Medication as Model<MedicationAttrs> | undefined) ??
  model<MedicationAttrs>("Medication", medicationSchema);
