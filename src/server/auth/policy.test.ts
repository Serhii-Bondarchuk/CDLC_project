import { afterEach, describe, expect, it } from "vitest";
import { ForbiddenError } from "@/server/http/errors";
import { ROLES, USER_ROLES, type Role } from "@/shared/roles";
import type { Actor } from "./actor";
import * as policyModule from "./policy";
import {
  CLINICAL_FIELDS,
  PERMISSIONS,
  VETERINARIAN_PET_FIELDS,
  assertActionAllowed,
  assertRoleCan,
  assertRoleCanAny,
  clearRegisteredActionRules,
  registerActionRule,
  roleCan,
  scopeFilter,
  type Permission,
  type ScopedResource,
} from "./policy";

const { ADMINISTRATOR: A, VETERINARIAN: V, PET_OWNER: P } = ROLES;

const admin: Actor = { userId: "u-admin", role: A, employeeId: "e-admin" };
const vet: Actor = { userId: "u-vet", role: V, employeeId: "e-vet" };
const owner: Actor = { userId: "u-owner", role: P, ownerId: "o-1" };
const byRole: Record<Role, Actor> = { [A]: admin, [V]: vet, [P]: owner };

/**
 * TASK § 2 permission matrix, restated cell by cell and independently of the implementation.
 * Each entry lists the roles that hold the permission; every other role is denied (a `-` cell).
 */
const EXPECTED: Record<string, readonly Role[]> = {
  // Owners: Administrator C R U D | Veterinarian R | Pet Owner R (own)
  "owner:create": [A],
  "owner:read": [A, V, P],
  "owner:update": [A],
  "owner:delete": [A],
  // Pets: Administrator C R U D | Veterinarian R, U weight | Pet Owner R (own)
  "pet:create": [A],
  "pet:read": [A, V, P],
  "pet:update": [A, V],
  "pet:delete": [A],
  // Appointments (booking, schedule, assignment): Administrator C R U | Veterinarian R | Pet Owner R
  "appointment:create": [A],
  "appointment:read": [A, V, P],
  "appointment:update": [A],
  // Clinical fields: Administrator R | Veterinarian R, U | Pet Owner R diagnosis only
  "appointment:clinical:read": [A, V, P],
  "appointment:clinical:update": [V],
  // Line items: Administrator C R U D | Veterinarian C R U D | Pet Owner R
  "lineItem:create": [A, V],
  "lineItem:read": [A, V, P],
  "lineItem:update": [A, V],
  "lineItem:delete": [A, V],
  // Prescriptions: Administrator R | Veterinarian C R U | Pet Owner R (no delete for anyone)
  "prescription:create": [V],
  "prescription:read": [A, V, P],
  "prescription:update": [V],
  // Payments and refunds: Administrator C R | Veterinarian R | Pet Owner R (never update or delete)
  "payment:create": [A],
  "payment:read": [A, V, P],
  "refund:create": [A],
  "refund:read": [A, V, P],
  // Attachments: Administrator C R D | Veterinarian C R | Pet Owner R
  "attachment:create": [A, V],
  "attachment:read": [A, V, P],
  "attachment:delete": [A],
  // Services and medications: Administrator C R U D | Veterinarian R | Pet Owner -
  "service:create": [A],
  "service:read": [A, V],
  "service:update": [A],
  "service:delete": [A],
  "medication:create": [A],
  "medication:read": [A, V],
  "medication:update": [A],
  "medication:delete": [A],
  // Employees: Administrator C R U D | Veterinarian R (self) | Pet Owner -
  "employee:create": [A],
  "employee:read": [A, V],
  "employee:update": [A],
  "employee:delete": [A],
  // Audit log: Administrator R | others -
  "auditLog:read": [A],
  // Status transitions: the endpoint is open to staff, the edges belong to the state machine
  "transition:post": [A, V],
};

const cells = Object.entries(EXPECTED).flatMap(([permission, allowed]) =>
  USER_ROLES.map((role) => ({ permission: permission as Permission, role, allowed: allowed.includes(role) })),
);

