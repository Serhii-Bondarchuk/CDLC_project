import { z } from "zod";
import { paginationQuerySchema } from "@/shared/pagination";

/** `Service.category` (TASK § 3); vaccinations of a pet are derived from `vaccination` (§ 3.4). */
export const SERVICE_CATEGORIES = ["examination", "vaccination", "ultrasound", "surgery", "other"] as const;

export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];

const code = z.string().trim().min(1, "Code is required").max(50, "Code must be at most 50 characters");
const name = z.string().trim().min(1, "Name is required").max(200, "Name must be at most 200 characters");
const category = z.enum(SERVICE_CATEGORIES, { error: "Choose a valid category" });
const durationMinutes = z
  .number({ error: "Duration must be a number" })
  .int("Duration must be a whole number of minutes")
  .min(1, "Duration must be at least 1 minute")
  .max(1440, "Duration must be at most 1440 minutes");
/** Minor units (cents), an integer: never a decimal amount. */
const price = z
  .number({ error: "Price must be a number" })
  .int("Price must be a whole number of minor units")
  .min(0, "Price cannot be negative");

export const createServiceSchema = z.strictObject({
  code,
  name,
  category,
  durationMinutes,
  price,
  active: z.boolean().default(true),
});

export const updateServiceSchema = z
  .strictObject({
    code: code.optional(),
    name: name.optional(),
    category: category.optional(),
    durationMinutes: durationMinutes.optional(),
    price: price.optional(),
    active: z.boolean().optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: "Provide at least one field to change",
  });

const booleanFlag = z.enum(["true", "false"], { error: "Must be true or false" }).transform((value) => value === "true");

export const listServicesQuerySchema = paginationQuerySchema.extend({
  active: booleanFlag.optional(),
  category: category.optional(),
  /** Case-insensitive text match on `name` and `code`. */
  q: z.string().trim().min(1, "Search text cannot be empty").max(100, "Search text must be at most 100 characters").optional(),
});

export type CreateServiceInput = z.output<typeof createServiceSchema>;
export type UpdateServiceInput = z.output<typeof updateServiceSchema>;
export type ListServicesQuery = z.output<typeof listServicesQuerySchema>;
