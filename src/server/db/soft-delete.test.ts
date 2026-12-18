import { describe, expect, it } from "vitest";
import { notDeleted, softDeletePatch } from "./soft-delete";

describe("softDeletePatch", () => {
  it("sets deletedAt and the mirrored isDeleted boolean together", () => {
    const now = new Date("2026-12-18T10:00:00.000Z");
    expect(softDeletePatch(now)).toEqual({ $set: { deletedAt: now, isDeleted: true } });
  });
});

describe("notDeleted", () => {
  it("matches documents that are not soft-deleted, including ones without the field", () => {
    expect(notDeleted).toEqual({ isDeleted: { $ne: true } });
  });
});
