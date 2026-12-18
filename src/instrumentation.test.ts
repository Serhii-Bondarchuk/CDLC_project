import { afterEach, describe, expect, it, vi } from "vitest";
import { register } from "./instrumentation";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("register", () => {
  it("does nothing outside the Node.js runtime (the Edge bundle never loads Mongoose)", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await register();

    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("logs and continues when the database cannot be reached at start-up", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    // A missing AUTH_SECRET makes getEnv() throw before any connection is attempted.
    vi.stubEnv("AUTH_SECRET", "");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(register()).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledOnce();
    expect(String(error.mock.calls[0][0])).toContain("db_bootstrap_failed");
  });
});
