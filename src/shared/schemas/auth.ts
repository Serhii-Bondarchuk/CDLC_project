import { z } from "zod";

/** Upper bound that keeps a hostile request from feeding bcrypt a huge string. */
export const MAX_PASSWORD_LENGTH = 128;

export const loginSchema = z.strictObject({
  email: z
    .string()
    .trim()
    .pipe(z.email("Enter a valid e-mail address"))
    .transform((email) => email.toLowerCase()),
  password: z
    .string()
    .min(1, "Password is required")
    .max(MAX_PASSWORD_LENGTH, `Password must be at most ${MAX_PASSWORD_LENGTH} characters`),
});

export type LoginInput = z.output<typeof loginSchema>;
