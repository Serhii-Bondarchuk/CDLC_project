import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { petService } from "@/server/services/pet-service";
import { updatePetSchema } from "@/shared/schemas/pet";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

export const GET = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "pet:read");
    const { id } = await parseParams(params, paramsSchema);
    return NextResponse.json(await petService.get(actor, id));
  },
  { auth: "required" },
);

/**
 * Administrator: any pet field. Veterinarian: `weightKg` only (the direct update of the current
 * weight); any other field is 403 after the scope check (TASK § 5.4 step 5).
 */
export const PATCH = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "pet:update");
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, updatePetSchema);
    return NextResponse.json(await petService.update(actor, id, input));
  },
  { auth: "required" },
);

/** Soft delete: the pet disappears from lists and `GET`, the record is kept and its chip number is freed (DB-3). */
export const DELETE = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "pet:delete");
    const { id } = await parseParams(params, paramsSchema);
    await petService.remove(actor, id);
    return new Response(null, { status: 204 });
  },
  { auth: "required" },
);
