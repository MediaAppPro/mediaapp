import { existsSync } from "node:fs";
import { defineConfig } from "drizzle-kit";

if (!process.env["DATABASE_URL"] && existsSync("../../.env")) {
  process.loadEnvFile("../../.env");
}

// Each package that owns tables keeps its own migrations and its own
// migrations table, so packages never share migration history.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./migrations",
  migrations: { table: "core_migrations", schema: "drizzle" },
  dbCredentials: { url: process.env["DATABASE_URL"] ?? "" },
});
