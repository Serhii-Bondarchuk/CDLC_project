import type { AppointmentStatus } from "@/shared/appointment-status";
import { ROLES, type Role } from "@/shared/roles";
import { edgesFrom, findEdge, type Edge } from "./edges";
import { GUARDS, type AppointmentSnapshot, type GuardName } from "./guards";

/** The part of the authenticated actor the state machine needs (structurally compatible with `Actor`). */
export interface TransitionActor {
  role: Role;
  employeeId?: string;
}

export type FailureCode = "NO_EDGE" | "FORBIDDEN" | "REASON_REQUIRED" | "GUARD_FAILED";

export interface TransitionFailure {
  code: FailureCode;
  /** The TASK § 5.4 status of this failure: no edge and guard 409, role 403, reason 400. */
  httpStatus: 400 | 403 | 409;
  /** Set for `GUARD_FAILED`. */
  guard?: GuardName;
  message: string;
}

export type Evaluation =
  | {
      ok: true;
      edge: Edge;
      /** The trimmed reason, present when the edge requires one. */
      reason?: string;
    }
  | { ok: false; failure: TransitionFailure };

function fail(code: FailureCode, httpStatus: TransitionFailure["httpStatus"], message: string, guard?: GuardName): Evaluation {
  return { ok: false, failure: guard ? { code, httpStatus, guard, message } : { code, httpStatus, message } };
}

/** Role and assignment: may this actor take the edge at all, data guards ignored? */
function actorMayTake(edge: Edge, snapshot: AppointmentSnapshot, actor: TransitionActor): boolean {
  if (!edge.roles.includes(actor.role)) return false;
  if (edge.requiresAssignment && actor.role === ROLES.VETERINARIAN) {
    return Boolean(actor.employeeId) && actor.employeeId === snapshot.doctorId;
  }
  return true;
}

/**
 * Decides whether `actor` may move the appointment to `to`, in the TASK § 5.4 order (a)-(d):
 * (a) no edge -> `NO_EDGE` 409, (b) role not allowed -> `FORBIDDEN` 403, (c) required reason blank ->
 * `REASON_REQUIRED` 400, (d) data guards in table order -> `GUARD_FAILED` 409. The compare-and-set
 * (e) belongs to the persistence step.
 *
 * The assignment check in (b) is defence in depth: through HTTP an unassigned Veterinarian is already
 * answered with 404 by the scoped fetch, so that branch is unreachable from a request.
 */
export function evaluate(
  snapshot: AppointmentSnapshot,
  to: AppointmentStatus,
  actor: TransitionActor,
  reason?: string | null,
): Evaluation {
  const edge = findEdge(snapshot.status, to);
  if (!edge) return fail("NO_EDGE", 409, `Cannot move an appointment from ${snapshot.status} to ${to}`);

  if (!actorMayTake(edge, snapshot, actor)) {
    const message = edge.roles.includes(actor.role)
      ? "Only the assigned veterinarian may do this"
      : `Your role may not move an appointment from ${edge.from} to ${edge.to}`;
    return fail("FORBIDDEN", 403, message);
  }

  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (edge.requiresReason && trimmed.length === 0) return fail("REASON_REQUIRED", 400, "A reason is required");

  for (const name of edge.guards) {
    const guard = GUARDS[name];
    if (!guard.check(snapshot)) return fail("GUARD_FAILED", 409, guard.message, name);
  }

  return edge.requiresReason ? { ok: true, edge, reason: trimmed } : { ok: true, edge };
}

/**
 * The edges out of the current status that this actor may take by role and assignment. Data guards and
 * the reason are deliberately ignored: they decide whether an action succeeds, not whether it is
 * offered (the UI shows a blocked action with the server's message, UI-4).
 */
export function listAllowed(snapshot: AppointmentSnapshot, actor: TransitionActor): Edge[] {
  return edgesFrom(snapshot.status).filter((edge) => actorMayTake(edge, snapshot, actor));
}
