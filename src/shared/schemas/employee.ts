import { z } from "zod";
import { paginationQuerySchema } from "@/shared/pagination";
import { EMPLOYEE_ROLES, ROLES, SPECIALIZATIONS } from "@/shared/roles";

export const SPECIALIZATION_ONLY_FOR_VETERINARIANS = "Specialization is only for Veterinarians";

const fullName = z.string().trim().min(1, "Full name is required").max(200, "Full name must be at most 200 characters");
const role = z.enum(EMPLOYEE_ROLES, { error: "Role must be Administrator or Veterinarian" });
const specialization = z.enum(SPECIALIZATIONS, { error: "Choose a valid specialization" });
/** Minor units (cents), an integer: never a decimal amount (TASK § 3, F-24). */
const rate = z
  .number({ error: "Rate must be a number" })
  .int("Rate must be a whole number of minor units")
  .min(0, "Rate cannot be negative");

export const createEmployeeSchema = z
  .strictObject({
    fullName,
    role,
    specialization: specialization.optional(),
    rate: rate.default(0),
    active: z.boolean().default(true),
  })
  .superRefine((input, ctx) => {
    if (input.specialization !== undefined && input.role !== ROLES.VETERINARIAN) {
      ctx.addIssue({ code: "custom", path: ["specialization"], message: SPECIALIZATION_ONLY_FOR_VETERINARIANS });
    }
  });

/**
 * A PATCH never changes `role` (the linked login account keeps its role). `specialization: null`
 * clears the value; the service rejects a specialization on an Administrator.
 */
export const updateEmployeeSchema = z
  .strictObject({
    fullName: fullName.optional(),
    specialization: specialization.nullable().optional(),
    rate: rate.optional(),
    active: z.boolean().optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: "Provide at least one field to change",
  });

const booleanFlag = z.enum(["true", "false"], { error: "Must be true or false" }).transform((value) => value === "true");

export const listEmployeesQuerySchema = paginationQuerySchema.extend({
  role: role.optional(),
  active: booleanFlag.optional(),
});

export type CreateEmployeeInput = z.output<typeof createEmployeeSchema>;
export type UpdateEmployeeInput = z.output<typeof updateEmployeeSchema>;
export type ListEmployeesQuery = z.output<typeof listEmployeesQuerySchema>;
