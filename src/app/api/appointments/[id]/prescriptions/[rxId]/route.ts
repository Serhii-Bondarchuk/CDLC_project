import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { prescriptionService } from "@/server/services/prescription-service";
import { updatePrescriptionSchema } from "@/shared/schemas/prescription";

export const dynamic = "force-dynamic";

type Params = { id: string; rxId: string };

const paramsSchema = z.strictObject({ id: objectIdSchema, rxId: objectIdSchema });

/** Changes a prescription (assigned Veterinarian only, while the clinical fields are editable). */
export const PATCH = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "prescription:update");
    const { id, rxId } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, updatePrescriptionSchema);
    return NextResponse.json(await prescriptionService.update(actor, id, rxId, input));
  },
  { auth: "required" },
);
