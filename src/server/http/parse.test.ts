import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ValidationError } from "./errors";
import { objectIdSchema, parseJson, parseParams, parseSearchParams } from "./parse";

const body = z.strictObject({ name: z.string().min(1) });

function jsonRequest(raw: string): Request {
  return new Request("http://localhost/api/x", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw,
  });
}

async function errorsOf(promise: Promise<unknown>): Promise<Record<string, string[]>> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return (error as ValidationError).errors;
  }
  throw new Error("expected a ValidationError");
}

describe("objectIdSchema", () => {
  it.each(["507f1f77bcf86cd799439011", "507F1F77BCF86CD799439011"])("accepts %s", (id) => {
    expect(objectIdSchema.safeParse(id).success).toBe(true);
  });

  it.each(["", "123", "507f1f77bcf86cd79943901", "507f1f77bcf86cd7994390111", "zzzzzzzzzzzzzzzzzzzzzzzz"])(
    "rejects %j",
    (id) => {
      expect(objectIdSchema.safeParse(id).success).toBe(false);
    },
  );
});

describe("parseJson", () => {
  it("returns the parsed body", async () => {
    await expect(parseJson(jsonRequest('{"name":"Rex"}'), body)).resolves.toEqual({ name: "Rex" });
  });

  it("rejects malformed JSON with a 400 on field body", async () => {
    expect(await errorsOf(parseJson(jsonRequest("{nope"), body))).toEqual({
      body: ["Request body must be valid JSON"],
    });
  });

  it("rejects an empty body", async () => {
    const req = new Request("http://localhost/api/x", { method: "POST" });
    expect(await errorsOf(parseJson(req, body))).toHaveProperty("body");
  });

  it("reports per-field errors", async () => {
    expect(await errorsOf(parseJson(jsonRequest('{"name":""}'), body))).toHaveProperty("name");
  });

  it("rejects client-supplied computed fields by name", async () => {
    const errors = await errorsOf(parseJson(jsonRequest('{"name":"x","total":10}'), body));
    expect(errors).toEqual({ total: ["Unrecognized field"] });
  });
});

describe("parseSearchParams", () => {
  const query = z.object({ q: z.string().optional(), tag: z.union([z.string(), z.array(z.string())]).optional() });

  it("reads a Request, a URL and URLSearchParams alike", async () => {
    await expect(parseSearchParams(new Request("http://x/api?q=rex"), query)).resolves.toEqual({ q: "rex" });
    await expect(parseSearchParams(new URL("http://x/api?q=rex"), query)).resolves.toEqual({ q: "rex" });
    await expect(parseSearchParams(new URLSearchParams("q=rex"), query)).resolves.toEqual({ q: "rex" });
  });

  it("turns a repeated key into an array", async () => {
    await expect(parseSearchParams(new URL("http://x/api?tag=a&tag=b"), query)).resolves.toEqual({
      tag: ["a", "b"],
    });
  });

  it("returns a 400 for an invalid value", async () => {
    const strict = z.strictObject({ n: z.coerce.number().int() });
    expect(await errorsOf(parseSearchParams(new URL("http://x/api?n=abc"), strict))).toHaveProperty("n");
  });

  it("does not let a __proto__ key pollute the result", async () => {
    const result = await parseSearchParams(new URL("http://x/api?__proto__=1"), z.record(z.string(), z.string()));
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).__proto__).toBe(Object.prototype);
  });
});

describe("parseParams", () => {
  const params = z.strictObject({ id: objectIdSchema });

  it("returns valid params", async () => {
    await expect(parseParams({ id: "507f1f77bcf86cd799439011" }, params)).resolves.toEqual({
      id: "507f1f77bcf86cd799439011",
    });
  });

  it("maps an invalid ObjectId to a 400 field error", async () => {
    expect(await errorsOf(parseParams({ id: "not-an-id" }, params))).toEqual({ id: ["Must be a valid id"] });
  });
});
