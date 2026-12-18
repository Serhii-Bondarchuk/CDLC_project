import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

// TASK § 6.1: typescript-eslint and eslint-config-next declare `typescript <6.1.0`.
// Do not upgrade to 6.1 / 7 until they support it; then re-verify lint, typecheck and build.
const MIN = [6, 0, 0] as const;
const MAX_EXCLUSIVE = [6, 1, 0] as const;

function parse(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) throw new Error(`Cannot parse version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function isWithinPinnedRange(version: string): boolean {
  const parsed = parse(version);
  return compare(parsed, MIN) >= 0 && compare(parsed, MAX_EXCLUSIVE) < 0;
}

/** Lowest version a range such as "~6.0.3", "^7.0.0", "6.0.3" or ">=6.0 <6.1" allows. */
function lowerBoundOf(range: string): string {
  const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(range);
  if (!match) throw new Error(`Cannot parse range: ${range}`);
  return `${match[1]}.${match[2] ?? "0"}.${match[3] ?? "0"}`;
}

describe("TypeScript version pin (TASK § 6.1)", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    devDependencies?: Record<string, string>;
    dependencies?: Record<string, string>;
    overrides?: Record<string, unknown>;
  };

  it("keeps the declared range within >=6.0 <6.1", () => {
    const range = pkg.devDependencies?.typescript ?? pkg.dependencies?.typescript;
    expect(range, "typescript must be declared").toBeDefined();
    expect(range).toMatch(/^~6\.0\.\d+$/);
    expect(isWithinPinnedRange(lowerBoundOf(range as string))).toBe(true);
  });

  it("has no overrides that force a TypeScript version", () => {
    expect(pkg.overrides?.typescript).toBeUndefined();
  });

  it("has an installed TypeScript that satisfies the range", () => {
    const installed = (require("typescript/package.json") as { version: string }).version;
    expect(isWithinPinnedRange(installed)).toBe(true);
  });

  it("rejects versions outside the range", () => {
    expect(isWithinPinnedRange("7.0.0")).toBe(false);
    expect(isWithinPinnedRange("6.1.0")).toBe(false);
    expect(isWithinPinnedRange("5.9.3")).toBe(false);
    expect(isWithinPinnedRange("6.0.3")).toBe(true);
  });
});
