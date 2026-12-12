import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import * as moduleEntry from "./index.ts";

// Core has two entries (module contract, section 3): `@mediaapp/core` for
// modules and `@mediaapp/core/host` for the host. These tests lint probe
// files with the repository's own ESLint config. The probes exist only in
// memory, at paths inside a module's server or web package.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SERVER = "packages/modules/probe/server/src/probe.ts";
const WEB = "packages/modules/probe/web/src/probe.ts";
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
  // packages/modules/<id>/server or /web must carry the matching Nx tag, and
  // each package with that tag must live there.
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
      const side = /^packages\/modules\/[^/]+\/(server|web)$/.exec(path)?.[1];
      expect({
        path,
        server: tags.includes("type:module-server"),
        web: tags.includes("type:module-web"),
      }).toEqual({ path, server: side === "server", web: side === "web" });
    }
  });
});
