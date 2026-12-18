import { describe, expect, it } from "vitest";
import { parseEnv } from "@/server/env";

describe("test runner", () => {
  it("runs unit tests and resolves the @ alias to src/", () => {
    const env = parseEnv({ AUTH_SECRET: "x".repeat(32) });
    expect(env.NEXT_PUBLIC_CURRENCY).toBe("EUR");
  });
});
