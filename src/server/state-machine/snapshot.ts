import type { AppointmentStatus } from "@/shared/appointment-status";
import type { Edge, EdgeId } from "./edges";
import { GUARDS, type AppointmentSnapshot } from "./guards";

/**
 * Pure helpers shared by the transition service and the appointment view mapper. They live apart from
 * `transition.ts` (which imports Mongoose and the appointment service) so that the view mapper can use
 * them without an import cycle and without pulling the database into unit tests.
 */

/** What `snapshotOf` reads from a stored appointment: structural, so no model or view type is imported. */
export interface SnapshotSource {
  status: string;
  doctorId?: unknown;
  diagnosis?: string | null;
  total: number;
  paidAmount: number;
}

/** What the pure state machine reads from a stored appointment. */
export function snapshotOf(record: SnapshotSource): AppointmentSnapshot {
  return {
    status: record.status as AppointmentStatus,
    doctorId: record.doctorId ? String(record.doctorId) : null,
    diagnosis: record.diagnosis ?? null,
    total: record.total,
    paidAmount: record.paidAmount,
  };
}

/**
 * The message of the first data guard of `edge` that currently fails, else `null`. It is the text the
 * 409 of `evaluate` carries, but it never calls `evaluate`: that checks the reason before the guards, so
 * an edge that needs a reason would answer "reason required" and hide a failing guard.
 */
export function blockedReasonOf(snapshot: AppointmentSnapshot, edge: Edge): string | null {
  for (const name of edge.guards) {
    const guard = GUARDS[name];
    if (!guard.check(snapshot)) return guard.message;
  }
  return null;
}

const ROLLBACK_IDS: readonly EdgeId[] = ["R1", "R2", "R3", "R4"];

/** Rollbacks R1-R4 move an appointment backwards (Administrator only); cancellations T8/T9 are not rollbacks. */
export function isRollback(edge: Edge): boolean {
  return ROLLBACK_IDS.includes(edge.id);
}
