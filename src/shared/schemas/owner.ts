import { z } from "zod";
import { isValidPhone, normalizePhone, PHONE_INPUT_PATTERN } from "@/shared/phone";
import { paginationQuerySchema } from "@/shared/pagination";

const PHONE_MESSAGE = "Enter a phone number with 7 to 15 digits, for example +1 555 123 4567";

const fullName = z.string().trim().min(1, "Full name is required").max(200, "Full name must be at most 200 characters");

/** Stored normalised (`normalizePhone`): the same number typed in any format is one value. */
const phone = z
  .string({ error: "Phone is required" })
  .trim()
  .regex(PHONE_INPUT_PATTERN, PHONE_MESSAGE)
  .transform(normalizePhone)
  .refine(isValidPhone, PHONE_MESSAGE);

const email = z
  .string({ error: "E-mail must be text" })
  .trim()
  .toLowerCase()
  .max(254, "E-mail must be at most 254 characters")
  .pipe(z.email("Enter a valid e-mail address"));

export const createOwnerSchema = z.strictObject({
  fullName,
  phone,
  email: email.optional(),
});

/** `email: null` clears the e-mail. */
export const updateOwnerSchema = z
  .strictObject({
    fullName: fullName.optional(),
    phone: phone.optional(),
    email: email.nullable().optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: "Provide at least one field to change",
  });

export const listOwnersQuerySchema = paginationQuerySchema.extend({
  /** Case-insensitive match on the full name or on the phone number (any phone format). */
  q: z.string().trim().min(1, "Search text cannot be empty").max(100, "Search text must be at most 100 characters").optional(),
});

export type CreateOwnerInput = z.output<typeof createOwnerSchema>;
export type UpdateOwnerInput = z.output<typeof updateOwnerSchema>;
export type ListOwnersQuery = z.output<typeof listOwnersQuerySchema>;
