import { ZodError } from "zod";
import {
  AppError,
  ConflictError,
  InternalError,
  ValidationError,
  type FieldErrors,
} from "./errors";
import { problem } from "./problem";

/**
 * `required`: the route needs an authenticated actor (the actor loader arrives with Increment 5;
 * until then the mode only declares intent). `public`: no session needed (login, health).
 */
export type AuthMode = "required" | "public";

export interface WithApiOptions {
  auth: AuthMode;
}

type RouteParams = Record<string, string | string[] | undefined>;

export type ApiHandler<P extends RouteParams> = (
  req: Request,
  ctx: { params: P },
) => Response | Promise<Response>;

const AUTH_MODES: readonly string[] = ["required", "public"] satisfies AuthMode[];

/**
 * Wraps a Route Handler: awaits the Next.js 16 `params` promise, and turns every thrown error into
 * an `application/problem+json` response (TASK § 5.4, BE-9). The `auth` option is mandatory.
 */
export function withApi<P extends RouteParams = Record<string, never>>(
  handler: ApiHandler<P>,
  options: WithApiOptions,
): (req: Request, ctx?: { params: Promise<P> }) => Promise<Response> {
  if (!options || !AUTH_MODES.includes(options.auth)) {
    throw new TypeError("withApi requires an explicit auth mode: { auth: 'required' | 'public' }");
  }

  return async (req, ctx) => {
    try {
      const params = (ctx ? await ctx.params : {}) as P;
      return await handler(req, { params });
    } catch (error) {
      return problem(toAppError(error));
    }
  };
}

/** Maps any thrown value to an `AppError`; unknown errors become a detail-free 500. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) return ValidationError.fromZod(error);
  if (isCastError(error)) {
    const errors: FieldErrors = { [error.path || "_root"]: ["Invalid value"] };
    return new ValidationError(errors);
  }
  if (isDuplicateKeyError(error)) {
    return new ConflictError("A resource with the same unique value already exists");
  }
  logUnexpected(error);
  return new InternalError();
}

function isCastError(error: unknown): error is { name: "CastError"; path?: string } {
  return error instanceof Error && error.name === "CastError";
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000;
}

function logUnexpected(error: unknown): void {
  console.error(
    JSON.stringify({
      level: "error",
      event: "unhandled_error",
      name: error instanceof Error ? error.name : typeof error,
      stack: error instanceof Error ? error.stack : undefined,
    }),
  );
}
