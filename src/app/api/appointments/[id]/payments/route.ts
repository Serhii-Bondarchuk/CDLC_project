import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams, parseSearchParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { paymentService } from "@/server/services/payment-service";
import { listPaymentsQuerySchema, paymentSchema } from "@/shared/schemas/payment";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

/**
 * Payments and refunds of the appointment, oldest first (pending entries are invisible). Payments are
 * immutable (rule 14.3): this module exports no PATCH, PUT or DELETE, so Next.js answers 405 to them.
 */
export const GET = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "payment:read");
    const { id } = await parseParams(params, paramsSchema);
    const query = await parseSearchParams(req, listPaymentsQuerySchema);
    return NextResponse.json(await paymentService.list(actor, id, query));
  },
  { auth: "required" },
);

/** Records a payment (Administrator only) and returns it with the updated appointment. */
export const POST = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "payment:create");
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, paymentSchema);
    return NextResponse.json(await paymentService.record(actor, id, input), { status: 201 });
  },
  { auth: "required" },
);
