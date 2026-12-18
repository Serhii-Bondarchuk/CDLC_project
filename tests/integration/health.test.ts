import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET } from "@/app/api/health/route";
import { disconnectDb } from "@/server/db/connect";
import { closeTestDb, connectTestDb, DEFAULT_TEST_URI, applyTestEnv } from "../helpers/db";
import { invoke } from "../helpers/invoke";

beforeAll(async () => {
  await connectTestDb();
});

afterAll(async () => {
  await closeTestDb();
});

describe("GET /api/health", () => {
  it("returns 200 {status: ok} with the database up", async () => {
    const result = await invoke(GET, { path: "/api/health" });

    expect(result.status).toBe(200);
    expect(result.json).toEqual({ status: "ok", db: "up" });
  });

  it("returns 503 problem+json when the database cannot be reached", async () => {
    const unreachable = "mongodb://127.0.0.1:1/vetclinic_test";
    await disconnectDb();
    applyTestEnv(unreachable);

    try {
      const result = await invoke(GET, { path: "/api/health" });

      expect(result.status).toBe(503);
      expect(result.headers.get("content-type")).toContain("application/problem+json");
      expect(result.json).toMatchObject({ status: 503, title: "Service Unavailable" });
      expect(result.text).not.toContain("127.0.0.1");
    } finally {
      await disconnectDb();
      applyTestEnv(process.env.TEST_MONGODB_URI ?? DEFAULT_TEST_URI);
    }

    const recovered = await invoke(GET, { path: "/api/health" });
    expect(recovered.status).toBe(200);
  });
});
