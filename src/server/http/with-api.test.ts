import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { requireActor, type Actor } from "@/server/auth/actor";
import {
  ConflictError,
  ForbiddenError,
  MethodNotAllowedError,
  NotFoundError,
  PayloadTooLargeError,
  ServiceUnavailableError,
  UnauthorizedError,
  UnsupportedMediaTypeError,
  ValidationError,
} from "./errors";
import { objectIdSchema, parseJson, parseParams } from "./parse";
import { PROBLEM_CONTENT_TYPE } from "./problem";
import { withApi } from "./with-api";

// The real `requireActor` needs a database; it is covered by tests/integration/auth.test.ts.
vi.mock("@/server/auth/actor", () => ({ requireActor: vi.fn() }));

const actor: Actor = { userId: "64b000000000000000000001", role: "Administrator", employeeId: "64b000000000000000000002" };

const req = (url = "http://localhost/api/x", init?: RequestInit) => new Request(url, init);

describe("withApi", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(requireActor).mockReset();
    vi.mocked(requireActor).mockResolvedValue(actor);
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
  });

  it("passes the handler's response through", async () => {
    const GET = withApi(() => Response.json({ ok: true }, { status: 201 }), { auth: "public" });
    const response = await GET(req());
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("awaits ctx.params and hands the resolved object to the handler", async () => {
    const GET = withApi<{ id: string }>((_req, { params }) => Response.json(params), { auth: "required" });
    const response = await GET(req(), { params: Promise.resolve({ id: "abc" }) });
    expect(await response.json()).toEqual({ id: "abc" });
  });

  describe("auth: 'required'", () => {
    it("authenticates the request and hands the actor to the handler", async () => {
      const GET = withApi((_req, ctx) => Response.json(ctx.actor), { auth: "required" });
      const request = req();
      const response = await GET(request);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(actor);
      expect(requireActor).toHaveBeenCalledExactlyOnceWith(request);
    });

    it("answers 401 problem+json and never runs the handler when authentication fails", async () => {
      vi.mocked(requireActor).mockRejectedValue(new UnauthorizedError());
      const handler = vi.fn(() => Response.json({}));
      const GET = withApi(handler, { auth: "required" });
      const response = await GET(req());
      expect(response.status).toBe(401);
      expect(response.headers.get("Content-Type")).toBe(PROBLEM_CONTENT_TYPE);
      expect(handler).not.toHaveBeenCalled();
    });

    it("answers 401 for a route with params too", async () => {
      vi.mocked(requireActor).mockRejectedValue(new UnauthorizedError());
      const GET = withApi<{ id: string }>(() => Response.json({}), { auth: "required" });
      const response = await GET(req(), { params: Promise.resolve({ id: "abc" }) });
      expect(response.status).toBe(401);
    });
  });

  describe("auth: 'public'", () => {
    it("does not authenticate and passes no actor", async () => {
      const GET = withApi((_req, ctx) => Response.json({ hasActor: "actor" in ctx }), { auth: "public" });
      const response = await GET(req());
      expect(await response.json()).toEqual({ hasActor: false });
      expect(requireActor).not.toHaveBeenCalled();
    });
  });

  it("supports async handlers", async () => {
    const GET = withApi(async () => Response.json({ n: 1 }), { auth: "public" });
    expect((await GET(req())).status).toBe(200);
  });

  it.each([
    [new UnauthorizedError(), 401],
    [new ForbiddenError(), 403],
    [new NotFoundError(), 404],
    [new MethodNotAllowedError(["GET"]), 405],
    [new ConflictError(), 409],
    [new PayloadTooLargeError(), 413],
    [new UnsupportedMediaTypeError(), 415],
    [new ServiceUnavailableError(), 503],
    [new ValidationError({ name: ["Required"] }), 400],
  ])("maps %o to problem+json %i", async (error, status) => {
    const GET = withApi(
      () => {
        throw error;
      },
      { auth: "public" },
    );
    const response = await GET(req());
    expect(response.status).toBe(status);
    expect(response.headers.get("Content-Type")).toBe(PROBLEM_CONTENT_TYPE);
    expect((await response.json()).status).toBe(status);
  });

  it("gives identical 404 bodies whatever the caller was doing", async () => {
    const make = () =>
      withApi(
        () => {
          throw new NotFoundError();
        },
        { auth: "required" },
      );
    const a = await make()(req("http://localhost/api/pets/1"));
    const b = await make()(req("http://localhost/api/appointments/2"));
    expect(await a.text()).toBe(await b.text());
  });

  it("maps a ZodError to 400 with per-field errors", async () => {
    const schema = z.strictObject({ name: z.string().min(2) });
    const POST = withApi(
      async (request) => {
        await parseJson(request, schema);
        return Response.json({});
      },
      { auth: "public" },
    );
    const response = await POST(
      req("http://localhost/api/x", {
        method: "POST",
        body: JSON.stringify({ name: "a", total: 1 }),
      }),
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.errors.name).toHaveLength(1);
    expect(body.errors.total).toEqual(["Unrecognized field"]);
  });

  it("maps a raw ZodError thrown by a handler to 400", async () => {
    const GET = withApi(
      () => {
        z.object({ a: z.string() }).parse({});
        return Response.json({});
      },
      { auth: "public" },
    );
    const response = await GET(req());
    expect(response.status).toBe(400);
    expect((await response.json()).errors).toHaveProperty("a");
  });

  it("returns 400 for malformed JSON", async () => {
    const POST = withApi(
      async (request) => Response.json(await parseJson(request, z.object({}))),
      { auth: "public" },
    );
    const response = await POST(req("http://localhost/api/x", { method: "POST", body: "{broken" }));
    expect(response.status).toBe(400);
    expect((await response.json()).errors.body).toBeDefined();
  });

  it("returns 400 with a field error for an invalid ObjectId path param", async () => {
    const GET = withApi<{ id: string }>(
      async (_req, { params }) =>
        Response.json(await parseParams(params, z.strictObject({ id: objectIdSchema }))),
      { auth: "required" },
    );
    const response = await GET(req(), { params: Promise.resolve({ id: "nope" }) });
    expect(response.status).toBe(400);
    expect((await response.json()).errors.id).toHaveLength(1);
  });

  it("maps a Mongoose CastError to 400", async () => {
    const castError = Object.assign(new Error("Cast to ObjectId failed for value \"x\""), {
      name: "CastError",
      path: "_id",
    });
    const GET = withApi(
      () => {
        throw castError;
      },
      { auth: "public" },
    );
    const response = await GET(req());
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.errors).toEqual({ _id: ["Invalid value"] });
    expect(JSON.stringify(body)).not.toContain("Cast to ObjectId");
  });

  it("maps a MongoDB duplicate-key error (11000) to 409 without leaking the key", async () => {
    const duplicate = Object.assign(new Error("E11000 duplicate key error collection: pets index: chip_1 dup key: { chip: \"123\" }"), {
      code: 11000,
      keyValue: { chip: "123" },
    });
    const POST = withApi(
      () => {
        throw duplicate;
      },
      { auth: "public" },
    );
    const response = await POST(req());
    expect(response.status).toBe(409);
    expect(response.headers.get("Content-Type")).toBe(PROBLEM_CONTENT_TYPE);
    expect(await response.text()).not.toContain("123");
  });

  it("maps an unknown error to 500 with no internal detail", async () => {
    const GET = withApi(
      () => {
        throw new Error("password=hunter2 at /srv/app/secret.ts");
      },
      { auth: "public" },
    );
    const response = await GET(req());
    expect(response.status).toBe(500);
    expect(response.headers.get("Content-Type")).toBe(PROBLEM_CONTENT_TYPE);
    const text = await response.text();
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("secret.ts");
    expect(text).not.toContain("stack");
    expect(JSON.parse(text)).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      detail: "An unexpected error occurred",
    });
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it("maps a thrown non-Error value to 500", async () => {
    const GET = withApi(
      () => {
        throw "boom";
      },
      { auth: "public" },
    );
    expect((await GET(req())).status).toBe(500);
  });

  it("maps a rejected params promise to 500", async () => {
    const GET = withApi<{ id: string }>(() => Response.json({}), { auth: "public" });
    const response = await GET(req(), { params: Promise.reject(new Error("bad params")) });
    expect(response.status).toBe(500);
  });

  it("requires an explicit auth mode (type-checked and enforced at runtime)", () => {
    // @ts-expect-error -- the options argument, and with it `auth`, is mandatory
    expect(() => withApi(() => Response.json({}))).toThrow(/auth mode/);
    // @ts-expect-error -- `auth` itself is mandatory
    expect(() => withApi(() => Response.json({}), {})).toThrow(/auth mode/);
    // @ts-expect-error -- only 'required' | 'public' are valid
    expect(() => withApi(() => Response.json({}), { auth: "optional" })).toThrow(/auth mode/);
  });
});
