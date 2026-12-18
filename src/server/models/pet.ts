import { model, models, Schema, type InferSchemaType, type Model } from "mongoose";
import { normalizeChipNumber, PET_SEXES, PET_SPECIES } from "@/shared/schemas/pet";

const petSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "Owner", required: true },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 200 },
    species: { type: String, enum: PET_SPECIES, required: true },
    breed: { type: String, trim: true, maxlength: 100 },
    sex: { type: String, enum: PET_SEXES, required: true, default: "unknown" },
    dateOfBirth: { type: Date },
    // The current weight (TASK § 3.4): written by direct pet updates and the current-weight service only.
    weightKg: {
      type: Number,
      required: true,
      validate: { validator: (value: number) => Number.isFinite(value) && value > 0, message: "weightKg must be greater than 0" },
    },
    coloring: { type: String, trim: true, maxlength: 100 },
    // No default, and a blank value is never persisted: the partial unique index below indexes the
    // empty string, so "no chip" must be an absent field. The setter makes `""`, whitespace and
    // `null` absent for every document write; updates `$unset` explicitly (pet-service).
    chipNumber: { type: String, maxlength: 50, set: (value: unknown) => normalizeChipNumber(value) },
    tattooNumber: { type: String, trim: true, maxlength: 100 },
    // Soft delete (DB-3): `deletedAt` is the marker, `isDeleted` its mirror for the partial unique index.
    // Only `softDeletePatch` (db/soft-delete.ts) writes them after creation; never set one without the other.
    deletedAt: { type: Date, default: null },
    isDeleted: { type: Boolean, required: true, default: false },
  },
  { timestamps: true },
);

// DB-2: `Pet.name`, `Pet.ownerId` and `Pet.chipNumber` (unique among non-deleted pets, partial index).
// Created at start-up through `registerModel` (db/models.ts); keep the default `autoIndex`.
petSchema.index({ name: 1 }, { name: "name_idx" });
petSchema.index({ ownerId: 1 }, { name: "ownerId_idx" });
petSchema.index(
  { chipNumber: 1 },
  {
    name: "chipNumber_unique_active",
    unique: true,
    partialFilterExpression: { isDeleted: false, chipNumber: { $type: "string" } },
  },
);

export type PetAttrs = InferSchemaType<typeof petSchema>;

// `models.Pet` survives hot reloads, so the model is not compiled twice.
export const Pet: Model<PetAttrs> = (models.Pet as Model<PetAttrs> | undefined) ?? model<PetAttrs>("Pet", petSchema);
