/**
 * Money is an integer in minor units (TASK § 3, rule 14); the clinic works in one currency with two
 * minor digits (cents). Nothing here does floating-point arithmetic on an amount: strings are split
 * and recombined as integers.
 */

const MINOR_DIGITS = 2;
const MINOR_FACTOR = 10 ** MINOR_DIGITS;
const MONEY_PATTERN = /^(\d+)(?:\.(\d{1,2}))?$/;

/** Throws unless `value` is a non-negative integer that survives arithmetic exactly (a safe integer). */
export function assertMinorUnits(value: unknown, label = "amount"): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer number of minor units`);
  }
  if (value < 0) throw new RangeError(`${label} cannot be negative`);
}

/**
 * Parses what a person types ("12", "12.5", "12.50") into integer minor units (1200, 1250, 1250).
 * Returns `null` for anything else: a third decimal digit ("12.345"), a sign, a comma, text, an empty
 * string, or an amount beyond the safe-integer range.
 */
export function parseMoney(input: string): number | null {
  const match = MONEY_PATTERN.exec(input.trim());
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(MINOR_DIGITS, "0"));
  const minor = whole * MINOR_FACTOR + fraction;
  return Number.isSafeInteger(minor) && Number.isSafeInteger(whole * MINOR_FACTOR) ? minor : null;
}

/**
 * Display text for integer minor units, e.g. `formatMoney(123450, "EUR", "en")` is "€1,234.50". The
 * decimal string is built with integer maths and handed to `Intl.NumberFormat` as an exact decimal.
 */
export function formatMoney(minor: number, currency: string, locale = "en"): string {
  assertMinorUnits(minor);
  const whole = Math.floor(minor / MINOR_FACTOR);
  const fraction = String(minor % MINOR_FACTOR).padStart(MINOR_DIGITS, "0");
  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: MINOR_DIGITS,
    maximumFractionDigits: MINOR_DIGITS,
  });
  return formatter.format(`${whole}.${fraction}` as unknown as number);
}
