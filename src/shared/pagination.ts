import { z } from "zod";

export const DEFAULT_PAGE = 1;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/**
 * Query schema for every list endpoint. Strict, so a list schema extends it with
 * `paginationQuerySchema.extend({ ...filters })` and unknown query keys stay a 400.
 */
export const paginationQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(DEFAULT_PAGE),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});

export type PaginationQuery = z.output<typeof paginationQuerySchema>;

/** The single list response shape of every collection endpoint (TASK § 5, F-19). */
export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export function paginated<T>(
  items: T[],
  total: number,
  { page, pageSize }: Pick<PaginationQuery, "page" | "pageSize">,
): Paginated<T> {
  return { items, total, page, pageSize };
}
