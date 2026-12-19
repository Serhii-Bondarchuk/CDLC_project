import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { transitionAppointment } from "@/server/state-machine/transition";
import { transitionSchema } from "@/shared/schemas/transition";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

/**
 * Moves the appointment along one edge of the state machine. Pet Owner: 403 before the id or body is
 * looked at; malformed id or body 400; missing or unassigned 404; then the edge rules (409 / 403 / 400 / 409).
 */
export const POST = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "transition:post");
    const { id } = await parseParams(params, paramsSchema);
    const { to, reason } = await parseJson(req, transitionSchema);
    return NextResponse.json(await transitionAppointment(actor, id, to, reason));
  },
  { auth: "required" },
);
