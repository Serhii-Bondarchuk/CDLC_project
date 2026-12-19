import { NextResponse } from "next/server";
import { z } from "zod";
import { assertRoleCan } from "@/server/auth/policy";
import { objectIdSchema, parseJson, parseParams } from "@/server/http/parse";
import { withApi } from "@/server/http/with-api";
import { lineItemService } from "@/server/services/line-item-service";
import { updateLineItemSchema } from "@/shared/schemas/line-item";

export const dynamic = "force-dynamic";

type Params = { id: string; itemId: string };

const paramsSchema = z.strictObject({ id: objectIdSchema, itemId: objectIdSchema });

/** Changes the quantity or performer of one line item; returns the updated appointment. */
export const PATCH = withApi<Params>(
  async (req, { actor, params }) => {
    assertRoleCan(actor, "lineItem:update");
    const { id, itemId } = await parseParams(params, paramsSchema);
    const input = await parseJson(req, updateLineItemSchema);
    return NextResponse.json(await lineItemService.update(actor, id, itemId, input));
  },
  { auth: "required" },
);

/** Removes one line item; returns the updated appointment (200, not 204: the view carries the new total). */
export const DELETE = withApi<Params>(
  async (_req, { actor, params }) => {
    assertRoleCan(actor, "lineItem:delete");
    const { id, itemId } = await parseParams(params, paramsSchema);
    return NextResponse.json(await lineItemService.remove(actor, id, itemId));
  },
  { auth: "required" },
);
