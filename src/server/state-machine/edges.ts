import { STATUS, type AppointmentStatus } from "@/shared/appointment-status";
import { ROLES, type Role } from "@/shared/roles";
import { GUARD, type GuardName } from "./guards";

const { ADMINISTRATOR: ADMIN, VETERINARIAN: VET } = ROLES;

export const EDGE_IDS = ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "R1", "R2", "R3", "R4"] as const;

export type EdgeId = (typeof EDGE_IDS)[number];

export interface Edge {
  id: EdgeId;
  from: AppointmentStatus;
  to: AppointmentStatus;
  /** Roles that may take the edge at all. */
  roles: readonly Role[];
  /** A Veterinarian taking this edge must be the appointment's assigned doctor (unreachable through HTTP, see `evaluate`). */
  requiresAssignment: boolean;
  /** A non-blank `reason` is mandatory (rules 2, 5). */
  requiresReason: boolean;
  /** Data guards, checked in this order. */
  guards: readonly GuardName[];
}

function edge(definition: Edge): Edge {
  return Object.freeze({
    ...definition,
    roles: Object.freeze([...definition.roles]),
    guards: Object.freeze([...definition.guards]),
  });
}

/**
 * The only legal transitions (TASK § 4.3), written once. Anything not listed is `NO_EDGE`.
 * Rollbacks (R1-R4) are Administrator-only and need a reason; T3 is the assigned Veterinarian's alone.
 */
export const EDGES: readonly Edge[] = Object.freeze([
  edge({ id: "T1", from: STATUS.APPOINTMENT, to: STATUS.CHECK_IN, roles: [ADMIN], requiresAssignment: false, requiresReason: false, guards: [GUARD.DOCTOR_IS_SET] }),
  edge({ id: "T2", from: STATUS.CHECK_IN, to: STATUS.IN_PROGRESS, roles: [VET, ADMIN], requiresAssignment: true, requiresReason: false, guards: [] }),
  edge({ id: "T3", from: STATUS.IN_PROGRESS, to: STATUS.READY, roles: [VET], requiresAssignment: true, requiresReason: false, guards: [GUARD.DIAGNOSIS_NOT_EMPTY] }),
  edge({ id: "T4", from: STATUS.READY, to: STATUS.PAID, roles: [ADMIN], requiresAssignment: false, requiresReason: false, guards: [GUARD.BALANCE_IS_ZERO] }),
  edge({ id: "T5", from: STATUS.PAID, to: STATUS.CLOSED, roles: [ADMIN], requiresAssignment: false, requiresReason: false, guards: [] }),
  edge({ id: "T6", from: STATUS.IN_PROGRESS, to: STATUS.ON_HOLD, roles: [VET, ADMIN], requiresAssignment: true, requiresReason: false, guards: [] }),
  edge({ id: "T7", from: STATUS.ON_HOLD, to: STATUS.IN_PROGRESS, roles: [VET, ADMIN], requiresAssignment: true, requiresReason: false, guards: [] }),
  edge({ id: "T8", from: STATUS.APPOINTMENT, to: STATUS.CANCELLED, roles: [ADMIN], requiresAssignment: false, requiresReason: true, guards: [GUARD.NO_MONEY_HELD] }),
  edge({ id: "T9", from: STATUS.CHECK_IN, to: STATUS.CANCELLED, roles: [ADMIN], requiresAssignment: false, requiresReason: true, guards: [GUARD.NO_MONEY_HELD] }),
  edge({ id: "R1", from: STATUS.CHECK_IN, to: STATUS.APPOINTMENT, roles: [ADMIN], requiresAssignment: false, requiresReason: true, guards: [] }),
  edge({ id: "R2", from: STATUS.IN_PROGRESS, to: STATUS.CHECK_IN, roles: [ADMIN], requiresAssignment: false, requiresReason: true, guards: [] }),
  edge({ id: "R3", from: STATUS.READY, to: STATUS.IN_PROGRESS, roles: [ADMIN], requiresAssignment: false, requiresReason: true, guards: [GUARD.NO_MONEY_HELD] }),
  edge({ id: "R4", from: STATUS.PAID, to: STATUS.READY, roles: [ADMIN], requiresAssignment: false, requiresReason: true, guards: [] }),
]);

export function findEdge(from: AppointmentStatus, to: AppointmentStatus): Edge | undefined {
  return EDGES.find((candidate) => candidate.from === from && candidate.to === to);
}

export function edgesFrom(from: AppointmentStatus): Edge[] {
  return EDGES.filter((candidate) => candidate.from === from);
}
