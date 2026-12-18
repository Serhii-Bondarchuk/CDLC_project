import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { catalogService } from "@/server/services/catalog-service";
import { updateMedicationSchema } from "@/shared/schemas/medication";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

export const GET = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "medication:read");
    const { id } = await parseParams(params, paramsSchema);
    return NextResponse.json(await catalogService.getMedication(actor, id));
  },
  { auth: "required" },
);

export const PATCH = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "medication:update");
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, updateMedicationSchema);
    return NextResponse.json(await catalogService.updateMedication(actor, id, input));
  },
  { auth: "required" },
);

/** There is no hard delete: DELETE deactivates the medication (`active: false`). */
export const DELETE = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "medication:delete");
    const { id } = await parseParams(params, paramsSchema);
    return NextResponse.json(await catalogService.deactivateMedication(actor, id));
  },
  { auth: "required" },
);
