import { z } from "zod";
import { ValidationError } from "./errors";

/** A 24-character hexadecimal MongoDB ObjectId. */
export const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, "Must be a valid id");

/** Validates `data` against `schema`; a failure becomes a 400 `ValidationError` with field errors. */
export async function parseInput<S extends z.ZodType>(schema: S, data: unknown): Promise<z.output<S>> {
  const result = await schema.safeParseAsync(data);
  if (!result.success) throw ValidationError.fromZod(result.error);
  return result.data;
}

/** Reads the JSON body and validates it. Malformed or empty JSON is a 400 on field `body`. */
export async function parseJson<S extends z.ZodType>(req: Request, schema: S): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ValidationError({ body: ["Request body must be valid JSON"] });
  }
  return parseInput(schema, raw);
}

/** Validates the query string. A key that appears more than once becomes an array. */
export function parseSearchParams<S extends z.ZodType>(
  source: Request | URL | URLSearchParams,
  schema: S,
): Promise<z.output<S>> {
  const params =
    source instanceof URLSearchParams
      ? source
      : new URL(source instanceof URL ? source.href : source.url).searchParams;
  const grouped = new Map<string, string[]>();
  for (const [key, value] of params) {
    const list = grouped.get(key);
    if (list) list.push(value);
    else grouped.set(key, [value]);
  }
  const query = Object.fromEntries(
    [...grouped].map(([key, values]) => [key, values.length === 1 ? values[0] : values]),
  );
  return parseInput(schema, query);
}

/** Validates the resolved dynamic route params, e.g. `{ id: objectIdSchema }`. */
export function parseParams<S extends z.ZodType>(params: unknown, schema: S): Promise<z.output<S>> {
  return parseInput(schema, params);
}
