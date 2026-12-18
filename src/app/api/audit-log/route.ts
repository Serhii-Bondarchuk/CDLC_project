import { NextResponse } from "next/server";
import { assertRoleCan } from "@/server/auth/policy";
import { MethodNotAllowedError } from "@/server/http/errors";
import { parseSearchParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { auditService } from "@/server/services/audit-service";
import { listAuditLogQuerySchema } from "@/shared/schemas/audit";

export const dynamic = "force-dynamic";

/** BE-5 audit log: Administrator only, append-only, filtered and paginated. Flushes stuck outbox entries first. */
export const GET = withApi(
  async (req, { actor }) => {
    assertRoleCan(actor, "auditLog:read");
    const query = await parseSearchParams(req, listAuditLogQuerySchema);
    return NextResponse.json(await auditService.list(actor, query));
  },
  { auth: "required" },
);

// The log has no write endpoints (BE-5). Each write method answers 405 `Allow: GET` before any
// other check, so these are `public`: no session, role or body is looked at first (TASK § 5.4).
function methodNotAllowed(): never {
  throw new MethodNotAllowedError(["GET"]);
}

export const POST = withApi(methodNotAllowed, { auth: "public" });
export const PUT = withApi(methodNotAllowed, { auth: "public" });
export const PATCH = withApi(methodNotAllowed, { auth: "public" });
export const DELETE = withApi(methodNotAllowed, { auth: "public" });
