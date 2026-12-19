import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams, parseSearchParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { prescriptionService } from "@/server/services/prescription-service";
import { createPrescriptionSchema, listPrescriptionsQuerySchema } from "@/shared/schemas/prescription";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

/**
 * The prescriptions of an appointment, oldest first. Prescriptions are never deleted (BE-1): this module
 * and `[rxId]/route.ts` export no DELETE, so Next.js answers 405 to it.
 */
export const GET = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "prescription:read");
    const { id } = await parseParams(params, paramsSchema);
    const query = await parseSearchParams(req, listPrescriptionsQuerySchema);
    return NextResponse.json(await prescriptionService.list(actor, id, query));
  },
  { auth: "required" },
);

/** Adds a prescription (assigned Veterinarian only, while the clinical fields are editable). */
export const POST = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "prescription:create");
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, createPrescriptionSchema);
    return NextResponse.json(await prescriptionService.create(actor, id, input), { status: 201 });
  },
  { auth: "required" },
);
