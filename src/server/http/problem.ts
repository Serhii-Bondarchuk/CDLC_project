import { AppError, ValidationError } from "./errors";

export const PROBLEM_CONTENT_TYPE = "application/problem+json";

/** RFC 9457 problem details; `errors` is the per-field extension used for 400 responses. */
export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  detail: string;
  errors?: Record<string, string[]>;
}

export function problemBody(error: AppError): ProblemBody {
  const body: ProblemBody = {
    type: "about:blank",
    title: error.title,
    status: error.status,
    detail: error.detail,
  };
  if (error instanceof ValidationError) body.errors = error.errors;
  return body;
}

/** Builds the `application/problem+json` response for an `AppError`. */
export function problem(error: AppError): Response {
  return new Response(JSON.stringify(problemBody(error)), {
    status: error.status,
    headers: {
      ...error.headers,
      "Content-Type": PROBLEM_CONTENT_TYPE,
      "Cache-Control": "no-store",
    },
  });
}
