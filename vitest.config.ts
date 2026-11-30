import { defineConfig } from "vitest/config";

// Runs the shared test suite on Node.js. On Bun the same files run with `bun test`.
export default defineConfig({
  test: {
    globals: true,
    include: [
      "apps/*/src/**/*.test.{ts,tsx}",
      "packages/**/src/**/*.test.{ts,tsx}",
    ],
  },
});
