import { describe, expect, it } from "vitest";
import { STATUS, STATUSES, type AppointmentStatus } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { EDGES, type Edge } from "./edges";
import { evaluate, listAllowed, type Evaluation, type TransitionActor, type TransitionFailure } from "./evaluate";
import { GUARD, type AppointmentSnapshot, type GuardName } from "./guards";

const DOCTOR_ID = "64b000000000000000000001";
const OTHER_VET_ID = "64b000000000000000000002";
const ADMIN_ID = "64b000000000000000000003";

const admin: TransitionActor = { role: ROLES.ADMINISTRATOR, employeeId: ADMIN_ID };
const assignedVet: TransitionActor = { role: ROLES.VETERINARIAN, employeeId: DOCTOR_ID };
const otherVet: TransitionActor = { role: ROLES.VETERINARIAN, employeeId: OTHER_VET_ID };
const owner: TransitionActor = { role: ROLES.PET_OWNER };

/** A snapshot in `status` that satisfies every data guard of every edge out of it. */
function passing(status: AppointmentStatus, overrides: Partial<AppointmentSnapshot> = {}): AppointmentSnapshot {
  return { status, doctorId: DOCTOR_ID, diagnosis: "Otitis externa", total: 0, paidAmount: 0, ...overrides };
}

/** The same snapshot with exactly one guard broken. */
function failing(status: AppointmentStatus, guard: GuardName): AppointmentSnapshot {
  switch (guard) {
    case GUARD.DOCTOR_IS_SET:
      return passing(status, { doctorId: undefined });
    case GUARD.DIAGNOSIS_NOT_EMPTY:
      return passing(status, { diagnosis: "   " });
    case GUARD.BALANCE_IS_ZERO:
      return passing(status, { total: 5000, paidAmount: 4000 });
    case GUARD.NO_MONEY_HELD:
      return passing(status, { paidAmount: 1 });
  }
}

/** Reads naturally in `expect`: the failure of a result that must be one. */
function failureOf(result: Evaluation): TransitionFailure {
  if (result.ok) throw new Error(`expected a failure, got edge ${result.edge.id}`);
  return result.failure;
}

function successOf(result: Evaluation): Edge {
  if (!result.ok) throw new Error(`expected success, got ${result.failure.code}: ${result.failure.message}`);
  return result.edge;
}

function mayTake(edge: Edge, actor: TransitionActor): boolean {
  if (!edge.roles.includes(actor.role)) return false;
  return !(edge.requiresAssignment && actor.role === ROLES.VETERINARIAN && actor.employeeId !== DOCTOR_ID);
}

/** A non-empty reason where one is required, as a caller would send it. */
function reasonFor(edge: Edge): string | undefined {
  return edge.requiresReason ? "Owner called to cancel" : undefined;
}

describe("evaluate: every edge succeeds for each role that may take it", () => {
  for (const edge of EDGES) {
    for (const [label, actor] of [
      ["Administrator", admin],
      ["assigned Veterinarian", assignedVet],
    ] as const) {
      if (!mayTake(edge, actor)) continue;
      it(`${edge.id} ${edge.from} -> ${edge.to} by ${label}`, () => {
        const result = evaluate(passing(edge.from), edge.to, actor, reasonFor(edge));
        expect(successOf(result)).toBe(edge);
      });
    }
  }
});

