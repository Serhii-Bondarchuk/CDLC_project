import { describe, expect, it } from "vitest";
import { listAuditLogQuerySchema } from "./audit";

const ID = "0123456789abcdef01234567";

describe("listAuditLogQuerySchema", () => {
  it("defaults to the first page of 20 and no filters", () => {
    expect(listAuditLogQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
  });

  it("accepts every filter and turns the dates into UTC Date values", () => {
    const parsed = listAuditLogQuerySchema.parse({
      entityType: " Appointment ",
      entityId: ID,
      actorId: ID,
      from: "2026-03-05",
      to: "2026-03-10",
      page: "2",
      pageSize: "50",
    });
    expect(parsed).toMatchObject({ entityType: "Appointment", entityId: ID, actorId: ID, page: 2, pageSize: 50 });
    expect(parsed.from?.toISOString()).toBe("2026-03-05T00:00:00.000Z");
    expect(parsed.to?.toISOString()).toBe("2026-03-10T23:59:59.999Z");
  });

  it("takes an ISO date-time exactly, with its offset", () => {
    const parsed = listAuditLogQuerySchema.parse({ from: "2026-03-05T10:00:00+02:00", to: "2026-03-05T10:00:00Z" });
    expect(parsed.from?.toISOString()).toBe("2026-03-05T08:00:00.000Z");
    expect(parsed.to?.toISOString()).toBe("2026-03-05T10:00:00.000Z");
  });

  it.each([
    ["entityId", "nope"],
    ["actorId", "nope"],
    ["from", "yesterday"],
    ["to", "2026-13-40"],
    ["entityType", ""],
    ["pageSize", "101"],
    ["page", "0"],
  ])("rejects an invalid %s", (key, value) => {
    const result = listAuditLogQuerySchema.safeParse({ [key]: value });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].path[0]).toBe(key);
  });

  it("rejects from after to, and unknown keys", () => {
    expect(listAuditLogQuerySchema.safeParse({ from: "2026-03-10", to: "2026-03-01" }).success).toBe(false);
    expect(listAuditLogQuerySchema.safeParse({ from: "2026-03-10", to: "2026-03-10" }).success).toBe(true);
    expect(listAuditLogQuerySchema.safeParse({ bogus: "1" }).success).toBe(false);
  });
});
