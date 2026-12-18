import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { appointmentService } from "@/server/services/appointment-service";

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
