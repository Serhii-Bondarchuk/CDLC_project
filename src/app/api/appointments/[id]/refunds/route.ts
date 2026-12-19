import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { paymentService } from "@/server/services/payment-service";
import { refundSchema } from "@/shared/schemas/payment";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

/**
 * Records a refund (Administrator only; mandatory `reason`) and returns it with the updated appointment.
 * Refunds are listed by `GET .../payments` (`kind: "refund"`); this module exports no other method.
 */
export const POST = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "refund:create");
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, refundSchema);
    return NextResponse.json(await paymentService.refund(actor, id, input), { status: 201 });
  },
  { auth: "required" },
);
