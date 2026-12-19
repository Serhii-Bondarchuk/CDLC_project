import { z } from "zod";

const objectId = z.string({ error: "Must be a valid id" }).regex(/^[0-9a-fA-F]{24}$/, "Must be a valid id");

export const LINE_ITEM_TYPES = ["service", "medication"] as const;
export type LineItemType = (typeof LINE_ITEM_TYPES)[number];

/** Upper bound of one line's quantity; keeps `quantity × unitPrice` far from the safe-integer limit. */
export const MAX_LINE_ITEM_QUANTITY = 10000;

const quantity = z
  .number({ error: "Quantity must be a number" })
  .int("Quantity must be a whole number")
  .min(1, "Quantity must be at least 1")
  .max(MAX_LINE_ITEM_QUANTITY, `Quantity must be at most ${MAX_LINE_ITEM_QUANTITY}`);

/**
 * `POST /api/appointments/:id/line-items`. Strict: `unitPrice`, `lineTotal`, `total`, `nameSnapshot`
 * ... are computed on the server from the price list (BE-3), so a client that sends one gets a 400.
 */
export const addLineItemSchema = z.strictObject({
  type: z.enum(LINE_ITEM_TYPES, { error: "Must be service or medication" }),
  refId: objectId,
  quantity,
  performerId: objectId.optional(),
});

/**
 * `PATCH /api/appointments/:id/line-items/:itemId`: only the quantity and the performer change; the
 * price is the snapshot taken when the item was added. `performerId: null` clears the performer.
 */
export const updateLineItemSchema = z
  .strictObject({
    quantity: quantity.optional(),
    performerId: objectId.nullable().optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: "Provide at least one field to change",
  });

export type AddLineItemInput = z.output<typeof addLineItemSchema>;
export type UpdateLineItemInput = z.output<typeof updateLineItemSchema>;
