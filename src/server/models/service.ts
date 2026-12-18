import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";
import { SERVICE_CATEGORIES } from "@/shared/schemas/service";

/** Minor units, an integer (mirrors the Zod rule). */
const minorUnits = {
  type: Number,
  required: true,
  min: 0,
  validate: { validator: Number.isSafeInteger, message: "must be an integer in minor units" },
};

const serviceSchema = new Schema(
  {
    code: { type: String, required: true, trim: true, minlength: 1, maxlength: 50 },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 200 },
    category: { type: String, required: true, enum: SERVICE_CATEGORIES },
    durationMinutes: {
      type: Number,
      required: true,
      min: 1,
      max: 1440,
      validate: { validator: Number.isInteger, message: "durationMinutes must be a whole number" },
    },
    price: minorUnits,
    active: { type: Boolean, required: true, default: true },
  },
  { timestamps: true },
);

// DB-2: `Service.code` is unique. Created at start-up through `registerModel` (db/models.ts).
serviceSchema.index({ code: 1 }, { unique: true, name: "code_unique" });
serviceSchema.index({ active: 1, category: 1 }, { name: "active_category" });

export type ServiceAttrs = InferSchemaType<typeof serviceSchema>;

// `models.Service` survives hot reloads, so the model is not compiled twice.
export const Service: Model<ServiceAttrs> =
  (models.Service as Model<ServiceAttrs> | undefined) ?? model<ServiceAttrs>("Service", serviceSchema);
