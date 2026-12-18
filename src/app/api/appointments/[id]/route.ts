import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan, assertRoleCanAny } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { appointmentService } from "@/server/services/appointment-service";
import { patchAppointmentSchema } from "@/shared/schemas/appointment";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

/** One appointment, through the scoped fetch: missing and out-of-scope are the same 404. */
export const GET = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "appointment:read");
    const { id } = await parseParams(params, paramsSchema);
    return NextResponse.json(await appointmentService.get(actor, id));
  },
  { auth: "required" },
);

/**
 * Booking fields (Administrator, including doctor reassignment) and clinical fields (assigned
 * Veterinarian) in one endpoint. The role-level check passes for both staff roles; which role may
 * send which field is decided by the service after the scoped fetch (403), then the status rules (409).
 */
export const PATCH = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCanAny(actor, ["appointment:update", "appointment:clinical:update"]);
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, patchAppointmentSchema);
    return NextResponse.json(await appointmentService.patch(actor, id, input));
  },
  { auth: "required" },
);
