import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { catalogService } from "@/server/services/catalog-service";
import { updateServiceSchema } from "@/shared/schemas/service";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

export const GET = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "service:read");
    const { id } = await parseParams(params, paramsSchema);
    return NextResponse.json(await catalogService.getService(actor, id));
  },
  { auth: "required" },
);

export const PATCH = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "service:update");
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, updateServiceSchema);
    return NextResponse.json(await catalogService.updateService(actor, id, input));
  },
  { auth: "required" },
);

/** There is no hard delete: DELETE deactivates the service (`active: false`). */
export const DELETE = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "service:delete");
    const { id } = await parseParams(params, paramsSchema);
    return NextResponse.json(await catalogService.deactivateService(actor, id));
  },
  { auth: "required" },
);
