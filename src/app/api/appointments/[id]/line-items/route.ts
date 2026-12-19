import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { lineItemService } from "@/server/services/line-item-service";
import { addLineItemSchema } from "@/shared/schemas/line-item";

export const dynamic = "force-dynamic";

type Params = { id: string };

const paramsSchema = z.strictObject({ id: objectIdSchema });

/** Adds a line item (price snapshotted from the price list) and returns the updated appointment. */
export const POST = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "lineItem:create");
    const { id } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, addLineItemSchema);
    return NextResponse.json(await lineItemService.add(actor, id, input), { status: 201 });
  },
  { auth: "required" },
);