describe("evaluate: every edge rejects each role that may not take it (FORBIDDEN, 403)", () => {
  for (const edge of EDGES) {
    for (const [label, actor] of [
      ["Administrator", admin],
      ["assigned Veterinarian", assignedVet],
      ["unassigned Veterinarian", otherVet],
      ["Pet Owner", owner],
    ] as const) {
      if (mayTake(edge, actor)) continue;
      it(`${edge.id} ${edge.from} -> ${edge.to} by ${label}`, () => {
        const failure = failureOf(evaluate(passing(edge.from), edge.to, actor, reasonFor(edge)));
        expect(failure).toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });
        expect(failure.guard).toBeUndefined();
        expect(failure.message).not.toBe("");
      });
    }
  }

  it("is FORBIDDEN even when the guards would also fail or the reason is missing (role comes first)", () => {
    const failure = failureOf(evaluate(failing(STATUS.PAID, GUARD.NO_MONEY_HELD), STATUS.READY, assignedVet));
    expect(failure.code).toBe("FORBIDDEN");
    expect(failureOf(evaluate(passing(STATUS.IN_PROGRESS, { diagnosis: "" }), STATUS.READY, admin)).code).toBe("FORBIDDEN");
  });

  it("treats a Veterinarian without an employee id as unassigned", () => {
    const failure = failureOf(evaluate(passing(STATUS.CHECK_IN), STATUS.IN_PROGRESS, { role: ROLES.VETERINARIAN }));
    expect(failure.code).toBe("FORBIDDEN");
  });

  it("treats a Veterinarian as unassigned when the appointment has no doctor", () => {
    const failure = failureOf(evaluate(passing(STATUS.CHECK_IN, { doctorId: undefined }), STATUS.IN_PROGRESS, assignedVet));
    expect(failure.code).toBe("FORBIDDEN");
  });

  it("names the assignment, not the role, when the Veterinarian is simply not the assigned one", () => {
    const failure = failureOf(evaluate(passing(STATUS.IN_PROGRESS), STATUS.READY, otherVet));
    expect(failure.message).toMatch(/assigned veterinarian/i);
  });
});

describe("evaluate: guard failures (GUARD_FAILED, 409) per guarded edge", () => {
  const guarded = EDGES.filter((edge) => edge.guards.length > 0);

  it("covers every guard at least once", () => {
    expect(new Set(guarded.flatMap((edge) => edge.guards))).toEqual(new Set(Object.values(GUARD)));
  });

  for (const edge of guarded) {
    for (const guard of edge.guards) {
      it(`${edge.id} fails on ${guard}`, () => {
        const actor = edge.roles.includes(ROLES.ADMINISTRATOR) ? admin : assignedVet;
        const failure = failureOf(evaluate(failing(edge.from, guard), edge.to, actor, reasonFor(edge)));
        expect(failure).toMatchObject({ code: "GUARD_FAILED", httpStatus: 409, guard });
        expect(failure.message.length).toBeGreaterThan(0);
      });
    }
  }

  it("T1 (Appointment -> CheckIn) needs a doctor", () => {
    const failure = failureOf(evaluate(passing(STATUS.APPOINTMENT, { doctorId: null }), STATUS.CHECK_IN, admin));
    expect(failure.guard).toBe(GUARD.DOCTOR_IS_SET);
  });

  it("T3 with an empty or whitespace-only diagnosis fails; a real one passes", () => {
    for (const diagnosis of [undefined, null, "", "   ", "\n"]) {
      const failure = failureOf(evaluate(passing(STATUS.IN_PROGRESS, { diagnosis }), STATUS.READY, assignedVet));
      expect(failure).toMatchObject({ code: "GUARD_FAILED", guard: GUARD.DIAGNOSIS_NOT_EMPTY });
    }
    expect(evaluate(passing(STATUS.IN_PROGRESS, { diagnosis: " Otitis " }), STATUS.READY, assignedVet).ok).toBe(true);
  });

  it("T3 by the Administrator is FORBIDDEN, not a guard failure, with or without a diagnosis", () => {
    expect(failureOf(evaluate(passing(STATUS.IN_PROGRESS), STATUS.READY, admin)).code).toBe("FORBIDDEN");
    expect(failureOf(evaluate(passing(STATUS.IN_PROGRESS, { diagnosis: "" }), STATUS.READY, admin)).code).toBe("FORBIDDEN");
  });

  it("T4 is blocked while total != paidAmount and allowed when equal (rule 3)", () => {
    const blocked = failureOf(evaluate(passing(STATUS.READY, { total: 5000, paidAmount: 4999 }), STATUS.PAID, admin));
    expect(blocked).toMatchObject({ code: "GUARD_FAILED", httpStatus: 409, guard: GUARD.BALANCE_IS_ZERO });
    expect(failureOf(evaluate(passing(STATUS.READY, { total: 5000, paidAmount: 0 }), STATUS.PAID, admin)).guard).toBe(GUARD.BALANCE_IS_ZERO);
    expect(evaluate(passing(STATUS.READY, { total: 5000, paidAmount: 5000 }), STATUS.PAID, admin).ok).toBe(true);
  });

  it("T4 allows a zero-total appointment with no payments (rule 3)", () => {
    expect(successOf(evaluate(passing(STATUS.READY, { total: 0, paidAmount: 0 }), STATUS.PAID, admin)).id).toBe("T4");
  });

  it.each([
    ["T8", STATUS.APPOINTMENT, STATUS.CANCELLED],
    ["T9", STATUS.CHECK_IN, STATUS.CANCELLED],
  ] as const)("%s refuses a cancellation while paidAmount > 0 (defence in depth)", (_id, from, to) => {
    const failure = failureOf(evaluate(passing(from, { paidAmount: 100 }), to, admin, "Owner moved away"));
    expect(failure).toMatchObject({ code: "GUARD_FAILED", httpStatus: 409, guard: GUARD.NO_MONEY_HELD });
    expect(failure.message).toMatch(/refund/i);
  });

  it("R3 (Ready -> InProgress) is rejected while paidAmount > 0 and names the refund; passes at 0", () => {
    const failure = failureOf(evaluate(passing(STATUS.READY, { total: 5000, paidAmount: 5000 }), STATUS.IN_PROGRESS, admin, "Wrong line item"));
    expect(failure).toMatchObject({ code: "GUARD_FAILED", httpStatus: 409, guard: GUARD.NO_MONEY_HELD });
    expect(failure.message).toBe("Refund the recorded payments first");
    expect(successOf(evaluate(passing(STATUS.READY, { total: 5000, paidAmount: 0 }), STATUS.IN_PROGRESS, admin, "Wrong line item")).id).toBe("R3");
  });

  it("R4 (Paid -> Ready) passes with payments recorded: they are kept", () => {
    const result = evaluate(passing(STATUS.PAID, { total: 5000, paidAmount: 5000 }), STATUS.READY, admin, "Payment recorded in error");
    expect(successOf(result).id).toBe("R4");
  });

  it("checks the data guards in table order after the reason", () => {
    // Both a missing reason and a failing guard: the reason (400) comes first.
    expect(failureOf(evaluate(passing(STATUS.CHECK_IN, { paidAmount: 10 }), STATUS.CANCELLED, admin)).code).toBe("REASON_REQUIRED");
    expect(failureOf(evaluate(passing(STATUS.CHECK_IN, { paidAmount: 10 }), STATUS.CANCELLED, admin, "x")).code).toBe("GUARD_FAILED");
  });
});

