/**
 * The single RBAC policy (TASK § 2), written once as data and split the way TASK § 5.4 splits denials.
 *
 * Evaluation order for a service or handler (the "getForActor" convention):
 *
 *  1. `assertRoleCan(actor, "pet:create")`  - step 2, role-level, 403. Takes no resource, so it runs
 *     before anything is loaded and a Pet Owner gets 403 on every staff endpoint, even for ids that
 *     do not exist.
 *  2. Validate the request (step 3, 400).
 *  3. Load with `{ _id, ...notDeleted, ...scopeFilter(actor, "pet") }` (step 4). Missing, soft-deleted
 *     and out-of-scope all end in the same `NotFoundError` (404). Scope is never turned into 403.
 *  4. `assertActionAllowed(actor, "pet:update-field", { fields })` - step 5, action-specific, 403, only
 *     on a resource the actor can already see.
 *
 * Scope comes from the actor (`actor.ownerId`, `actor.employeeId`), never from the request. The
 * "own" and "assigned" qualifiers of § 2 are filters, not booleans.
 */
import { ForbiddenError } from "@/server/http/errors";
import { ROLES, type Role } from "@/shared/roles";
import type { Actor } from "./actor";

const { ADMINISTRATOR: ADMIN, VETERINARIAN: VET, PET_OWNER: OWNER } = ROLES;

type Roles = readonly Role[];

/**
 * Role-level matrix: `resource:action` -> roles that may perform that kind of action at all.
 *
 * Qualifiers of § 2 that are not part of the role (a Veterinarian's "assigned", a Pet Owner's "own",
 * a Veterinarian's "self", "weight only", "diagnosis only", "while the status allows editing") are
 * handled by `scopeFilter`, action-specific rules, view mappers (Increment 12) and the state
 * machine, not here. A permission missing from this table is denied to everyone (the `-` cells and
 * the operations § 2 never grants: no appointment delete, no payment update, no prescription delete).
 */
const ROLE_MATRIX = {
  "owner:create": [ADMIN],
  "owner:read": [ADMIN, VET, OWNER],
  "owner:update": [ADMIN],
  "owner:delete": [ADMIN],

  "pet:create": [ADMIN],
  "pet:read": [ADMIN, VET, OWNER],
  "pet:update": [ADMIN, VET], // a Veterinarian only for `weightKg`: see the `pet:update-field` rule
  "pet:delete": [ADMIN],

  // Booking, schedule and assignment (also the doctor reassignment of rule 13).
  "appointment:create": [ADMIN],
  "appointment:read": [ADMIN, VET, OWNER],
  "appointment:update": [ADMIN],

  // Anamnesis, diagnosis, examination notes, weight at the visit. The Administrator never writes
  // them (§ 2 notes); a Pet Owner reads the diagnosis only (field shaping in Increment 12).
  "appointment:clinical:read": [ADMIN, VET, OWNER],
  "appointment:clinical:update": [VET],

  "lineItem:create": [ADMIN, VET],
  "lineItem:read": [ADMIN, VET, OWNER],
  "lineItem:update": [ADMIN, VET],
  "lineItem:delete": [ADMIN, VET],

  "prescription:create": [VET],
  "prescription:read": [ADMIN, VET, OWNER],
  "prescription:update": [VET],

  "payment:create": [ADMIN],
  "payment:read": [ADMIN, VET, OWNER],
  "refund:create": [ADMIN],
  "refund:read": [ADMIN, VET, OWNER],

  "attachment:create": [ADMIN, VET],
  "attachment:read": [ADMIN, VET, OWNER],
  "attachment:delete": [ADMIN],

  "service:create": [ADMIN],
  "service:read": [ADMIN, VET],
  "service:update": [ADMIN],
  "service:delete": [ADMIN],

  "medication:create": [ADMIN],
  "medication:read": [ADMIN, VET],
  "medication:update": [ADMIN],
  "medication:delete": [ADMIN],

  "employee:create": [ADMIN],
  "employee:read": [ADMIN, VET], // a Veterinarian only sees themself: `scopeFilter(actor, "employee")`
  "employee:update": [ADMIN],
  "employee:delete": [ADMIN],

  "auditLog:read": [ADMIN],

  // Only "may this role call the transitions endpoint at all". Who may take which edge belongs to the
  // state machine (Increment 17).
  "transition:post": [ADMIN, VET],
} as const satisfies Record<string, Roles>;

export type Permission = keyof typeof ROLE_MATRIX;

/** The role-level matrix as read-only data (tests and documentation). */
export const PERMISSIONS: Readonly<Record<Permission, Roles>> = ROLE_MATRIX;

function rolesFor(permission: string): Roles {
  return Object.hasOwn(ROLE_MATRIX, permission) ? ROLE_MATRIX[permission as Permission] : [];
}

/** `true` when the role may perform this kind of action at all. Unknown permissions are denied. */
export function roleCan(role: Role, permission: Permission): boolean {
  return rolesFor(permission).includes(role);
}

/**
 * TASK § 5.4 step 2: role-level permission, evaluated before any resource is loaded.
 * Throws `ForbiddenError` (403). There is deliberately no resource argument.
 */
export function assertRoleCan(actor: Actor, permission: Permission): void {
  if (!roleCan(actor.role, permission)) throw new ForbiddenError();
}

/**
 * Role-level check for an endpoint that carries several kinds of action, for example
 * `PATCH /api/appointments/:id` (booking fields and clinical fields). Passes when the role may do
 * at least one; the per-field split is then an action-specific rule (step 5).
 */
