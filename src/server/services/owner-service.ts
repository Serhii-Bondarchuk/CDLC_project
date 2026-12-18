import type { QueryFilter, UpdateQuery } from "mongoose";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan, scopeFilter } from "@/server/auth/policy";
import { connectDb } from "@/server/db/connect";
import { notDeleted, softDeletePatch } from "@/server/db/soft-delete";
import { NotFoundError } from "@/server/http/errors";
import { Owner, type OwnerAttrs } from "@/server/models/owner";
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
 * Soft delete (DB-3): sets `deletedAt` and `isDeleted`; the document and every reference to it stay.
 * A repeated delete is a 404 like any other soft-deleted owner. The cascade to the owner's pets and
 * the open-appointment guard (rule 12) are added by Increment 15.
 */
export async function remove(actor: Actor, id: string): Promise<void> {
  assertRoleCan(actor, "owner:delete");
  await connectDb();
  const result = await Owner.updateOne(visibleById(actor, id), softDeletePatch(new Date()));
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
