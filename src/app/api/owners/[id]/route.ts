import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { ownerService } from "@/server/services/owner-service";
import { updateOwnerSchema } from "@/shared/schemas/owner";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

export const GET = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "owner:read");
    const { id } = await parseParams(params, paramsSchema);
    return NextResponse.json(await ownerService.get(actor, id));
  },
  { auth: "required" },
);

export const PATCH = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "owner:update");
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, updateOwnerSchema);
    return NextResponse.json(await ownerService.update(actor, id, input));
  },
  { auth: "required" },
);

/** Soft delete: the owner disappears from lists and `GET`, the record is kept (DB-3). */
export const DELETE = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "owner:delete");
    const { id } = await parseParams(params, paramsSchema);
    await ownerService.remove(actor, id);
    return new Response(null, { status: 204 });
  },
  { auth: "required" },
);
