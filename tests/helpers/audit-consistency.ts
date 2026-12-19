import mongoose from "mongoose";
import { expect } from "vitest";
import { Appointment } from "@/server/models/appointment";
import { AuditLog } from "@/server/models/audit-log";
import type { AppointmentStatus } from "@/shared/appointment-status";

/** One audit record, wherever it currently lives (outbox or `AuditLog`). */
export interface TrailEntry {
  id: string;
  action: string;
  field?: string;
  from?: unknown;
  to?: unknown;
  reason?: string;
  at: Date;
  source: "outbox" | "auditLog";
}

export interface AuditConsistencyOptions {
  /**
   * The number of audited writes the test itself committed on this appointment (counted from the
   * test's own operation log, NEVER from `version`: booking and clinical edits bump `version` without
   * an audit entry). The trail must contain exactly that many entries.
   */
  expectedEntries?: number;
  /** The status the appointment had when the test started; checks that the status entries chain from it. */
  initialStatus?: AppointmentStatus;
}

interface OutboxEntry {
  entryId: string;
  action: string;
  field?: string;
  from?: unknown;
  to?: unknown;
  reason?: string;
  at: Date;
}

/**
 * The audit trail of an appointment: its outbox entries and its `AuditLog` rows together, each entry
 * once (an entry that was projected but not yet pulled from the outbox exists in both places).
 *
 * Order: by `at` (millisecond resolution, so 30 fast operations can tie), then projected rows before
 * entries still in the outbox (a flush projects the outbox front to back, so whatever is still in the
 * outbox is newer than every projected row), then projected rows by `AuditLog._id` (it grows with
 * insertion, and a flush inserts in outbox order) and outbox entries by their position.
 */
export async function auditTrail(appointmentId: string): Promise<TrailEntry[]> {
  const _id = new mongoose.Types.ObjectId(appointmentId);
  const raw = (await Appointment.collection.findOne({ _id }, { projection: { auditOutbox: 1 } })) as {
    auditOutbox?: OutboxEntry[];
  } | null;
  const rows = await AuditLog.find({ entityType: "Appointment", entityId: _id }).lean();

  const byId = new Map<string, { entry: TrailEntry; tieBreak: string }>();
  (raw?.auditOutbox ?? []).forEach((entry, position) => {
    byId.set(entry.entryId, {
      entry: { ...entry, id: entry.entryId, source: "outbox" },
      tieBreak: `1:${String(position).padStart(8, "0")}`,
    });
  });
  for (const row of rows) {
    byId.set(row.sourceEntryId, {
      entry: { ...row, id: row.sourceEntryId, source: "auditLog" } as TrailEntry,
      tieBreak: `0:${String(row._id)}`, // 24 hex digits: string order is insertion order
    });
  }
  return [...byId.values()]
    .sort((a, b) => a.entry.at.getTime() - b.entry.at.getTime() || (a.tieBreak < b.tieBreak ? -1 : a.tieBreak > b.tieBreak ? 1 : 0))
    .map(({ entry }) => entry);
}

/**
 * Rule 2 / TASK § 6.2 "audit atomicity": a committed status always has its audit record. Asserts that
 * the outbox and `AuditLog` together contain a status entry whose `to` equals the current status
 * (unless the status never changed), that the status entries form an unbroken `from -> to` chain, that
 * no entry appears twice in `AuditLog`, and (when given) that the number of entries equals the number
 * of audited writes the test committed.
 */
export async function assertAuditConsistent(appointmentId: string, options: AuditConsistencyOptions = {}): Promise<void> {
  const _id = new mongoose.Types.ObjectId(appointmentId);
  const current = (await Appointment.collection.findOne({ _id }, { projection: { status: 1 } })) as { status: string } | null;
  expect(current, "the appointment exists").not.toBeNull();

  const trail = await auditTrail(appointmentId);
  const statusEntries = trail.filter((entry) => entry.field === "status");

  const projected = await AuditLog.find({ entityType: "Appointment", entityId: _id }).lean();
  expect(new Set(projected.map((row) => row.sourceEntryId)).size, "no entry is projected twice").toBe(projected.length);

  if (options.initialStatus !== undefined && current?.status === options.initialStatus && statusEntries.length === 0) {
    // The status never changed: nothing to find.
  } else {
    expect(statusEntries.length, `a committed status "${current?.status}" has a status audit entry`).toBeGreaterThan(0);
    expect(statusEntries[statusEntries.length - 1].to, "the last status entry ends at the current status").toBe(current?.status);
  }

  let expectedFrom: unknown = options.initialStatus;
  for (const entry of statusEntries) {
    if (expectedFrom !== undefined) expect(entry.from, "status entries chain without a gap").toBe(expectedFrom);
    expectedFrom = entry.to;
  }

  if (options.expectedEntries !== undefined) {
    expect(trail.length, "one audit entry per committed audited write").toBe(options.expectedEntries);
  }
}
