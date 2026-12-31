import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import * as moduleEntry from "./index.ts";

// Core has two entries (module contract, section 3): `@mediaapp/core` for
// modules and `@mediaapp/core/host` for the host. These tests lint probe
// files with the repository's own ESLint config. The probes exist only in
// memory, at paths inside one of a module's packages.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SERVER = "packages/modules/probe/server/src/probe.ts";
const WEB = "packages/modules/probe/web/src/probe.ts";
const NOTIFICATIONS = "packages/modules/probe/notifications/src/probe.ts";
const API = "apps/api/src/probe.ts";

let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({
    cwd: root,
    // The probes belong to no Nx project, so the Nx boundary rule has nothing
    // to check; it would only warn when no project graph is cached.
    ruleFilter: ({ ruleId }) => ruleId !== "@nx/enforce-module-boundaries",
  });
}, 60_000);

/** The rules each line of `code` breaks, as `rule:line`. */
async function lint(file: string, code: string): Promise<string[]> {
  const results = await eslint.lintText(code, { filePath: join(root, file) });
  return results.flatMap((result) =>
    result.messages.map((message) => `${message.ruleId}:${message.line}`),
  );
}

/**
 * Whether lint refuses the import on the one line of `code`: a static import
 * by `no-restricted-imports`, an `import()` by `no-restricted-syntax`.
 */
async function refused(file: string, code: string): Promise<boolean> {
  const problems = await lint(file, `${code}\n`);
  return (
    problems.includes("no-restricted-imports:1") ||
    problems.includes("no-restricted-syntax:1")
  );
}

describe("the module entry", () => {
  it("exports nothing that opens a connection or picks an organization", () => {
    expect(Object.keys(moduleEntry).sort()).toEqual([
      "CoreError",
      "defineModule",
      "defineWorkflowStep",
      "moduleContext",
    ]);
  });
});

