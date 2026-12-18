import { ZodError } from "zod";
import { requireActor, type Actor } from "@/server/auth/actor";
import {
  AppError,
  ConflictError,
  InternalError,
  ValidationError,
  type FieldErrors,
} from "./errors";
import { problem } from "./problem";

/**
 * `required`: `withApi` authenticates the request itself (TASK § 5.4 step 1, one place) and hands
 * the `actor` to the handler; any failure is a 401 before the handler runs. `public`: no session
 * needed (login, logout, health).
 */
export type AuthMode = "required" | "public";

export interface WithApiOptions<M extends AuthMode = AuthMode> {
  auth: M;
}

type RouteParams = Record<string, string | string[] | undefined>;

export type ApiHandler<P extends RouteParams> = (
  req: Request,
  ctx: { params: P },
) => Response | Promise<Response>;

/** Handler of a route with `auth: 'required'`: the context also carries the authenticated actor. */
export type AuthedApiHandler<P extends RouteParams> = (
  req: Request,
  ctx: { params: P; actor: Actor },
) => Response | Promise<Response>;

export type WrappedHandler<P extends RouteParams> = (
  req: Request,
  ctx?: { params: Promise<P> },
) => Promise<Response>;

const AUTH_MODES: readonly string[] = ["required", "public"] satisfies AuthMode[];

/**
 * Wraps a Route Handler: authenticates when `auth` is `required`, awaits the Next.js 16 `params`
 * promise, and turns every thrown error into an `application/problem+json` response (TASK § 5.4,
 * BE-9). The `auth` option is mandatory.
 */
export function withApi<P extends RouteParams = Record<string, never>>(
  handler: AuthedApiHandler<P>,
  options: WithApiOptions<"required">,
): WrappedHandler<P>;
export function withApi<P extends RouteParams = Record<string, never>>(
  handler: ApiHandler<P>,
  options: WithApiOptions<"public">,
): WrappedHandler<P>;
export function withApi<P extends RouteParams>(
  handler: AuthedApiHandler<P> | ApiHandler<P>,
  options: WithApiOptions,
): WrappedHandler<P> {
  if (!options || !AUTH_MODES.includes(options.auth)) {
    throw new TypeError("withApi requires an explicit auth mode: { auth: 'required' | 'public' }");
  }

  return async (req, ctx) => {
    try {
      if (options.auth === "required") {
        const actor = await requireActor(req);
        const params = (ctx ? await ctx.params : {}) as P;
        return await (handler as AuthedApiHandler<P>)(req, { params, actor });
      }
      const params = (ctx ? await ctx.params : {}) as P;
      return await (handler as ApiHandler<P>)(req, { params });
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
