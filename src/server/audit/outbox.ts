import { randomUUID } from "node:crypto";
import { Schema, Types, type Model, type QueryFilter, type UpdateQuery } from "mongoose";
import type { Actor } from "@/server/auth/actor";
import { AuditLog } from "@/server/models/audit-log";
import { auditFault } from "./fault";

/**
 * The atomic-write contract of every audited change (TASK § 4.4 rules 2, 9; DB-5), without
 * multi-document transactions:
 *
 * 1. `commitAudited` applies the change and `$push`es its audit entries into the document's embedded
 *    `auditOutbox` in ONE `findOneAndUpdate`. After it returns, the change and its audit record
 *    (an outbox entry) exist together or not at all.
 * 2. `flushOutbox` projects each entry into `AuditLog` (an idempotent upsert on `sourceEntryId`) and
 *    only then `$pull`s it from the outbox. A crash or failure between the steps leaves the entry in
 *    the outbox; it is projected by the next flush, never lost and never duplicated.
 *
 * "Audit record" therefore means an outbox entry or an `AuditLog` row: a committed change always has
 * at least one of them. Later code writes audited data only through `commitAudited`.
 */

export const OUTBOX_FIELD = "auditOutbox";

/** `from` / `to` of an audit entry: status names, amounts in minor units, ids as strings, or null. */
export type AuditValue = string | number | null;

/** One audit record, as embedded in a host document's outbox and later projected into `AuditLog`. */
export interface AuditEntry {
  /** Unique within the outbox and the `sourceEntryId` of the projected row, e.g. `pay:<paymentId>`. */
  entryId: string;
  entityType: string;
  entityId: Types.ObjectId;
  action: string;
  field?: string;
  from?: AuditValue;
  to?: AuditValue;
  reason?: string;
  actorId: Types.ObjectId;
  actorRole: string;
  at: Date;
}

/** Sub-schema for models that host an outbox: `auditOutbox: { type: [auditEntrySchema], default: [] }`. */
export const auditEntrySchema = new Schema<AuditEntry>(
  {
    entryId: { type: String, required: true },
    entityType: { type: String, required: true },
    entityId: { type: Schema.Types.ObjectId, required: true },
    action: { type: String, required: true },
    field: { type: String },
    from: { type: Schema.Types.Mixed },
    to: { type: Schema.Types.Mixed },
    reason: { type: String },
    actorId: { type: Schema.Types.ObjectId, required: true },
    actorRole: { type: String, required: true },
    at: { type: Date, required: true },
  },
  { _id: false },
);

export interface NewAuditEntryInput {
  entityType: string;
  entityId: string | Types.ObjectId;
  action: string;
  field?: string;
  from?: AuditValue;
  to?: AuditValue;
  reason?: string;
  actor: Pick<Actor, "userId" | "role">;
  /** Default: a random UUID. Pass a deterministic id (e.g. `pay:<paymentId>`) when a retry must be idempotent. */
  entryId?: string;
  /** Default: now. */
  at?: Date;
}

function toObjectId(value: string | Types.ObjectId, label: string): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (!/^[0-9a-f]{24}$/i.test(value)) throw new RangeError(`${label} must be a valid ObjectId`);
  return new Types.ObjectId(value);
}

/** Builds an outbox entry; absent optional values are omitted (never stored as `null`). */
export function newAuditEntry(input: NewAuditEntryInput): AuditEntry {
  const entry: AuditEntry = {
    entryId: input.entryId ?? randomUUID(),
    entityType: input.entityType,
    entityId: toObjectId(input.entityId, "entityId"),
    action: input.action,
    actorId: toObjectId(input.actor.userId, "actor.userId"),
    actorRole: input.actor.role,
    at: input.at ?? new Date(),
  };
  if (input.field !== undefined) entry.field = input.field;
  if (input.from !== undefined) entry.from = input.from;
  if (input.to !== undefined) entry.to = input.to;
  if (input.reason !== undefined) entry.reason = input.reason;
  return entry;
}

/** An update pipeline (array of stages), for writes that compute a field from other fields. */
type PipelineUpdate = Record<string, unknown>[];

export interface CommitAuditedOptions<T> {
  model: Model<T>;
  /** Includes the compare-and-set conditions (`status`, `version`, `$expr` bounds ...). */
  filter: QueryFilter<T>;
  /** An operator update (`$set`, `$inc`, ...) or an aggregation pipeline; both receive the entries. */
  update: UpdateQuery<T> | PipelineUpdate;
  entries: readonly AuditEntry[];
}

/**
 * Applies `update` to the one document matching `filter` and appends `entries` to its outbox in the
 * same atomic write. Returns the updated document, or `null` when nothing matched (a compare-and-set
 * miss): then nothing was written, not even an entry.
 */
export async function commitAudited<T>({ model, filter, update, entries }: CommitAuditedOptions<T>) {
  if (entries.length === 0) throw new RangeError("commitAudited needs at least one audit entry");
  const ids = new Set(entries.map((entry) => entry.entryId));
  if (ids.size !== entries.length) throw new RangeError("Audit entry ids must be unique");

  const document = await model.findOneAndUpdate(filter, withEntries(update, entries), {
    returnDocument: "after",
    updatePipeline: Array.isArray(update),
  });
  if (document) await auditFault("afterCommit");
  return document;
}

