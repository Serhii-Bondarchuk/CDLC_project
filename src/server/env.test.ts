import { afterEach, describe, expect, it } from "vitest";
import { EnvError, getEnv, parseEnv, resetEnvCache } from "./env";

const SECRET = "x".repeat(32);

describe("parseEnv", () => {
  it("applies defaults when only AUTH_SECRET is given", () => {
    expect(parseEnv({ AUTH_SECRET: SECRET })).toEqual({
      MONGODB_URI: "mongodb://127.0.0.1:27017/vetclinic_dev",
      AUTH_SECRET: SECRET,
      ATTACHMENTS_DIR: "./storage/attachments",
      NEXT_PUBLIC_CURRENCY: "EUR",
    });
  });

  it("keeps explicit values", () => {
    const env = parseEnv({
      MONGODB_URI: "mongodb://127.0.0.1:27017/vetclinic_test",
      AUTH_SECRET: SECRET,
      ATTACHMENTS_DIR: "/tmp/files",
      NEXT_PUBLIC_CURRENCY: "USD",
    });
    expect(env.MONGODB_URI).toBe("mongodb://127.0.0.1:27017/vetclinic_test");
    expect(env.ATTACHMENTS_DIR).toBe("/tmp/files");
    expect(env.NEXT_PUBLIC_CURRENCY).toBe("USD");
  });

  it("rejects a missing AUTH_SECRET with a readable message", () => {
    expect(() => parseEnv({})).toThrow(EnvError);
    expect(() => parseEnv({})).toThrow(/AUTH_SECRET/);
  });

  it("rejects a short AUTH_SECRET and names the rule", () => {
    expect(() => parseEnv({ AUTH_SECRET: "short" })).toThrow(/AUTH_SECRET: must be at least 32 characters/);
  });

  it("lists every invalid variable in one error", () => {
    try {
      parseEnv({ AUTH_SECRET: "short", MONGODB_URI: "http://nope", NEXT_PUBLIC_CURRENCY: "euro" });
      expect.unreachable("parseEnv should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      const message = (error as EnvError).message;
      expect(message).toContain("AUTH_SECRET");
      expect(message).toContain("MONGODB_URI");
      expect(message).toContain("NEXT_PUBLIC_CURRENCY");
      expect((error as EnvError).issues).toHaveLength(3);
    }
  });

  it("does not echo the secret value in the error", () => {
    expect(() => parseEnv({ AUTH_SECRET: "super-secret-short" })).not.toThrow(/super-secret-short/);
  });
});

describe("getEnv", () => {
  const original = process.env.AUTH_SECRET;

  afterEach(() => {
    if (original === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = original;
    resetEnvCache();
  });

  it("is lazy: importing the module does not read process.env", () => {
    delete process.env.AUTH_SECRET;
    resetEnvCache();
    expect(() => getEnv()).toThrow(/AUTH_SECRET/);
  });

  it("reads process.env once and caches the result", () => {
    process.env.AUTH_SECRET = SECRET;
    resetEnvCache();
    const first = getEnv();
    process.env.AUTH_SECRET = "y".repeat(40);
    expect(getEnv()).toBe(first);
  });
});
