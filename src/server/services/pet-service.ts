import type { QueryFilter, UpdateQuery } from "mongoose";
import type { Actor } from "@/server/auth/actor";
import { assertActionAllowed, assertRoleCan, scopeFilter } from "@/server/auth/policy";
import { connectDb } from "@/server/db/connect";
import { notDeleted, softDeletePatch } from "@/server/db/soft-delete";
import { ConflictError, NotFoundError, ValidationError } from "@/server/http/errors";
import { Appointment } from "@/server/models/appointment";
import { Owner } from "@/server/models/owner";
import { Pet, type PetAttrs } from "@/server/models/pet";
import { TERMINAL } from "@/shared/appointment-status";
import { paginated, type Paginated } from "@/shared/pagination";
import {
  normalizeChipNumber,
  type CreatePetInput,
  type ListPetsQuery,
  type PetSex,
  type PetSpecies,
  type UpdatePetInput,
} from "@/shared/schemas/pet";

/** The pet as the API returns it: an allow-list, never the stored document. */
export interface PetView {
  id: string;
  ownerId: string;
  name: string;
  species: PetSpecies;
  breed?: string;
  sex: PetSex;
  /** ISO UTC. */
  dateOfBirth?: string;
  /** The current weight in kilograms (TASK § 3.4). */
  weightKg: number;
  coloring?: string;
  chipNumber?: string;
  tattooNumber?: string;
  createdAt: string;
  updatedAt: string;
}