export function assertRoleCanAny(actor: Actor, permissions: readonly Permission[]): void {
  if (!permissions.some((permission) => roleCan(actor.role, permission))) throw new ForbiddenError();
}

// ---------------------------------------------------------------------------------------------
// Scope (TASK § 5.4 step 4)
// ---------------------------------------------------------------------------------------------

export type ScopedResource = "owner" | "pet" | "appointment" | "employee";

/** A Mongo filter to AND into every read of a scoped resource. */
export type ScopeFilter = Record<string, unknown>;

/** Matches no document: used when the actor lacks the id its scope needs, so a bug fails closed. */
const MATCH_NOTHING = (): ScopeFilter => ({ _id: { $in: [] } });

/**
 * The part of the data the actor may see, derived from the actor only:
 *
 * | resource    | Administrator | Veterinarian             | Pet Owner                  |
 * |-------------|---------------|--------------------------|----------------------------|
 * | owner       | all           | all                      | `_id = actor.ownerId`      |
 * | pet         | all           | all                      | `ownerId = actor.ownerId`  |
 * | appointment | all           | `doctorId = employeeId`  | `ownerId = actor.ownerId`  |
 * | employee    | all           | `_id = actor.employeeId` | nothing                    |
 *
 * It never throws: a resource outside the scope is "not found" (404), never "forbidden". The result
 * is a fresh object each call. Soft-delete filtering (`notDeleted`) is separate and added by the
 * service.
 */
export function scopeFilter(actor: Actor, resource: ScopedResource): ScopeFilter {
  switch (actor.role) {
    case ROLES.ADMINISTRATOR:
      return {};
    case ROLES.VETERINARIAN:
      switch (resource) {
        case "owner":
        case "pet":
          return {};
        case "appointment":
          return actor.employeeId ? { doctorId: actor.employeeId } : MATCH_NOTHING();
        case "employee":
          return actor.employeeId ? { _id: actor.employeeId } : MATCH_NOTHING();
      }
      break;
    case ROLES.PET_OWNER:
      if (!actor.ownerId) return MATCH_NOTHING();
      switch (resource) {
        case "owner":
          return { _id: actor.ownerId };
        case "pet":
        case "appointment":
          return { ownerId: actor.ownerId };
        case "employee":
          return MATCH_NOTHING();
      }
  }
  return MATCH_NOTHING();
}

// ---------------------------------------------------------------------------------------------
// Action-specific rules (TASK § 5.4 step 5)
// ---------------------------------------------------------------------------------------------

/** Returns `true` when the actor may perform the action on a resource they can already see. */
export type ActionRule<Context = unknown> = (actor: Actor, context: Context) => boolean;

/** Pet fields a Veterinarian may update (§ 2 notes: `weightKg` only). */
export const VETERINARIAN_PET_FIELDS: readonly string[] = ["weightKg"];

/** Appointment fields only the assigned Veterinarian writes (§ 3 Appointment, § 2 notes). */
export const CLINICAL_FIELDS: readonly string[] = ["anamnesis", "diagnosis", "examinationNotes", "weightKg"];

function fieldsOf(context: unknown): readonly string[] {
  const fields = (context as { fields?: unknown } | null | undefined)?.fields;
  if (!Array.isArray(fields) || !fields.every((field) => typeof field === "string")) {
    throw new TypeError("This rule needs a context of the form { fields: string[] }");
  }
  return fields as string[];
}

const BUILT_IN_RULES: Readonly<Record<string, ActionRule>> = {
  /** Context `{ fields }`: the pet fields being written. Administrator any; Veterinarian `weightKg` only. */
  "pet:update-field": (actor, context) => {
    if (actor.role === ROLES.ADMINISTRATOR) return true;
    if (actor.role === ROLES.VETERINARIAN) {
      return fieldsOf(context).every((field) => VETERINARIAN_PET_FIELDS.includes(field));
    }
    return false;
  },
  /** Writing a clinical field: the Veterinarian only (visibility already limits them to assigned appointments). */
  "appointment:clinical-write": (actor) => actor.role === ROLES.VETERINARIAN,
  /** Writing a booking field (date, pet, complaint, doctor reassignment): the Administrator only. */
  "appointment:booking-write": (actor) => actor.role === ROLES.ADMINISTRATOR,
};

const registeredRules = new Map<string, ActionRule>();

/**
 * Lets a service register an action-specific rule that belongs to its own module, for example
 * `transition:edge` (Increment 17). Re-registering a name replaces the earlier rule (module reload);
 * the built-in names cannot be replaced.
 */
export function registerActionRule<Context = unknown>(name: string, rule: ActionRule<Context>): void {
  if (Object.hasOwn(BUILT_IN_RULES, name)) {
    throw new Error(`Action rule "${name}" is built in and cannot be replaced`);
  }
  registeredRules.set(name, rule as ActionRule);
}

/** Test helper: forget the rules registered through `registerActionRule` (built-ins stay). */
export function clearRegisteredActionRules(): void {
  registeredRules.clear();
}

/**
 * TASK § 5.4 step 5: may this actor do this on a resource they can see? Throws `ForbiddenError` (403).
 * Call it only after the resource was loaded with `scopeFilter`; it must never be used to hide an
 * out-of-scope resource. An unknown rule name is a programming error and throws a plain `Error`
 * (500), never a silent allow.
 */
export function assertActionAllowed(actor: Actor, rule: string, context?: unknown): void {
  const check = Object.hasOwn(BUILT_IN_RULES, rule) ? BUILT_IN_RULES[rule] : registeredRules.get(rule);
  if (!check) throw new Error(`Unknown action rule "${rule}"`);
  if (!check(actor, context)) throw new ForbiddenError();
}