describe("evaluate: required reason (REASON_REQUIRED, 400)", () => {
  const withReason = EDGES.filter((edge) => edge.requiresReason);

  it("applies to T8, T9 and R1-R4", () => {
    expect(withReason.map((edge) => edge.id)).toEqual(["T8", "T9", "R1", "R2", "R3", "R4"]);
  });

  for (const edge of withReason) {
    it(`${edge.id} without a reason, with null, empty or blank text`, () => {
      for (const reason of [undefined, null, "", "   ", "\n\t"]) {
        const failure = failureOf(evaluate(passing(edge.from), edge.to, admin, reason));
        expect(failure).toMatchObject({ code: "REASON_REQUIRED", httpStatus: 400 });
        expect(failure.guard).toBeUndefined();
      }
    });

    it(`${edge.id} returns the trimmed reason on success`, () => {
      const result = evaluate(passing(edge.from), edge.to, admin, "  Entered by mistake \n");
      expect(result).toEqual({ ok: true, edge, reason: "Entered by mistake" });
    });
  }

  it("a rollback by a Veterinarian is FORBIDDEN, with or without a reason", () => {
    for (const edge of withReason.filter((candidate) => candidate.id.startsWith("R"))) {
      expect(failureOf(evaluate(passing(edge.from), edge.to, assignedVet, "Because")).code).toBe("FORBIDDEN");
      expect(failureOf(evaluate(passing(edge.from), edge.to, assignedVet)).code).toBe("FORBIDDEN");
    }
  });

  it("is not asked of edges without a requirement; a given reason is not returned for them", () => {
    expect(evaluate(passing(STATUS.CHECK_IN), STATUS.IN_PROGRESS, admin)).toEqual({ ok: true, edge: EDGES.find((edge) => edge.id === "T2") });
    expect(evaluate(passing(STATUS.CHECK_IN), STATUS.IN_PROGRESS, admin, "ignored")).toEqual({ ok: true, edge: EDGES.find((edge) => edge.id === "T2") });
  });
});