/** What historical records resolve through `getIncludingDeleted`: the view plus the soft-delete marker. */
export interface PetRecordView extends PetView {
  deletedAt: string | null;
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;

type PetRecord = PetAttrs & { _id: unknown; createdAt?: Date; updatedAt?: Date };

function toView(pet: PetRecord): PetView {
  const view: PetView = {
    id: String(pet._id),
    ownerId: String(pet.ownerId),
    name: pet.name,
    species: pet.species,
    sex: pet.sex,
    weightKg: pet.weightKg,
    createdAt: (pet.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (pet.updatedAt ?? new Date(0)).toISOString(),
  };
  if (pet.breed) view.breed = pet.breed;
  if (pet.dateOfBirth) view.dateOfBirth = pet.dateOfBirth.toISOString();
  if (pet.coloring) view.coloring = pet.coloring;
  if (pet.chipNumber) view.chipNumber = pet.chipNumber;
  if (pet.tattooNumber) view.tattooNumber = pet.tattooNumber;
  return view;
}

/** A user-typed search text is matched literally, never as a regular expression. */
function containsText(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

/** Default queries: not soft-deleted and inside the actor's scope (a Pet Owner sees only their own pets). */
function visibleById(actor: Actor, id: string): QueryFilter<PetAttrs> {
  return { $and: [{ _id: id }, notDeleted, scopeFilter(actor, "pet")] };
}

/** A body reference to a missing or soft-deleted owner is a 400 on `ownerId` (TASK § 5.4 step 3). */
async function assertOwnerExists(ownerId: string): Promise<void> {
  const owner = await Owner.exists({ $and: [{ _id: ownerId }, notDeleted] });
  if (!owner) throw new ValidationError({ ownerId: ["Owner does not exist"] });
}

/** Translates the unique-index violation on `chipNumber` into a 409 (TASK § 5.4 step 7). */
async function chipUniqueOr409<T>(chipNumber: string | undefined, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if ((error as { code?: unknown }).code === 11000) {
      throw new ConflictError(
        chipNumber === undefined
          ? "Chip number is already assigned to another pet"
          : `Chip number "${chipNumber}" is already assigned to another pet`,
      );
    }
    throw error;
  }
}

export async function list(actor: Actor, query: ListPetsQuery): Promise<Paginated<PetView>> {
  assertRoleCan(actor, "pet:read");
  await connectDb();

  const and: QueryFilter<PetAttrs>[] = [notDeleted, scopeFilter(actor, "pet")];
  if (query.ownerId !== undefined) and.push({ ownerId: query.ownerId });
  if (query.q !== undefined) {
    and.push({ $or: [{ name: containsText(query.q) }, { chipNumber: containsText(query.q) }] });
  }
  const filter: QueryFilter<PetAttrs> = { $and: and };

  const [items, total] = await Promise.all([
    Pet.find(filter)
      .sort({ name: 1, _id: 1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    Pet.countDocuments(filter),
  ]);
  return paginated(items.map(toView), total, query);
}

export async function get(actor: Actor, id: string): Promise<PetView> {
  assertRoleCan(actor, "pet:read");
  await connectDb();
  const pet = await Pet.findOne(visibleById(actor, id)).lean();
  if (!pet) throw new NotFoundError();
  return toView(pet);
}

export async function create(actor: Actor, input: CreatePetInput): Promise<PetView> {
  assertRoleCan(actor, "pet:create");
  await connectDb();
  await assertOwnerExists(input.ownerId);

  // Defence in depth for the "no chip is absent" contract: the schema already normalised the value.
  const { chipNumber: rawChip, ...fields } = input;
  const chipNumber = normalizeChipNumber(rawChip);
  const document: Record<string, unknown> = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
  if (chipNumber !== undefined) document.chipNumber = chipNumber;

  const pet = await chipUniqueOr409(chipNumber, () => Pet.create(document));
  return toView(pet.toObject());
}

/**
 * Order (TASK § 5.4): role-level (403), body already validated (400), scoped load (404), then the
 * action-specific rule (403: a Veterinarian may write `weightKg` only), then the write (409 on a
 * duplicate chip). `null` clears an optional field with `$unset`; an unset chip is never `$set` to `""`.
 */
export async function update(actor: Actor, id: string, input: UpdatePetInput): Promise<PetView> {
  assertRoleCan(actor, "pet:update");
  await connectDb();

  const visible = visibleById(actor, id);
  if (!(await Pet.exists(visible))) throw new NotFoundError();

  const fields = Object.entries(input).filter(([, value]) => value !== undefined);
  assertActionAllowed(actor, "pet:update-field", { fields: fields.map(([key]) => key) });

  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  let chipNumber: string | undefined;
  for (const [key, value] of fields) {
    if (key === "chipNumber") {
      chipNumber = normalizeChipNumber(value);
      if (chipNumber === undefined) unset.chipNumber = 1;
      else set.chipNumber = chipNumber;
    } else if (value === null) {
      unset[key] = 1;
    } else {
      set[key] = value;
    }
  }
  const patch: UpdateQuery<PetAttrs> = {};
  if (Object.keys(set).length > 0) patch.$set = set;
  if (Object.keys(unset).length > 0) patch.$unset = unset;

  const pet = await chipUniqueOr409(chipNumber, () =>
    Pet.findOneAndUpdate(visible, patch, { returnDocument: "after", runValidators: true }).lean(),
  );
  if (!pet) throw new NotFoundError();
  return toView(pet);
}

/**
 * Soft delete (DB-3, rule 12): sets `deletedAt` and its mirror `isDeleted` together; the document
 * stays and the chip number becomes reusable. Order (TASK § 5.4): role-level permission (403) -> scoped
 * existence (404, so a repeated delete stays 404) -> open-appointment guard (409: a pet with an
 * appointment that is not `Closed`/`Cancelled` cannot be deleted) -> write. The owner's cascade
 * lives in `owner-service.remove`.
 *
 * Known limitation (no transactions, DB-5): a booking racing with this delete can still insert an
 * appointment for the pet that was just deleted; `appointmentService.create` checks the pet at booking
 * time only. The appointment keeps resolving the pet's name (rule 12).
 */
export async function remove(actor: Actor, id: string): Promise<void> {
  assertRoleCan(actor, "pet:delete");
  await connectDb();

  if (!(await Pet.exists(visibleById(actor, id)))) throw new NotFoundError();
  if (await Appointment.exists({ petId: id, status: { $nin: [...TERMINAL] } })) {
    throw new ConflictError("Pet has an appointment that is not closed or cancelled");
  }

  const result = await Pet.updateOne(visibleById(actor, id), softDeletePatch(new Date()));
  // Deleted by a concurrent request between the check and the write: the same 404 as a repeated delete.
  if (result.matchedCount === 0) throw new NotFoundError();
}

/**
 * Historical resolution (rule 12): appointments keep resolving their pet after a soft delete. Not
 * scoped and not an endpoint; callers pass an id they already hold. `null` for an unknown or
 * malformed id.
 */
export async function getIncludingDeleted(id: string): Promise<PetRecordView | null> {
  if (!OBJECT_ID.test(id)) return null;
  await connectDb();
  const pet = await Pet.findById(id).lean();
  if (!pet) return null;
  return { ...toView(pet), deletedAt: pet.deletedAt ? pet.deletedAt.toISOString() : null };
}

/**
 * Writes the pet's current weight (TASK § 3.4) without an actor: the caller (Increment 14, after the
 * "latest non-cancelled appointment" rule) has already decided that the weight applies. Returns
 * `false` when the pet is unknown or soft-deleted. The only writers of `Pet.weightKg` are this
 * function and `update`.
 */
export async function setCurrentWeight(petId: string, kg: number): Promise<boolean> {
  if (!Number.isFinite(kg) || kg <= 0) throw new RangeError("weightKg must be greater than 0");
  if (!OBJECT_ID.test(petId)) return false;
  await connectDb();
  const result = await Pet.updateOne({ $and: [{ _id: petId }, notDeleted] }, { $set: { weightKg: kg } });
  return result.matchedCount > 0;
}

export const petService = { list, get, create, update, remove, getIncludingDeleted, setCurrentWeight };
