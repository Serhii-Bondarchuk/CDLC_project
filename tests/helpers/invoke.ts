type RouteHandler<P> = (req: Request, ctx?: { params: Promise<P> }) => Response | Promise<Response>;

export interface InvokeOptions<P> {
  method?: string;
  /** Path and query, e.g. `/api/owners?page=2`; the host is irrelevant. */
  path?: string;
  /** Sent as JSON with `Content-Type: application/json`. */
  body?: unknown;
  /** Sent as is, for malformed-body tests. Wins over `body`. */
  rawBody?: string;
  headers?: Record<string, string>;
  /** `Cookie` header value, for example from the login helper of Increment 5. */
  cookie?: string;
  /** Dynamic route segments, delivered to the handler as a promise like Next.js 16 does. */
  params?: P;
}

export interface InvokeResult {
  status: number;
  headers: Headers;
  text: string;
  /** Parsed body, or `undefined` when the body is empty or not JSON. */
  json: unknown;
}

/** Calls a Route Handler with a real `Request`, the way the framework would. */
export async function invoke<P = Record<string, never>>(
  handler: RouteHandler<P>,
  options: InvokeOptions<P> = {},
): Promise<InvokeResult> {
  const { method = "GET", path = "/", body, rawBody, headers = {}, cookie, params } = options;
  const init: RequestInit = { method, headers: new Headers(headers) };
  const requestHeaders = init.headers as Headers;
  if (cookie) requestHeaders.set("cookie", cookie);
  if (rawBody !== undefined) {
    init.body = rawBody;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    if (!requestHeaders.has("content-type")) requestHeaders.set("content-type", "application/json");
  }

  const response = await handler(
    new Request(new URL(path, "http://localhost"), init),
    params ? { params: Promise.resolve(params) } : undefined,
  );
  const text = await response.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, text, json };
}