describe("module packages and core's entries", () => {
  const hostImport = [
    'import { createCache } from "@mediaapp/core/host";',
    'import { createDatabase } from "@mediaapp/core/host";',
    'import { withOrgContext } from "@mediaapp/core/host";',
    'export { withOrgContext } from "@mediaapp/core/host";',
    'import type { Database } from "@mediaapp/core/host";',
    'export const host = await import("@mediaapp/core/host");',
  ];

  for (const file of [SERVER, WEB]) {
    it(`refuses the host entry in ${file}`, async () => {
      for (const line of hostImport) {
        expect({ line, refused: await refused(file, line) }).toEqual({
          line,
          refused: true,
        });
      }
    }, 60_000);

    it(`refuses deep imports into core's source in ${file}`, async () => {
      for (const line of [
        'import { withOrgContext } from "@mediaapp/core/src/db/client.ts";',
        'import { createCache } from "@mediaapp/core/src/cache.ts";',
        'import { withOrgContext } from "../../../../core/src/db/client.ts";',
        'import { createDatabase } from "../../../../core/src/index.ts";',
        'export const db = await import("@mediaapp/core/src/db/client.ts");',
        'export const db = await import("../../../../core/src/db/client.ts");',
      ]) {
        expect({ line, refused: await refused(file, line) }).toEqual({
          line,
          refused: true,
        });
      }
    }, 60_000);
  }

  it("refuses every core entry in a module web package", async () => {
    for (const line of [
      'import { defineModule } from "@mediaapp/core";',
      'export const core = await import("@mediaapp/core");',
    ]) {
      expect({ line, refused: await refused(WEB, line) }).toEqual({
        line,
        refused: true,
      });
    }
  }, 60_000);

  it("lets a module's notifications package import shared only", async () => {
    for (const from of ["core", "core/host", "ui", "module-probe-server"]) {
      const line = `import "@mediaapp/${from}";`;
      expect({ line, refused: await refused(NOTIFICATIONS, line) }).toEqual({
        line,
        refused: true,
      });
    }
    expect(await lint(NOTIFICATIONS, 'import "@mediaapp/shared";\n')).toEqual(
      [],
    );
  }, 60_000);

  it("refuses another module's packages, but not notifications", async () => {
    for (const file of [SERVER, WEB]) {
      for (const from of ["module-other-server", "module-other-web"]) {
        const line = `import "@mediaapp/${from}";`;
        expect({ line, refused: await refused(file, line) }).toEqual({
          line,
          refused: true,
        });
      }
      expect(
        await lint(file, 'import "@mediaapp/module-probe-notifications";\n'),
      ).toEqual([]);
    }
  }, 60_000);

  /** Whether a module-package rule refuses the first line of `code`. */
  async function flagged(file: string, code: string): Promise<boolean> {
    const problems = await lint(file, `${code}\n`);
    return [
      "no-restricted-imports:1",
      "no-restricted-syntax:1",
      "no-restricted-globals:1",
    ].some((problem) => problems.includes(problem));
  }

  const refusedEverywhere = (title: string, lines: string[]) => {
    for (const file of [SERVER, WEB]) {
      it(`${title} in ${file}`, async () => {
        for (const line of lines) {
          expect({ line, flagged: await flagged(file, line) }).toEqual({
            line,
            flagged: true,
          });
        }
      }, 60_000);
    }
  };

  // A module opens no connection of its own: it gets the database, cache and
  // queue through ctx.
  refusedEverywhere("refuses database, cache and queue drivers", [
    'import pg from "pg";',
    'import { Pool } from "pg";',
    'import Redis from "ioredis";',
    'import { Queue } from "bullmq";',
    'import { createClient } from "redis";',
    'import postgres from "postgres";',
    'import { drizzle } from "drizzle-orm/node-postgres";',
    'import { sql } from "bun";',
    'export { Pool } from "pg";',
    'export const pg = await import("pg");',
    'export const redis = await import("ioredis");',
  ]);

  // A module reads no environment variables: its configuration comes from
  // ctx.settings.
  refusedEverywhere("refuses environment variables", [
    "export const url = process.env.DATABASE_URL;",
    'export const url = process.env["DATABASE_URL"];',
    "export const env = process.env;",
    'export const url = process["env"].DATABASE_URL;',
    "export const url = globalThis.process.env.DATABASE_URL;",
    "const { env } = process; export const url = env.DATABASE_URL;",
    'import { env } from "node:process";',
    'import process from "process";',
    "export const url = Bun.env.DATABASE_URL;",
    "export const url = import.meta.env.DATABASE_URL;",
  ]);

  // Lint can only check imports it can read: no require, and import() only
  // with a string literal.
  refusedEverywhere("refuses require and computed imports", [
    'import { createRequire } from "node:module";',
    'import module from "module";',
    'export const host = createRequire(import.meta.url)("@mediaapp/core/host");',
    'export const pg = require("pg");',
    "export const load = require;",
    'export const pg = import.meta.require("pg");',
    "export const load = (name: string) => import(`@mediaapp/core/${name}`);",
    'export const load = (name: string) => import("@mediaapp/core/" + name);',
    "export const load = (name: string) => import(name);",
    "export const host = await import(`@mediaapp/core/host`);",
  ]);

  it("still allows drizzle-orm's query builder and literal imports", async () => {
    const code = [
      'import { eq, sql } from "drizzle-orm";',
      'import { pgTable, text } from "drizzle-orm/pg-core";',
      "",
      'export const table = pgTable("probe", { id: text("id") });',
      "export const probe = [eq, sql];",
      'export const lazy = () => import("./probe.ts");',
      "",
    ].join("\n");
    expect(await lint(SERVER, code)).toEqual([]);
  }, 60_000);

  it("allows the module entry in a module server package", async () => {
    const code = [
      'import { CoreError, defineModule, moduleContext } from "@mediaapp/core";',
      "import type {",
      "  EventEnvelope,",
      "  JobDefinition,",
      "  ModuleContext,",
      "  ModuleManifest,",
      "  RequestModuleContext,",
      "  Transaction,",
      '} from "@mediaapp/core";',
      "",
      "export type Probe =",
      "  | EventEnvelope",
      "  | JobDefinition",
      "  | ModuleContext",
      "  | ModuleManifest",
      "  | RequestModuleContext",
      "  | Transaction;",
      "export const probe = [CoreError, moduleContext];",
      'export default defineModule({ id: "probe" });',
      "",
    ].join("\n");
    expect(await lint(SERVER, code)).toEqual([]);
  }, 60_000);

  it("allows the host entry in apps/api, but not core's source", async () => {
    expect(
      await lint(
        API,
        'import { createDatabase } from "@mediaapp/core/host";\n\nexport const probe = createDatabase;\n',
      ),
    ).toEqual([]);
    expect(
      await lint(
        API,
        'import { createDatabase } from "@mediaapp/core/src/db/client.ts";\n\nexport const probe = createDatabase;\n',
      ),
    ).toContain("no-restricted-imports:1");
  }, 60_000);
});

describe("module package tags", () => {
  // The lint rules above find module packages by path. Each package under
  // packages/modules/<id>/server, /web or /notifications must carry the
  // matching Nx tag, and each package with that tag must live there.
  const workspacePackages = (): string[] => {
    const dirs = (parent: string): string[] =>
      existsSync(join(root, parent))
        ? readdirSync(join(root, parent), { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => join(parent, entry.name))
        : [];
    return [
      ...dirs("apps"),
      ...dirs("packages"),
      ...dirs("packages/modules").flatMap(dirs),
    ].filter((dir) => existsSync(join(root, dir, "package.json")));
  };

  it("match the module package paths", () => {
    for (const dir of workspacePackages()) {
      const manifest = JSON.parse(
        readFileSync(join(root, dir, "package.json"), "utf8"),
      ) as { nx?: { tags?: string[] } };
      const tags = manifest.nx?.tags ?? [];
      const path = relative(root, join(root, dir)).split(sep).join("/");
      const side =
        /^packages\/modules\/[^/]+\/(server|web|notifications)$/.exec(
          path,
        )?.[1];
      expect({
        path,
        server: tags.includes("type:module-server"),
        web: tags.includes("type:module-web"),
        notifications: tags.includes("type:module-notifications"),
      }).toEqual({
        path,
        server: side === "server",
        web: side === "web",
        notifications: side === "notifications",
      });
    }
  });
});
