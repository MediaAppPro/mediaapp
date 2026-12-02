import { existsSync } from "node:fs";

// Bun loads .env on its own; give Vitest on Node.js the same values.
// Variables already set (for example in CI) are not overwritten.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}
