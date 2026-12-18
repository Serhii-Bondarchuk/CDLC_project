import { z } from "zod";
import { paginationQuerySchema } from "@/shared/pagination";

/** TASK § 3 Pet: `species` and `sex` enums. */
export const PET_SPECIES = ["dog", "cat", "other"] as const;
export const PET_SEXES = ["male", "female", "unknown"] as const;

export type PetSpecies = (typeof PET_SPECIES)[number];
export type PetSex = (typeof PET_SEXES)[number];

const MAX_CHIP_LENGTH = 50;

/**
 * The one canonical form of a chip number: trimmed and upper-case, and **no value at all** (`undefined`)
 * for `null`, `""` or whitespace. The partial unique index on `chipNumber` indexes the empty string, so
 * "no chip" must never reach MongoDB as `""` (Increment 4 spike); every write path normalises with this.
 */
export function normalizeChipNumber(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim().toUpperCase();
  return text === "" ? undefined : text;
}

const name = z
  .string({ error: "Name is required" })
  .trim()
  .min(1, "Name is required")
  .max(200, "Name must be at most 200 characters");

const species = z.enum(PET_SPECIES, { error: "Species must be dog, cat or other" });
const sex = z.enum(PET_SEXES, { error: "Sex must be male, female or unknown" });

/** Kilograms, a positive finite number (TASK § 3, `weightKg > 0`). */
export const weightKg = z
  .number({ error: "Weight must be a number" })
  .positive("Weight must be greater than 0");

/** An optional free-text field: trimmed, at most `max` characters. Blank handling differs per schema. */
function text(label: string, max: number) {
  return z
    .string({ error: `${label} must be text` })
    .trim()
    .max(max, `${label} must be at most ${max} characters`);
}

/** Blank or `null` means "not set": create omits the field. */
const toUnset = (value: string | null): string | undefined => (value === null || value === "" ? undefined : value);
/** Blank or `null` means "clear it": update removes the field. */
const toClear = (value: string | null): string | null => (value === null || value === "" ? null : value);

function optionalText(label: string, max: number) {
  return { create: text(label, max).nullable().transform(toUnset), update: text(label, max).nullable().transform(toClear) };
}

const breed = optionalText("Breed", 100);
const coloring = optionalText("Coloring", 100);
const tattooNumber = optionalText("Tattoo number", 100);

const chipText = z
  .string({ error: "Chip number must be text" })
  .trim()
  .max(MAX_CHIP_LENGTH, `Chip number must be at most ${MAX_CHIP_LENGTH} characters`)
  .nullable();

/** Create: trim, upper-case, blank or `null` become `undefined` (the field is not stored). */
const chipForCreate = chipText.transform(normalizeChipNumber);
/** Update: the same, but blank or `null` become `null` ("clear the chip"), distinct from "not sent". */
const chipForUpdate = chipText.transform((value) => normalizeChipNumber(value) ?? null);

const DATE_MESSAGE = "Enter a valid date, for example 2021-04-30";

/** A calendar date (`YYYY-MM-DD`) or an ISO UTC date-time; stored as a UTC `Date`, never in the future. */
const dateOfBirth = z
  .string({ error: DATE_MESSAGE })
  .trim()
  .refine((value) => z.iso.date().safeParse(value).success || z.iso.datetime({ offset: true }).safeParse(value).success, DATE_MESSAGE)
  .transform((value) => new Date(value))
  .refine((date) => date.getTime() <= Date.now(), "Date of birth cannot be in the future");

const ownerId = z.string({ error: "Owner is required" }).regex(/^[0-9a-fA-F]{24}$/, "Must be a valid id");

export const createPetSchema = z.strictObject({
  ownerId,
  name,
  species,
  breed: breed.create.optional(),
  sex: sex.default("unknown"),
  dateOfBirth: dateOfBirth.optional(),
  weightKg,
  coloring: coloring.create.optional(),
  chipNumber: chipForCreate.optional(),
  tattooNumber: tattooNumber.create.optional(),
});

/**
 * A PATCH never changes `ownerId`. `null` (or a blank text) clears an optional field: `breed`,
 * `dateOfBirth`, `coloring`, `chipNumber`, `tattooNumber`.
 */
export const updatePetSchema = z
  .strictObject({
    name: name.optional(),
    species: species.optional(),
    breed: breed.update.optional(),
    sex: sex.optional(),
    dateOfBirth: dateOfBirth.nullable().optional(),
    weightKg: weightKg.optional(),
    coloring: coloring.update.optional(),
    chipNumber: chipForUpdate.optional(),
    tattooNumber: tattooNumber.update.optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: "Provide at least one field to change",
  });

/** What a Veterinarian may change on a pet (TASK § 2 notes): the current weight and nothing else. */
export const vetUpdatePetSchema = z.strictObject({ weightKg });

export const listPetsQuerySchema = paginationQuerySchema.extend({
  ownerId: ownerId.optional(),
  /** Case-insensitive match on the pet name or the chip number. */
  q: z.string().trim().min(1, "Search text cannot be empty").max(100, "Search text must be at most 100 characters").optional(),
});

export type CreatePetInput = z.output<typeof createPetSchema>;
export type UpdatePetInput = z.output<typeof updatePetSchema>;
export type VetUpdatePetInput = z.output<typeof vetUpdatePetSchema>;
export type ListPetsQuery = z.output<typeof listPetsQuerySchema>;
