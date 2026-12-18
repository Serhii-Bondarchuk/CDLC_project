import type { QueryFilter } from "mongoose";
import type { Actor } from "@/server/auth/actor";
import { assertRoleCan } from "@/server/auth/policy";
import { flushAllOutboxes } from "@/server/audit/outbox";
import { connectDb } from "@/server/db/connect";
import { AuditLog, type AuditLogAttrs } from "@/server/models/audit-log";
import { paginated, type Paginated } from "@/shared/pagination";
import type { ListAuditLogQuery } from "@/shared/schemas/audit";

/** An audit row as the API returns it (Administrator only). `from` / `to` are `string | number | null`. */
export interface AuditLogView {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  field?: string;
  from?: string | number | null;
  to?: string | number | null;
  reason?: string;
  actorId: string;
  actorRole: string;
  /** ISO UTC. */
  at: string;
}

type AuditLogRecord = AuditLogAttrs & { _id: unknown };

function toView(row: AuditLogRecord): AuditLogView {
  const view: AuditLogView = {
    id: String(row._id),
    entityType: row.entityType,
    entityId: String(row.entityId),
    action: row.action,
    actorId: String(row.actorId),
    actorRole: row.actorRole,
    at: row.at.toISOString(),
  };
  if (row.field != null) view.field = row.field;
  if (row.from !== undefined) view.from = row.from as string | number | null;
  if (row.to !== undefined) view.to = row.to as string | number | null;
  if (row.reason != null) view.reason = row.reason;
  return view;
}

/**
 * Lists the audit log, newest first. Flushes every outbox first (lazy flush), so an entry stuck
 * there by a crash is visible; a flush that fails does not fail the read.
 */
export async function list(actor: Actor, query: ListAuditLogQuery): Promise<Paginated<AuditLogView>> {
  assertRoleCan(actor, "auditLog:read");
  await connectDb();
  await flushAllOutboxes();

  const filter: QueryFilter<AuditLogAttrs> = {};
  if (query.entityType !== undefined) filter.entityType = query.entityType;
  if (query.entityId !== undefined) filter.entityId = query.entityId;
  if (query.actorId !== undefined) filter.actorId = query.actorId;
  if (query.from !== undefined || query.to !== undefined) {
    filter.at = {
      ...(query.from !== undefined ? { $gte: query.from } : {}),
      ...(query.to !== undefined ? { $lte: query.to } : {}),
    };
  }

  const [rows, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ at: -1, _id: -1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);
  return paginated(rows.map(toView), total, query);
}

export const auditService = { list };
