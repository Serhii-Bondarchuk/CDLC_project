import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";
import { isValidPhone } from "@/shared/phone";

const ownerSchema = new Schema(
  {
    fullName: { type: String, required: true, trim: true, minlength: 1, maxlength: 200 },
    // Stored normalised (`normalizePhone`); the validator mirrors the Zod rule.
    phone: {
      type: String,
      required: true,
      validate: { validator: isValidPhone, message: "phone must be normalised, with 7 to 15 digits" },
    },
    email: { type: String, trim: true, lowercase: true, maxlength: 254 },
    // Soft delete (DB-3): `deletedAt` is the marker, `isDeleted` its mirror for filters and partial indexes.
    // Only `softDeletePatch` (db/soft-delete.ts) writes them after creation.
    deletedAt: { type: Date, default: null },
    isDeleted: { type: Boolean, required: true, default: false },
  },
  { timestamps: true },
);

// DB-2: `Owner.phone` and `Owner.fullName` are indexed. Created at start-up through `registerModel` (db/models.ts).
ownerSchema.index({ phone: 1 }, { name: "phone_idx" });
ownerSchema.index({ fullName: 1 }, { name: "fullName_idx" });

export type OwnerAttrs = InferSchemaType<typeof ownerSchema>;

// `models.Owner` survives hot reloads, so the model is not compiled twice.
export const Owner: Model<OwnerAttrs> =
  (models.Owner as Model<OwnerAttrs> | undefined) ?? model<OwnerAttrs>("Owner", ownerSchema);
