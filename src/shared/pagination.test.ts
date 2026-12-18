import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MAX_PAGE_SIZE, paginated, paginationQuerySchema } from "./pagination";

describe("paginationQuerySchema", () => {
  it("defaults to page 1, pageSize 20", () => {
    expect(paginationQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
  });

  it("coerces query-string values", () => {
    expect(paginationQuerySchema.parse({ page: "3", pageSize: "50" })).toEqual({ page: 3, pageSize: 50 });
  });

  it("accepts the maximum page size", () => {
    expect(paginationQuerySchema.parse({ pageSize: String(MAX_PAGE_SIZE) }).pageSize).toBe(100);
  });

  it.each([
    { page: "0" },
    { page: "-1" },
    { page: "1.5" },
    { page: "abc" },
    { pageSize: "0" },
    { pageSize: "101" },
    { pageSize: "x" },
  ])("rejects %o", (input) => {
    expect(paginationQuerySchema.safeParse(input).success).toBe(false);
  });

  it("rejects unknown keys and can be extended with filters", () => {
    expect(paginationQuerySchema.safeParse({ unknown: "1" }).success).toBe(false);
    const extended = paginationQuerySchema.extend({ q: z.string().optional() });
    expect(extended.parse({ q: "rex", page: "2" })).toEqual({ q: "rex", page: 2, pageSize: 20 });
    expect(extended.safeParse({ q: "rex", unknown: "1" }).success).toBe(false);
  });
});

describe("paginated", () => {
  it("builds the single list shape", () => {
    expect(paginated(["a", "b"], 42, { page: 2, pageSize: 2 })).toEqual({
      items: ["a", "b"],
      total: 42,
      page: 2,
      pageSize: 2,
    });
  });
});
