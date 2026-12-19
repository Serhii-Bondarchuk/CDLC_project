import type { QueryFilter, UpdateQuery } from "mongoose";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan, scopeFilter } from "@/server/auth/policy";
import { connectDb } from "@/server/db/connect";
import { notDeleted, softDeletePatch } from "@/server/db/soft-delete";
import { ConflictError, NotFoundError } from "@/server/http/errors";
import { Appointment } from "@/server/models/appointment";
import { Owner, type OwnerAttrs } from "@/server/models/owner";
import { Pet } from "@/server/models/pet";
import { TERMINAL } from "@/shared/appointment-status";
import { normalizePhone } from "@/shared/phone";
import { paginated, type Paginated } from "@/shared/pagination";
import type { CreateOwnerInput, ListOwnersQuery, UpdateOwnerInput } from "@/shared/schemas/owner";

/** The owner as the API returns it: an allow-list, never the stored document. */
export interface OwnerView {
  id: string;
  fullName: string;
  /** Normalised (`normalizePhone`). */
  phone: string;
  email?: string;
  createdAt: string;
  updatedAt: string;
}

/** What historical records resolve through `getIncludingDeleted`: the view plus the soft-delete marker. */
export interface OwnerRecordView extends OwnerView {
  deletedAt: string | null;
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;

type OwnerRecord = OwnerAttrs & { _id: unknown; createdAt?: Date; updatedAt?: Date };

function toView(owner: OwnerRecord): OwnerView {
  const view: OwnerView = {
    id: String(owner._id),
    fullName: owner.fullName,
    phone: owner.phone,
    createdAt: (owner.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (owner.updatedAt ?? new Date(0)).toISOString(),
  };
  if (owner.email) view.email = owner.email;
  return view;
}

/** A user-typed search text is matched literally, never as a regular expression. */
function containsText(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

/** Default queries: not soft-deleted and inside the actor's scope (a Pet Owner sees only their own record). */
function visibleById(actor: Actor, id: string): QueryFilter<OwnerAttrs> {
  return { $and: [{ _id: id }, notDeleted, scopeFilter(actor, "owner")] };
}

export async function list(actor: Actor, query: ListOwnersQuery): Promise<Paginated<OwnerView>> {
  assertRoleCan(actor, "owner:read");
  await connectDb();

  const and: QueryFilter<OwnerAttrs>[] = [notDeleted, scopeFilter(actor, "owner")];
  if (query.q !== undefined) {
    // The name is matched as typed; the phone in canonical form, so "(555) 123" finds "5551234567".
    const matches: QueryFilter<OwnerAttrs>[] = [{ fullName: containsText(query.q) }];
    const phone = normalizePhone(query.q);
    if (phone !== "") matches.push({ phone: containsText(phone) });
    and.push({ $or: matches });
  }
  const filter: QueryFilter<OwnerAttrs> = { $and: and };

  const [items, total] = await Promise.all([
    Owner.find(filter)
      .sort({ fullName: 1, _id: 1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    Owner.countDocuments(filter),
  ]);
  return paginated(items.map(toView), total, query);
}

export async function get(actor: Actor, id: string): Promise<OwnerView> {
  assertRoleCan(actor, "owner:read");
  await connectDb();
  const owner = await Owner.findOne(visibleById(actor, id)).lean();
  if (!owner) throw new NotFoundError();
  return toView(owner);
}

export async function create(actor: Actor, input: CreateOwnerInput): Promise<OwnerView> {
  assertRoleCan(actor, "owner:create");
  await connectDb();
  const owner = await Owner.create(input);
  return toView(owner.toObject());
}

export async function update(actor: Actor, id: string, input: UpdateOwnerInput): Promise<OwnerView> {
  assertRoleCan(actor, "owner:update");
  await connectDb();

  const { email, ...fields } = input;
  const patch: UpdateQuery<OwnerAttrs> = { $set: { ...fields } };
  if (email === null) patch.$unset = { email: 1 };
  else if (email !== undefined) patch.$set = { ...fields, email };

  const owner = await Owner.findOneAndUpdate(visibleById(actor, id), patch, {
    returnDocument: "after",
    runValidators: true,
  }).lean();
  if (!owner) throw new NotFoundError();
  return toView(owner);
}

/**
 * Soft delete (DB-3, rule 12). Order (TASK § 5.4): role-level permission (403) -> scoped existence
 * (404, so a repeated delete stays 404) -> open-appointment guard (409) -> write.
 *
 * The guard: an owner with an appointment that is not `Closed`/`Cancelled` cannot be deleted. Every
 * appointment stores the `ownerId` of its pet (the owner of a pet cannot change), so one query covers
 * all of the owner's pets.
 *
 * The write cascades to the owner's pets first and the owner last, with no transaction (standalone
 * MongoDB, DB-5). Both steps are idempotent: after a failure between them the pets are deleted and the
 * owner is not, and a retry finds no active pet to update and still deletes the owner.
 *
 * Known limitation (no transactions): a booking racing with a delete can insert an appointment for a
 * pet that was just soft-deleted; `appointmentService.create` checks the pet at booking time only. The
 * appointment keeps resolving its names (rule 12).
 */
export async function remove(actor: Actor, id: string): Promise<void> {
  assertRoleCan(actor, "owner:delete");
  await connectDb();

  if (!(await Owner.exists(visibleById(actor, id)))) throw new NotFoundError();
  if (await Appointment.exists({ ownerId: id, status: { $nin: [...TERMINAL] } })) {
    throw new ConflictError("Owner has an appointment that is not closed or cancelled");
  }

  const now = new Date();
  await Pet.updateMany({ $and: [{ ownerId: id }, notDeleted] }, softDeletePatch(now));
  const result = await Owner.updateOne(visibleById(actor, id), softDeletePatch(now));
  // Deleted by a concurrent request between the check and the write: the same 404 as a repeated delete.
  if (result.matchedCount === 0) throw new NotFoundError();
}

/**
 * Historical resolution (rule 12): appointments keep resolving their owner after a soft delete. Not
 * scoped and not an endpoint; callers pass an id they already hold. `null` for an unknown or
 * malformed id.
 */
export async function getIncludingDeleted(id: string): Promise<OwnerRecordView | null> {
  if (!OBJECT_ID.test(id)) return null;
  await connectDb();
  const owner = await Owner.findById(id).lean();
  if (!owner) return null;
  return { ...toView(owner), deletedAt: owner.deletedAt ? owner.deletedAt.toISOString() : null };
}

export const ownerService = { list, get, create, update, remove, getIncludingDeleted };
