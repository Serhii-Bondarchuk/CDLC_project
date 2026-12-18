import { z } from "zod";
import { paginationQuerySchema } from "@/shared/pagination";

const sku = z.string().trim().min(1, "SKU is required").max(50, "SKU must be at most 50 characters");
const name = z.string().trim().min(1, "Name is required").max(200, "Name must be at most 200 characters");
const dosageForm = z
  .string()
  .trim()
  .min(1, "Dosage form is required")
  .max(100, "Dosage form must be at most 100 characters");
/** Minor units (cents), an integer: never a decimal amount. */
const price = (label: string) =>
  z
    .number({ error: `${label} must be a number` })
    .int(`${label} must be a whole number of minor units`)
    .min(0, `${label} cannot be negative`);

export const createMedicationSchema = z.strictObject({
  sku,
  name,
  dosageForm,
  purchasePrice: price("Purchase price"),
  salePrice: price("Sale price"),
  active: z.boolean().default(true),
});

export const updateMedicationSchema = z
  .strictObject({
    sku: sku.optional(),
    name: name.optional(),
    dosageForm: dosageForm.optional(),
    purchasePrice: price("Purchase price").optional(),
    salePrice: price("Sale price").optional(),
    active: z.boolean().optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: "Provide at least one field to change",
  });

const booleanFlag = z.enum(["true", "false"], { error: "Must be true or false" }).transform((value) => value === "true");

export const listMedicationsQuerySchema = paginationQuerySchema.extend({
  active: booleanFlag.optional(),
  /** Case-insensitive text match on `name` and `sku`. */
  q: z.string().trim().min(1, "Search text cannot be empty").max(100, "Search text must be at most 100 characters").optional(),
});

export type CreateMedicationInput = z.output<typeof createMedicationSchema>;
export type UpdateMedicationInput = z.output<typeof updateMedicationSchema>;
export type ListMedicationsQuery = z.output<typeof listMedicationsQuerySchema>;