describe("evaluate: exhaustive status x status loop (NO_EDGE, 409)", () => {
  const listed = new Set(EDGES.map((edge) => `${edge.from}>${edge.to}`));

  it("rejects every one of the 64 pairs that is not an edge, for every role, with everything else in order", () => {
    let checked = 0;
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        if (listed.has(`${from}>${to}`)) continue;
        for (const actor of [admin, assignedVet, otherVet, owner]) {
          const failure = failureOf(evaluate(passing(from), to, actor, "A reason"));
          expect(failure, `${from} -> ${to} by ${actor.role}`).toMatchObject({ code: "NO_EDGE", httpStatus: 409 });
          checked += 1;
        }
      }
    }
    expect(checked).toBe((STATUSES.length * STATUSES.length - EDGES.length) * 4);
  });

  it("accepts exactly the 13 pairs of the table (for an Administrator or the assigned Veterinarian)", () => {
    const accepted = new Set<string>();
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        const reachable = [admin, assignedVet].some((actor) => evaluate(passing(from), to, actor, "A reason").ok);
        if (reachable) accepted.add(`${from}>${to}`);
      }
    }
    expect(accepted).toEqual(listed);
    expect(accepted.size).toBe(13);
  });

  it("a status never moves to itself", () => {
    for (const status of STATUSES) {
      expect(failureOf(evaluate(passing(status), status, admin, "A reason")).code).toBe("NO_EDGE");
    }
  });

  it.each([
    [STATUS.APPOINTMENT, STATUS.PAID],
    [STATUS.CLOSED, STATUS.PAID],
    [STATUS.CLOSED, STATUS.READY],
    [STATUS.CANCELLED, STATUS.APPOINTMENT],
    [STATUS.CANCELLED, STATUS.CHECK_IN],
    [STATUS.ON_HOLD, STATUS.READY],
    [STATUS.IN_PROGRESS, STATUS.CANCELLED],
    [STATUS.READY, STATUS.CANCELLED],
    [STATUS.APPOINTMENT, STATUS.IN_PROGRESS],
    [STATUS.CHECK_IN, STATUS.ON_HOLD],
  ] as const)("%s -> %s has no edge", (from, to) => {
    expect(failureOf(evaluate(passing(from), to, admin, "A reason")).code).toBe("NO_EDGE");
  });

  it("answers NO_EDGE before the role check (409 beats 403)", () => {
    expect(failureOf(evaluate(passing(STATUS.APPOINTMENT), STATUS.PAID, owner)).code).toBe("NO_EDGE");
  });
});

describe("evaluate: failure shape", () => {
  it("carries code, httpStatus and message, and a guard name only for GUARD_FAILED", () => {
    const noEdge = failureOf(evaluate(passing(STATUS.CLOSED), STATUS.PAID, admin));
    expect(noEdge).toEqual({ code: "NO_EDGE", httpStatus: 409, message: "Cannot move an appointment from Closed to Paid" });
    const reason = failureOf(evaluate(passing(STATUS.PAID), STATUS.READY, admin));
    expect(reason).toEqual({ code: "REASON_REQUIRED", httpStatus: 400, message: "A reason is required" });
  });

  it("does not mutate the snapshot", () => {
    const snapshot = passing(STATUS.READY, { total: 5000, paidAmount: 5000 });
    const copy = { ...snapshot };
    evaluate(snapshot, STATUS.IN_PROGRESS, admin, "x");
    expect(snapshot).toEqual(copy);
  });
});

