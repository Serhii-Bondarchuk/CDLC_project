import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/health/route";

describe("test runner", () => {
  it("runs unit tests and resolves the @ alias to src/", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok" });
  });
});
