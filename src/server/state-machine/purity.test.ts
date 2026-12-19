import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = path.dirname(fileURLToPath(import.meta.url));

/** Imports of every production file of this folder, `from "x"` and `import "x"` alike. */
function importsOf(file: string): string[] {
  const source = readFileSync(path.join(DIR, file), "utf8");
  return [...source.matchAll(/(?:from|import)\s+["']([^"']+)["']/g)].map((match) => match[1]);
}

describe("state-machine core purity", () => {
  const files = readdirSync(DIR).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));

  it("contains the core files", () => {
    expect(files).toEqual(expect.arrayContaining(["edges.ts", "guards.ts", "evaluate.ts", "snapshot.ts"]));
  });

  it.each(["edges.ts", "guards.ts", "evaluate.ts", "snapshot.ts"])("%s imports no database, model, service or Node module", (file) => {
    for (const specifier of importsOf(file)) {
      expect(specifier, `${file} imports ${specifier}`).toMatch(/^(\.\/|@\/shared\/)/);
    }
  });
});