function withEntries<T>(update: UpdateQuery<T> | PipelineUpdate, entries: readonly AuditEntry[]) {
  if (Array.isArray(update)) {
    // `$literal`: an audit reason that starts with `$` must not be read as a field path.
    return [
      ...update,
      {
        $set: {
          [OUTBOX_FIELD]: { $concatArrays: [{ $ifNull: [`$${OUTBOX_FIELD}`, []] }, { $literal: [...entries] }] },
        },
      },
    ];
  }

  const operators = Object.keys(update);
  if (operators.length === 0 || operators.some((key) => !key.startsWith("$"))) {
    throw new TypeError("commitAudited needs an operator update ($set, $inc, ...) or a pipeline");
  }
  const push = (update.$push ?? {}) as Record<string, unknown>;
  if (OUTBOX_FIELD in push) throw new TypeError(`${OUTBOX_FIELD} is managed by commitAudited`);
  return { ...update, $push: { ...push, [OUTBOX_FIELD]: { $each: [...entries] } } };
}

/**
 * Writes the `AuditLog` row of an entry. Idempotent: an upsert on the unique `sourceEntryId` with
 * `$setOnInsert`, so a repeat (or a parallel projection of the same entry) never duplicates or
 * changes a row. It uses the native collection on purpose: the Mongoose model refuses updates.
 */
export async function projectEntry(entry: AuditEntry): Promise<void> {
  await auditFault("project", { entryId: entry.entryId });
  const { entryId, ...row } = entry;
  try {
    await AuditLog.collection.updateOne(
      { sourceEntryId: entryId },
      { $setOnInsert: { ...row, sourceEntryId: entryId } },
      { upsert: true },
    );
  } catch (error) {
    // Two parallel upserts of the same entry: the loser sees the unique index. The row exists.
    if ((error as { code?: unknown }).code !== 11000) throw error;
  }
}

/**
 * Projects every entry of the document's outbox into `AuditLog`, then removes the projected entries
 * from the outbox (by `entryId`, so entries added concurrently are untouched). If a projection
 * fails, the entries that were projected are still pulled, the failed ones stay, and the first error
 * is rethrown. Safe to repeat and to run in parallel. Does not touch `version` or `updatedAt`.
 */
export async function flushOutbox<T>(model: Model<T>, id: string | Types.ObjectId): Promise<number> {
  const _id = toObjectId(id, "id");
  const host = await model.collection.findOne({ _id }, { projection: { [OUTBOX_FIELD]: 1 } });
  const entries = ((host as { auditOutbox?: AuditEntry[] } | null)?.auditOutbox ?? []) as AuditEntry[];
  if (entries.length === 0) return 0;

  const projected: string[] = [];
  let failure: unknown;
  for (const entry of entries) {
    try {
      await projectEntry(entry);
      projected.push(entry.entryId);
    } catch (error) {
      failure ??= error;
    }
  }
  if (projected.length > 0) {
    // `as never`: the driver types `$pull` against a plain Document and cannot see the array field.
    await model.collection.updateOne({ _id }, { $pull: { auditOutbox: { entryId: { $in: projected } } } } as never);
  }
  if (failure !== undefined) throw failure;
  return projected.length;
}

interface OutboxHost {
  readonly modelName: string;
  pendingIds(): Promise<Types.ObjectId[]>;
  flush(id: Types.ObjectId): Promise<number>;
}

const HOSTS_KEY = Symbol.for("vetclinic.outboxHosts");
const globalStore = globalThis as typeof globalThis & { [HOSTS_KEY]?: Map<string, OutboxHost> };
// On `globalThis`, like the model registry: start-up code and route bundles must agree.
const hosts = (globalStore[HOSTS_KEY] ??= new Map<string, OutboxHost>());

/** Registers a model that has an `auditOutbox` array, so start-up recovery and audit reads flush it. Idempotent by model name. */
export function registerOutboxHost<T>(model: Model<T>): Model<T> {
  hosts.set(model.modelName, {
    modelName: model.modelName,
    async pendingIds() {
      const rows = await model.collection
        .find({ [`${OUTBOX_FIELD}.0`]: { $exists: true } }, { projection: { _id: 1 } })
        .toArray();
      return rows.map((row) => row._id as Types.ObjectId);
    },
    flush: (id) => flushOutbox(model, id),
  });
  return model;
}

export interface FlushAllResult {
  /** Entries projected and removed from outboxes. */
  flushed: number;
  /** Documents whose flush failed; their entries stay in the outbox for the next attempt. */
  failed: number;
}

/**
 * Flushes every outbox of every registered host: the lazy flush of `GET /api/audit-log` and the
 * start-up recovery. A failing document is logged (no entry content) and skipped; it never stops the others.
 */
export async function flushAllOutboxes(): Promise<FlushAllResult> {
  const result: FlushAllResult = { flushed: 0, failed: 0 };
  for (const host of hosts.values()) {
    for (const id of await host.pendingIds()) {
      try {
        result.flushed += await host.flush(id);
      } catch (error) {
        result.failed += 1;
        console.error(
          JSON.stringify({
            level: "error",
            event: "audit_flush_failed",
            model: host.modelName,
            id: String(id),
            name: error instanceof Error ? error.name : typeof error,
          }),
        );
      }
    }
  }
  return result;
}
