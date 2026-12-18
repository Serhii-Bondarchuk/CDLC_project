import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AppError,
  ConflictError,
  ForbiddenError,
  InternalError,
  MethodNotAllowedError,
  NotFoundError,
  PayloadTooLargeError,
  ServiceUnavailableError,
  UnauthorizedError,
  UnsupportedMediaTypeError,
  ValidationError,
  fieldErrorsFromZod,
} from "./errors";
import { PROBLEM_CONTENT_TYPE, problem } from "./problem";

const cases: [string, AppError, number][] = [
  ["ValidationError", new ValidationError({ name: ["Required"] }), 400],
  ["UnauthorizedError", new UnauthorizedError(), 401],
  ["ForbiddenError", new ForbiddenError(), 403],
  ["NotFoundError", new NotFoundError(), 404],
  ["MethodNotAllowedError", new MethodNotAllowedError(["GET"]), 405],
  ["ConflictError", new ConflictError(), 409],
  ["PayloadTooLargeError", new PayloadTooLargeError(), 413],
  ["UnsupportedMediaTypeError", new UnsupportedMediaTypeError(), 415],
  ["InternalError", new InternalError(), 500],
  ["ServiceUnavailableError", new ServiceUnavailableError(), 503],
];

describe("AppError subclasses and problem()", () => {
  it.each(cases)("%s maps to %i with an RFC 9457 body", async (name, error, status) => {
    expect(error).toBeInstanceOf(AppError);
    expect(error.name).toBe(name);
    expect(error.status).toBe(status);

    const response = problem(error);
    expect(response.status).toBe(status);
    expect(response.headers.get("Content-Type")).toBe(PROBLEM_CONTENT_TYPE);

    const body = await response.json();
    expect(body).toMatchObject({
      type: "about:blank",
      title: expect.any(String),
      status,
      detail: expect.any(String),
    });
    expect(Object.keys(body).sort()).toEqual(
      status === 400 ? ["detail", "errors", "status", "title", "type"] : ["detail", "status", "title", "type"],
    );
  });

  it("carries per-field errors only on a ValidationError", async () => {
    const body = await problem(new ValidationError({ name: ["Required"], "a.b": ["Bad", "Worse"] })).json();
    expect(body.errors).toEqual({ name: ["Required"], "a.b": ["Bad", "Worse"] });
  });

  it("sends an Allow header with a 405", () => {
    const response = problem(new MethodNotAllowedError(["GET", "HEAD"]));
    expect(response.headers.get("Allow")).toBe("GET, HEAD");
    expect(problem(new MethodNotAllowedError()).headers.has("Allow")).toBe(false);
  });

  it("keeps custom detail text", async () => {
    const body = await problem(new ConflictError("Chip number already in use")).json();
    expect(body.detail).toBe("Chip number already in use");
  });

  it("produces byte-identical 404 bodies", async () => {
    const [a, b] = [problem(new NotFoundError()), problem(new NotFoundError())];
    expect(await a.text()).toBe(await b.text());
  });
});

describe("fieldErrorsFromZod", () => {
  const schema = z.strictObject({
    name: z.string().min(2),
    nested: z.object({ qty: z.number().int() }),
  });

  it("flattens issues into dotted field paths", () => {
    const result = schema.safeParse({ name: "a", nested: { qty: 1.5 } });
    expect(result.success).toBe(false);
    if (result.success) return;
    const errors = fieldErrorsFromZod(result.error);
    expect(Object.keys(errors).sort()).toEqual(["name", "nested.qty"]);
    expect(errors.name).toHaveLength(1);
  });

  it("names each unrecognised key of a strict object", () => {
    const result = schema.safeParse({ name: "ok", nested: { qty: 1 }, total: 5, status: "Paid" });
    expect(result.success).toBe(false);
    if (result.success) return;
    const errors = fieldErrorsFromZod(result.error);
    expect(errors).toEqual({ total: ["Unrecognized field"], status: ["Unrecognized field"] });
  });

  it("puts root-level issues under _root", () => {
    const result = z.string().safeParse(42);
    if (result.success) throw new Error("expected failure");
    expect(Object.keys(fieldErrorsFromZod(result.error))).toEqual(["_root"]);
  });

  it("collects several messages for one field", () => {
    const result = z.string().min(5).regex(/^\d+$/).safeParse("ab");
    if (result.success) throw new Error("expected failure");
    expect(fieldErrorsFromZod(result.error)._root).toHaveLength(2);
  });
});
