/** Roles of TASK § 2. Importable by client and server code. */
export const ROLES = {
  ADMINISTRATOR: "Administrator",
  VETERINARIAN: "Veterinarian",
  PET_OWNER: "PetOwner",
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

/** Every role a `User` can have. */
export const USER_ROLES: readonly Role[] = [ROLES.ADMINISTRATOR, ROLES.VETERINARIAN, ROLES.PET_OWNER];

/** Roles of an `Employee` (staff; a Pet Owner is never an employee). */
export const EMPLOYEE_ROLES = [ROLES.ADMINISTRATOR, ROLES.VETERINARIAN] as const;

export type EmployeeRole = (typeof EMPLOYEE_ROLES)[number];

export const SPECIALIZATIONS = ["therapist", "surgeon", "dentist", "other"] as const;

export type Specialization = (typeof SPECIALIZATIONS)[number];

export function isStaffRole(role: Role): role is EmployeeRole {
  return role === ROLES.ADMINISTRATOR || role === ROLES.VETERINARIAN;
}
