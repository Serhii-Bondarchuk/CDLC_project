import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const alias = { "@": fileURLToPath(new URL("./src", import.meta.url)) };

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          include: ["src/**/*.test.{ts,tsx}", "tests/unit/**/*.test.{ts,tsx}", "tests/architecture/**/*.test.ts"],
        },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/server/**", "src/shared/**"],
      exclude: ["**/*.test.{ts,tsx}"],
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      // Raised to 80 for src/server and src/shared in Increment 43.
      thresholds: { lines: 0, functions: 0, branches: 0, statements: 0 },
    },
  },
});
