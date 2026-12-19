import { assertMinorUnits } from "./money";

/**
 * The server-side total (TASK BE-3, § 3.4): `total = Σ quantity × unitPrice` over the line items, in
 * integer minor units. Pure; the UI uses the same function only for its running total, the server
 * value is the one that is stored. Never trusts a stored or client-sent `lineTotal`.
 */

export interface PricedLine {
  quantity: number;
  unitPrice: number;
}

/** `quantity × unitPrice`. Both must be safe integers (`quantity` at least 1) and the product must stay a safe integer. */
export function calculateLineTotal(quantity: number, unitPrice: number): number {
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new RangeError("quantity must be an integer of at least 1");
  }
  assertMinorUnits(unitPrice, "unitPrice");
  const lineTotal = quantity * unitPrice;
  if (!Number.isSafeInteger(lineTotal)) throw new RangeError("lineTotal exceeds the safe integer range");
  return lineTotal;
}

/** The sum of every line's `quantity × unitPrice`; an empty list is 0. Throws `RangeError` when the sum leaves the safe integer range. */
export function calculateTotal(lineItems: readonly PricedLine[]): number {
  let total = 0;
  for (const item of lineItems) {
    total += calculateLineTotal(item.quantity, item.unitPrice);
    if (!Number.isSafeInteger(total)) throw new RangeError("total exceeds the safe integer range");
  }
  return total;
}
