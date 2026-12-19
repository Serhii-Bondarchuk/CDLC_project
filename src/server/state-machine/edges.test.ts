import { describe, expect, it } from "vitest";
import { STATUS, STATUSES } from "@/shared/appointment-status";
import { ROLES } from "@/shared/roles";
import { EDGE_IDS, EDGES, edgesFrom, findEdge } from "./edges";
import { GUARD, GUARDS } from "./guards";

const { ADMINISTRATOR: ADMIN, VETERINARIAN: VET } = ROLES;

/** TASK § 4.3, transcribed row by row: id, from, to, roles, assignment, reason, guards. */
const TABLE = [
  ["T1", STATUS.APPOINTMENT, STATUS.CHECK_IN, [ADMIN], false, false, [GUARD.DOCTOR_IS_SET]],
  ["T2", STATUS.CHECK_IN, STATUS.IN_PROGRESS, [VET, ADMIN], true, false, []],
  ["T3", STATUS.IN_PROGRESS, STATUS.READY, [VET], true, false, [GUARD.DIAGNOSIS_NOT_EMPTY]],
  ["T4", STATUS.READY, STATUS.PAID, [ADMIN], false, false, [GUARD.BALANCE_IS_ZERO]],
  ["T5", STATUS.PAID, STATUS.CLOSED, [ADMIN], false, false, []],
  ["T6", STATUS.IN_PROGRESS, STATUS.ON_HOLD, [VET, ADMIN], true, false, []],
  ["T7", STATUS.ON_HOLD, STATUS.IN_PROGRESS, [VET, ADMIN], true, false, []],
  ["T8", STATUS.APPOINTMENT, STATUS.CANCELLED, [ADMIN], false, true, [GUARD.NO_MONEY_HELD]],
  ["T9", STATUS.CHECK_IN, STATUS.CANCELLED, [ADMIN], false, true, [GUARD.NO_MONEY_HELD]],
  ["R1", STATUS.CHECK_IN, STATUS.APPOINTMENT, [ADMIN], false, true, []],
  ["R2", STATUS.IN_PROGRESS, STATUS.CHECK_IN, [ADMIN], false, true, []],
  ["R3", STATUS.READY, STATUS.IN_PROGRESS, [ADMIN], false, true, [GUARD.NO_MONEY_HELD]],
  ["R4", STATUS.PAID, STATUS.READY, [ADMIN], false, true, []],
] as const;

describe("EDGES", () => {
  it("is exactly the 13 edges of TASK § 4.3, in order", () => {
    expect(EDGES).toHaveLength(13);
    expect(EDGES.map((edge) => edge.id)).toEqual([...EDGE_IDS]);
    expect(
      EDGES.map((edge) => [edge.id, edge.from, edge.to, edge.roles, edge.requiresAssignment, edge.requiresReason, edge.guards]),
    ).toEqual(TABLE.map((row) => row.map((cell) => (Array.isArray(cell) ? [...cell] : cell))));
  });

  it("has one edge per ordered status pair", () => {
    const pairs = EDGES.map((edge) => `${edge.from}>${edge.to}`);
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it("only uses known statuses and known guards", () => {
    for (const edge of EDGES) {
      expect(STATUSES).toContain(edge.from);
      expect(STATUSES).toContain(edge.to);
      for (const guard of edge.guards) expect(GUARDS[guard]).toBeDefined();
    }
  });

  it("never lets the Pet Owner take an edge", () => {
    for (const edge of EDGES) expect(edge.roles).not.toContain(ROLES.PET_OWNER);
  });

  it("makes every rollback and cancellation Administrator-only with a reason", () => {
    for (const edge of EDGES.filter((candidate) => candidate.id.startsWith("R") || candidate.to === STATUS.CANCELLED)) {
      expect(edge.roles).toEqual([ADMIN]);
      expect(edge.requiresReason).toBe(true);
    }
  });

  it("makes T3 the assigned Veterinarian's alone, with the diagnosis guard", () => {
    const t3 = EDGES.find((edge) => edge.id === "T3");
    expect(t3?.roles).toEqual([VET]);
    expect(t3?.requiresAssignment).toBe(true);
    expect(t3?.guards).toEqual([GUARD.DIAGNOSIS_NOT_EMPTY]);
  });

  it("puts the no-money guard on R3, T8 and T9 and nowhere else", () => {
    const withGuard = EDGES.filter((edge) => edge.guards.includes(GUARD.NO_MONEY_HELD)).map((edge) => edge.id);
    expect(withGuard).toEqual(["T8", "T9", "R3"]);
  });

  it("leaves no way out of the terminal statuses and none into OnHold except from InProgress (rules 4, 6)", () => {
    expect(edgesFrom(STATUS.CLOSED)).toEqual([]);
    expect(edgesFrom(STATUS.CANCELLED)).toEqual([]);
    expect(EDGES.filter((edge) => edge.to === STATUS.ON_HOLD).map((edge) => edge.from)).toEqual([STATUS.IN_PROGRESS]);
    expect(edgesFrom(STATUS.ON_HOLD).map((edge) => edge.to)).toEqual([STATUS.IN_PROGRESS]);
  });

  it("reaches Cancelled only from Appointment and CheckIn (rule 5)", () => {
    expect(EDGES.filter((edge) => edge.to === STATUS.CANCELLED).map((edge) => edge.from)).toEqual([STATUS.APPOINTMENT, STATUS.CHECK_IN]);
  });

  it("is read-only", () => {
    expect(Object.isFrozen(EDGES)).toBe(true);
    for (const edge of EDGES) {
      expect(Object.isFrozen(edge)).toBe(true);
      expect(Object.isFrozen(edge.roles)).toBe(true);
      expect(Object.isFrozen(edge.guards)).toBe(true);
    }
    expect(() => (EDGES as unknown as unknown[]).push({})).toThrow();
  });

  it("finds an edge by its status pair", () => {
    expect(findEdge(STATUS.READY, STATUS.PAID)?.id).toBe("T4");
    expect(findEdge(STATUS.PAID, STATUS.READY)?.id).toBe("R4");
    expect(findEdge(STATUS.APPOINTMENT, STATUS.PAID)).toBeUndefined();
  });
});
