/**
 * Phone numbers are stored and searched in one canonical form: an optional leading `+` followed by
 * digits only, so `(555) 123-4567`, `555.123.4567` and `555 123 4567` are the same value. The clinic
 * has no default country, so a national number is never rewritten into an international one.
 */

/** Characters a user may type: digits, spaces, dots, dashes, slashes, brackets and a leading `+`. */
export const PHONE_INPUT_PATTERN = /^\+?[\d\s().\-/]*$/;

/** E.164 allows at most 15 digits; shorter than 7 is not a usable phone number. */
export const PHONE_MIN_DIGITS = 7;
export const PHONE_MAX_DIGITS = 15;

/**
 * Canonical form of a phone number: separators removed, a leading `00` read as `+`. Total (never
 * throws) and idempotent, so it is also safe for search text; the result is `""` when the text has
 * no digits. Use `isValidPhone` to decide whether the result is a storable phone number.
 */
export function normalizePhone(input: string): string {
  const text = input.trim();
  const digits = text.replace(/\D/g, "");
  if (digits === "") return "";
  if (text.startsWith("+")) return `+${digits}`;
  if (digits.startsWith("00")) return `+${digits.slice(2)}`;
  return digits;
}

/** True when the value is normalised and has 7 to 15 digits. */
export function isValidPhone(normalised: string): boolean {
  const digits = normalised.startsWith("+") ? normalised.slice(1) : normalised;
  return (
    /^\d+$/.test(digits) &&
    digits.length >= PHONE_MIN_DIGITS &&
    digits.length <= PHONE_MAX_DIGITS &&
    normalised === normalizePhone(normalised)
  );
}
