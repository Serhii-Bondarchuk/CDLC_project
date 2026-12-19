import { describe, expect, it } from "vitest";
import { addLineItemSchema, MAX_LINE_ITEM_QUANTITY, updateLineItemSchema } from "./line-item";

const REF = "64b7f0c2a1b2c3d4e5f60718";
const PERFORMER = "64b7f0c2a1b2c3d4e5f60719";

const failingFields = (error: { issues: { path: PropertyKey[] }[] }) =>
  [...new Set(error.issues.map((issue) => String(issue.path[0])))].sort();

describe("addLineItemSchema", () => {
  it("accepts a service or a medication, with and without a performer", () => {
    expect(addLineItemSchema.parse({ type: "service", refId: REF, quantity: 1 })).toEqual({
      type: "service",
      refId: REF,
      quantity: 1,
    });
    expect(
      addLineItemSchema.parse({ type: "medication", refId: REF, quantity: 3, performerId: PERFORMER }),
    ).toEqual({ type: "medication", refId: REF, quantity: 3, performerId: PERFORMER });
  });

  it.each([
    ["unitPrice", { unitPrice: 1 }],
    ["lineTotal", { lineTotal: 1 }],
    ["total", { total: 1 }],
    ["nameSnapshot", { nameSnapshot: "x" }],
    ["categorySnapshot", { categorySnapshot: "vaccination" }],
    ["id", { id: REF }],
  ])("rejects the client-supplied computed field %s", (field, extra) => {
    const result = addLineItemSchema.safeParse({ type: "service", refId: REF, quantity: 1, ...extra });
    expect(result.success).toBe(false);
    const issue = result.error?.issues[0] as { code: string; keys?: string[] };
    expect(issue.code).toBe("unrecognized_keys");
    expect(issue.keys).toEqual([field]);
  });

  it.each([0, -1, 1.5, "2", null, MAX_LINE_ITEM_QUANTITY + 1])("rejects quantity %j", (quantity) => {
    const result = addLineItemSchema.safeParse({ type: "service", refId: REF, quantity });
    expect(result.success).toBe(false);
    expect(result.error && failingFields(result.error)).toEqual(["quantity"]);
  });

  it("accepts the maximum quantity", () => {
    expect(addLineItemSchema.safeParse({ type: "service", refId: REF, quantity: MAX_LINE_ITEM_QUANTITY }).success).toBe(true);
  });

  it("rejects a missing or malformed type, refId and performerId", () => {
    const result = addLineItemSchema.safeParse({ type: "gift", refId: "nope", quantity: 1, performerId: "x" });
    expect(result.success).toBe(false);
    expect(result.error && failingFields(result.error)).toEqual(["performerId", "refId", "type"]);
    expect(addLineItemSchema.safeParse({}).success).toBe(false);
  });
});

describe("updateLineItemSchema", () => {
  it("accepts a quantity, a performer, or null to clear the performer", () => {
    expect(updateLineItemSchema.parse({ quantity: 4 })).toEqual({ quantity: 4 });
    expect(updateLineItemSchema.parse({ performerId: PERFORMER })).toEqual({ performerId: PERFORMER });
    expect(updateLineItemSchema.parse({ performerId: null })).toEqual({ performerId: null });
  });

  it("needs at least one field", () => {
    expect(updateLineItemSchema.safeParse({}).success).toBe(false);
  });

  it.each(["unitPrice", "lineTotal", "total", "type", "refId"])("rejects %s", (field) => {
    expect(updateLineItemSchema.safeParse({ quantity: 1, [field]: 1 }).success).toBe(false);
  });

  it("rejects an invalid quantity", () => {
    for (const quantity of [0, 1.2, -3, MAX_LINE_ITEM_QUANTITY + 1]) {
      expect(updateLineItemSchema.safeParse({ quantity }).success).toBe(false);
    }
  });
});