describe("listAllowed", () => {
  const ids = (snapshot: AppointmentSnapshot, actor: TransitionActor) => listAllowed(snapshot, actor).map((edge) => edge.id);

  it("gives the Administrator T1 and T8 from Appointment, even without a doctor (data guards ignored)", () => {
    expect(ids(passing(STATUS.APPOINTMENT, { doctorId: undefined }), admin)).toEqual(["T1", "T8"]);
  });

  it("gives the Administrator T2, T9 and R1 from CheckIn", () => {
    expect(ids(passing(STATUS.CHECK_IN), admin)).toEqual(["T2", "T9", "R1"]);
  });

  it("gives the Administrator T6 and R2 but never T3 from InProgress", () => {
    expect(ids(passing(STATUS.IN_PROGRESS), admin)).toEqual(["T6", "R2"]);
  });

  it("gives the assigned Veterinarian T3 and T6 from InProgress, and nothing to an unassigned one", () => {
    expect(ids(passing(STATUS.IN_PROGRESS), assignedVet)).toEqual(["T3", "T6"]);
    expect(ids(passing(STATUS.IN_PROGRESS), otherVet)).toEqual([]);
    expect(ids(passing(STATUS.IN_PROGRESS, { doctorId: undefined }), assignedVet)).toEqual([]);
  });

  it("offers T3 even with an empty diagnosis (the guard decides on use, not on listing)", () => {
    expect(ids(passing(STATUS.IN_PROGRESS, { diagnosis: "" }), assignedVet)).toEqual(["T3", "T6"]);
  });

  it("gives T2 from CheckIn and T7 from OnHold to the assigned Veterinarian only", () => {
    expect(ids(passing(STATUS.CHECK_IN), assignedVet)).toEqual(["T2"]);
    expect(ids(passing(STATUS.CHECK_IN), otherVet)).toEqual([]);
    expect(ids(passing(STATUS.ON_HOLD), assignedVet)).toEqual(["T7"]);
    expect(ids(passing(STATUS.ON_HOLD), otherVet)).toEqual([]);
    expect(ids(passing(STATUS.ON_HOLD), admin)).toEqual(["T7"]);
  });

  it("gives the Administrator T4 and R3 from Ready whatever the money (guards ignored); Veterinarians get none", () => {
    expect(ids(passing(STATUS.READY, { total: 5000, paidAmount: 1 }), admin)).toEqual(["T4", "R3"]);
    expect(ids(passing(STATUS.READY), assignedVet)).toEqual([]);
  });

  it("gives the Administrator T5 and R4 from Paid; Veterinarians none", () => {
    expect(ids(passing(STATUS.PAID), admin)).toEqual(["T5", "R4"]);
    expect(ids(passing(STATUS.PAID), assignedVet)).toEqual([]);
  });

  it("gives nothing from Closed or Cancelled", () => {
    for (const status of [STATUS.CLOSED, STATUS.CANCELLED]) {
      for (const actor of [admin, assignedVet, otherVet, owner]) expect(ids(passing(status), actor)).toEqual([]);
    }
  });

  it("gives a Pet Owner nothing in any status", () => {
    for (const status of STATUSES) expect(ids(passing(status), owner)).toEqual([]);
  });

  it("agrees with evaluate: whatever is listed is never NO_EDGE or FORBIDDEN, whatever is not listed from the status is FORBIDDEN", () => {
    for (const status of STATUSES) {
      for (const actor of [admin, assignedVet, otherVet, owner]) {
        const listed = new Set(listAllowed(passing(status), actor).map((edge) => edge.to));
        for (const edge of EDGES.filter((candidate) => candidate.from === status)) {
          const result = evaluate(passing(status), edge.to, actor, "A reason");
          if (listed.has(edge.to)) expect(result.ok).toBe(true);
          else expect(failureOf(result).code).toBe("FORBIDDEN");
        }
      }
    }
  });

  it("returns the table's own edge objects", () => {
    expect(listAllowed(passing(STATUS.PAID), admin)[0]).toBe(EDGES.find((edge) => edge.id === "T5"));
  });
});
