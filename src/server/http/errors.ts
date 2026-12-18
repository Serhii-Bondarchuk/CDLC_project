import type { z } from "zod";

/** Per-field messages carried by a 400 response (`errors` extension of the problem body). */
export type FieldErrors = Record<string, string[]>;

/** Base class of every error that maps to an HTTP status (TASK § 5.4). */
export class AppError extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly headers: Record<string, string>;

  constructor(
    status: number,
    title: string,
    detail: string,
    headers: Record<string, string> = {},
  ) {
    super(detail);
    this.name = new.target.name;
    this.status = status;
    this.title = title;
    this.detail = detail;
    this.headers = headers;
  }
}

/** 400 — carries per-field errors. */
export class ValidationError extends AppError {
  readonly errors: FieldErrors;

  constructor(errors: FieldErrors, detail = "Request validation failed") {
    super(400, "Bad Request", detail);
    this.errors = errors;
  }

  static fromZod(error: z.ZodError, detail?: string): ValidationError {
    return new ValidationError(fieldErrorsFromZod(error), detail);
  }
}

/** 401 — no valid session. */
export class UnauthorizedError extends AppError {
  constructor(detail = "Authentication required") {
    super(401, "Unauthorized", detail);
  }
}

/** 403 — authenticated, but this role may not do this. */
export class ForbiddenError extends AppError {
  constructor(detail = "You are not allowed to perform this action") {
    super(403, "Forbidden", detail);
  }
}

/**
 * 404 — missing or out of scope. Takes no arguments on purpose: the body must be byte-identical
 * whatever the cause, so a caller cannot leak whether a resource exists.
 */
export class NotFoundError extends AppError {
  constructor() {
    super(404, "Not Found", "Resource not found");
  }
}

/** 405 — `allow` is sent in the `Allow` header. */
export class MethodNotAllowedError extends AppError {
  constructor(allow: readonly string[] = [], detail = "Method not allowed") {
    super(405, "Method Not Allowed", detail, allow.length > 0 ? { Allow: allow.join(", ") } : {});
  }
}

/** 409 — state and business rules, duplicates, lost compare-and-set. */
export class ConflictError extends AppError {
  constructor(detail = "The request conflicts with the current state") {
    super(409, "Conflict", detail);
  }
}

/** 413 — upload larger than the limit. */
export class PayloadTooLargeError extends AppError {
  constructor(detail = "Payload too large") {
    super(413, "Payload Too Large", detail);
  }
}

/** 415 — upload type not allowed. */
export class UnsupportedMediaTypeError extends AppError {
  constructor(detail = "Unsupported media type") {
    super(415, "Unsupported Media Type", detail);
  }
}

/** 500 — never carries internal details. */
export class InternalError extends AppError {
  constructor() {
    super(500, "Internal Server Error", "An unexpected error occurred");
  }
}

/** 503 — a dependency (MongoDB) is down. */
export class ServiceUnavailableError extends AppError {
  constructor(detail = "Service unavailable") {
    super(503, "Service Unavailable", detail);
  }
}

const ROOT_KEY = "_root";

/**
 * Flattens a Zod 4 error into `{ field: string[] }`. Nested paths are dotted (`items.0.name`),
 * issues without a path go under `_root`, and each unknown key of a strict object is reported
 * under its own name so a client-supplied computed field (`total`, `status`, ...) is named.
 */
export function fieldErrorsFromZod(error: z.ZodError): FieldErrors {
  const out = new Map<string, string[]>();
  const add = (key: string, message: string) => {
    const list = out.get(key);
    if (list) list.push(message);
    else out.set(key, [message]);
  };
  for (const issue of error.issues) {
    const prefix = issue.path.map(String).join(".");
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        add(prefix ? `${prefix}.${key}` : key, "Unrecognized field");
      }
    } else {
      add(prefix || ROOT_KEY, issue.message);
    }
  }
  return Object.fromEntries(out);
}