describe("role-level matrix (TASK § 2)", () => {
  it("defines exactly the permissions of the expected matrix, no more and no fewer", () => {
    expect(Object.keys(PERMISSIONS).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(cells)("$permission x $role -> allowed: $allowed", ({ permission, role, allowed }) => {
    expect(roleCan(role, permission)).toBe(allowed);
    const call = () => assertRoleCan(byRole[role], permission);
    if (allowed) expect(call).not.toThrow();
    else expect(call).toThrow(ForbiddenError);
  });

  it("covers every C, R, U, D cell of the resource table (`-` and absent letters are denied)", () => {
    const crud = ["create", "read", "update", "delete"];
    const resources = ["owner", "pet", "service", "medication", "employee", "lineItem", "attachment"];
    for (const resource of resources) {
      for (const action of crud) {
        const key = `${resource}:${action}`;
        const allowed = EXPECTED[key] ?? [];
        for (const role of USER_ROLES) {
          expect(roleCan(role, key as Permission), `${key} for ${role}`).toBe(allowed.includes(role));
        }
      }
    }
  });

  it("never lets the Administrator write a clinical field", () => {
    expect(roleCan(A, "appointment:clinical:update")).toBe(false);
    expect(roleCan(A, "appointment:clinical:read")).toBe(true);
    expect(roleCan(V, "appointment:clinical:update")).toBe(true);
  });

  it("has the Payments-and-refunds row: Administrator C R, Veterinarian R, Pet Owner R, nobody U or D", () => {
    expect(roleCan(A, "payment:create")).toBe(true);
    expect(roleCan(A, "refund:create")).toBe(true);
    expect(roleCan(V, "payment:create")).toBe(false);
    expect(roleCan(V, "refund:create")).toBe(false);
    for (const role of USER_ROLES) {
      expect(roleCan(role, "payment:read")).toBe(true);
      expect(roleCan(role, "refund:read")).toBe(true);
      for (const kind of ["payment", "refund"]) {
        for (const action of ["update", "delete"]) {
          expect(roleCan(role, `${kind}:${action}` as Permission)).toBe(false);
        }
      }
    }
  });

  it("never deletes appointments or prescriptions and never edits attachments", () => {
    for (const role of USER_ROLES) {
      expect(roleCan(role, "appointment:delete" as Permission)).toBe(false);
      expect(roleCan(role, "prescription:delete" as Permission)).toBe(false);
      expect(roleCan(role, "attachment:update" as Permission)).toBe(false);
    }
  });

  it("gives a Pet Owner no staff action at all: only reads, never a write", () => {
    const ownerPermissions = Object.keys(PERMISSIONS).filter((permission) =>
      roleCan(P, permission as Permission),
    );
    expect(ownerPermissions.length).toBeGreaterThan(0);
    for (const permission of ownerPermissions) expect(permission.endsWith(":read")).toBe(true);
    for (const staffOnly of [
      "owner:create",
      "pet:update",
      "lineItem:create",
      "payment:create",
      "refund:create",
      "attachment:create",
      "service:read",
      "medication:read",
      "employee:read",
      "auditLog:read",
      "transition:post",
    ] as const) {
      expect(() => assertRoleCan(owner, staffOnly)).toThrow(ForbiddenError);
    }
  });

  it("denies an unknown permission to everyone", () => {
    for (const role of USER_ROLES) {
      expect(roleCan(role, "nonsense:action" as Permission)).toBe(false);
      expect(roleCan(role, "toString" as Permission)).toBe(false);
      expect(roleCan(role, "__proto__" as Permission)).toBe(false);
    }
  });
});

describe("role-level denial (step 2)", () => {
  it("throws ForbiddenError (403) from the actor and the permission alone, with no resource argument", () => {
    expect(assertRoleCan.length).toBe(2);
    let thrown: unknown;
    try {
      assertRoleCan(owner, "owner:create");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ForbiddenError);
    expect((thrown as ForbiddenError).status).toBe(403);
  });

  it("gives every denial the same body, whatever the permission", () => {
    const details = new Set<string>();
    for (const permission of ["owner:create", "pet:delete", "auditLog:read", "transition:post"] as const) {
      try {
        assertRoleCan(owner, permission);
      } catch (error) {
        details.add((error as ForbiddenError).detail);
      }
    }
    expect(details.size).toBe(1);
  });

  it("assertRoleCanAny passes when the role may do at least one kind of action", () => {
    const patch: Permission[] = ["appointment:update", "appointment:clinical:update"];
    expect(() => assertRoleCanAny(admin, patch)).not.toThrow();
    expect(() => assertRoleCanAny(vet, patch)).not.toThrow();
    expect(() => assertRoleCanAny(owner, patch)).toThrow(ForbiddenError);
    expect(() => assertRoleCanAny(owner, [])).toThrow(ForbiddenError);
  });
});

describe("scopeFilter (step 4)", () => {
  const OWNER_ID = "665f1c2e8b3a4d0012345678";
  const EMPLOYEE_ID = "665f1c2e8b3a4d0087654321";

  it.each<[Role, ScopedResource, Record<string, unknown>]>([
    [A, "owner", {}],
    [A, "pet", {}],
    [A, "appointment", {}],
    [A, "employee", {}],
    [V, "owner", {}],
    [V, "pet", {}],
    [V, "appointment", { doctorId: EMPLOYEE_ID }],
    [V, "employee", { _id: EMPLOYEE_ID }],
    [P, "owner", { _id: OWNER_ID }],
    [P, "pet", { ownerId: OWNER_ID }],
    [P, "appointment", { ownerId: OWNER_ID }],
    [P, "employee", { _id: { $in: [] } }],
  ])("%s on %s -> %j", (role, resource, expected) => {
    const actor: Actor = { userId: "u", role, employeeId: EMPLOYEE_ID, ownerId: OWNER_ID };
    expect(scopeFilter(actor, resource)).toEqual(expected);
  });

  it("derives a Pet Owner's scope from actor.ownerId and nothing else", () => {
    const actor: Actor = { userId: "u", role: P, ownerId: "own-a" };
    expect(scopeFilter(actor, "pet")).toEqual({ ownerId: "own-a" });
    expect(scopeFilter({ ...actor, ownerId: "own-b" }, "pet")).toEqual({ ownerId: "own-b" });
    expect(scopeFilter(actor, "appointment")).toEqual({ ownerId: "own-a" });
    expect(scopeFilter(actor, "owner")).toEqual({ _id: "own-a" });
    // The signature has no place for client input: only the actor and the resource name.
    expect(scopeFilter.length).toBe(2);
  });

  it("derives a Veterinarian's scope from actor.employeeId, not from the user id", () => {
    const actor: Actor = { userId: "user-id", role: V, employeeId: "emp-id" };
    expect(scopeFilter(actor, "appointment")).toEqual({ doctorId: "emp-id" });
  });

  it("fails closed: a Pet Owner without ownerId or a Veterinarian without employeeId sees nothing", () => {
    const matchNothing = { _id: { $in: [] } };
    expect(scopeFilter({ userId: "u", role: P }, "pet")).toEqual(matchNothing);
    expect(scopeFilter({ userId: "u", role: P }, "owner")).toEqual(matchNothing);
    expect(scopeFilter({ userId: "u", role: P }, "appointment")).toEqual(matchNothing);
    expect(scopeFilter({ userId: "u", role: V }, "appointment")).toEqual(matchNothing);
    expect(scopeFilter({ userId: "u", role: V }, "employee")).toEqual(matchNothing);
  });

  it("returns a fresh object each call, so a caller cannot corrupt a shared filter", () => {
    const first = scopeFilter(owner, "pet");
    (first as Record<string, unknown>).deletedAt = null;
    expect(scopeFilter(owner, "pet")).toEqual({ ownerId: "o-1" });
    const empty = scopeFilter(admin, "pet");
    empty.extra = 1;
    expect(scopeFilter(admin, "pet")).toEqual({});
  });

  it("never throws, whatever the role, resource or missing ids: out of scope is 404, never 403", () => {
    const resources: ScopedResource[] = ["owner", "pet", "appointment", "employee"];
    for (const role of USER_ROLES) {
      for (const resource of resources) {
        expect(() => scopeFilter({ userId: "u", role }, resource)).not.toThrow();
        expect(() => scopeFilter({ userId: "u", role, ownerId: "o", employeeId: "e" }, resource)).not.toThrow();
      }
    }
  });

  it("exposes no way to turn an out-of-scope result into a 403", () => {
    // The public surface is an allow-list: role-level asserts (no resource argument), a scope
    // filter that returns data, and action-specific rules. Nothing takes a loaded resource and
    // answers "forbidden because it is out of scope".
    expect(Object.keys(policyModule).sort()).toEqual(
      [
        "CLINICAL_FIELDS",
        "PERMISSIONS",
        "VETERINARIAN_PET_FIELDS",
        "assertActionAllowed",
        "assertRoleCan",
        "assertRoleCanAny",
        "clearRegisteredActionRules",
        "registerActionRule",
        "roleCan",
        "scopeFilter",
      ].sort(),
    );
    expect(typeof scopeFilter(owner, "pet")).toBe("object");
  });
});

describe("action-specific rules (step 5)", () => {
  afterEach(() => clearRegisteredActionRules());

  describe("pet:update-field", () => {
    it("lets the Administrator update any pet field", () => {
      expect(() => assertActionAllowed(admin, "pet:update-field", { fields: ["name", "chipNumber", "weightKg"] })).not.toThrow();
    });

    it("lets a Veterinarian update weightKg only", () => {
      expect(VETERINARIAN_PET_FIELDS).toEqual(["weightKg"]);
      expect(() => assertActionAllowed(vet, "pet:update-field", { fields: ["weightKg"] })).not.toThrow();
      expect(() => assertActionAllowed(vet, "pet:update-field", { fields: ["name"] })).toThrow(ForbiddenError);
      expect(() => assertActionAllowed(vet, "pet:update-field", { fields: ["weightKg", "name"] })).toThrow(ForbiddenError);
      expect(() => assertActionAllowed(vet, "pet:update-field", { fields: ["ownerId"] })).toThrow(ForbiddenError);
    });

    it("denies a Pet Owner", () => {
      expect(() => assertActionAllowed(owner, "pet:update-field", { fields: ["weightKg"] })).toThrow(ForbiddenError);
    });

    it("rejects a missing or malformed context as a programming error, never as an allow", () => {
      expect(() => assertActionAllowed(vet, "pet:update-field")).toThrow(TypeError);
      expect(() => assertActionAllowed(vet, "pet:update-field", { fields: "weightKg" })).toThrow(TypeError);
      expect(() => assertActionAllowed(vet, "pet:update-field", { fields: [1] })).toThrow(TypeError);
    });
  });

  describe("appointment:clinical-write", () => {
    it("is allowed for a Veterinarian only: the Administrator never writes clinical fields", () => {
      expect(() => assertActionAllowed(vet, "appointment:clinical-write")).not.toThrow();
      expect(() => assertActionAllowed(admin, "appointment:clinical-write")).toThrow(ForbiddenError);
      expect(() => assertActionAllowed(owner, "appointment:clinical-write")).toThrow(ForbiddenError);
    });

    it("names the clinical fields of § 3", () => {
      expect([...CLINICAL_FIELDS].sort()).toEqual(["anamnesis", "diagnosis", "examinationNotes", "weightKg"]);
    });
  });

  describe("appointment:booking-write", () => {
    it("is allowed for the Administrator only", () => {
      expect(() => assertActionAllowed(admin, "appointment:booking-write")).not.toThrow();
      expect(() => assertActionAllowed(vet, "appointment:booking-write")).toThrow(ForbiddenError);
      expect(() => assertActionAllowed(owner, "appointment:booking-write")).toThrow(ForbiddenError);
    });
  });

  describe("registered rules", () => {
    it("lets a service register a rule and evaluates it with the actor and the context", () => {
      registerActionRule<{ from: string }>("transition:edge", (actor, context) => actor.role === V && context.from === "InProgress");
      expect(() => assertActionAllowed(vet, "transition:edge", { from: "InProgress" })).not.toThrow();
      expect(() => assertActionAllowed(vet, "transition:edge", { from: "Ready" })).toThrow(ForbiddenError);
      expect(() => assertActionAllowed(admin, "transition:edge", { from: "InProgress" })).toThrow(ForbiddenError);
    });

    it("replaces an earlier registration of the same name", () => {
      registerActionRule("custom:rule", () => false);
      expect(() => assertActionAllowed(admin, "custom:rule")).toThrow(ForbiddenError);
      registerActionRule("custom:rule", () => true);
      expect(() => assertActionAllowed(admin, "custom:rule")).not.toThrow();
    });

    it("refuses to replace a built-in rule", () => {
      expect(() => registerActionRule("pet:update-field", () => true)).toThrow(/built in/);
      expect(() => assertActionAllowed(vet, "pet:update-field", { fields: ["name"] })).toThrow(ForbiddenError);
    });

    it("treats an unknown rule as a programming error (plain Error, never a silent allow)", () => {
      let thrown: unknown;
      try {
        assertActionAllowed(admin, "no:such-rule");
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(ForbiddenError);
      expect(() => assertActionAllowed(admin, "toString")).toThrow(/Unknown action rule/);
    });
  });
});
