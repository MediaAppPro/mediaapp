import { existsSync, readdirSync } from "node:fs";
import { URL } from "node:url";
import js from "@eslint/js";
import nx from "@nx/eslint-plugin";
import prettier from "eslint-config-prettier";
import tailwind from "eslint-plugin-better-tailwindcss";
import tseslint from "typescript-eslint";

/** Core's source files, reached by package subpath or by relative path. */
const coreSource = {
  regex: "^@mediaapp/core/(?!host$)|(^|/)core/src(/|$)",
  message:
    "Import core through @mediaapp/core (modules) or @mediaapp/core/host (the host), never its source files.",
};

/** Formatters that pick the digits themselves (see the block that uses them). */
const latinDigits = [
  {
    selector:
      ":matches(NewExpression, CallExpression)[callee.object.name='Intl'][callee.property.name=/^(NumberFormat|DateTimeFormat|RelativeTimeFormat|DurationFormat)$/]",
    message:
      "Use numberFormat or dateTimeFormat from @mediaapp/ui: they keep digits Latin in every language.",
  },
  {
    selector:
      "CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/]",
    message:
      "Use numberFormat or dateTimeFormat from @mediaapp/ui: they keep digits Latin in every language.",
  },
];

/**
 * `no-restricted-imports` checks only static imports, so a module's `import()`
 * is checked with `no-restricted-syntax`. Its regexes cannot hold "/", so it
 * is written as \x2F.
 */
function dynamicImport({ regex, message }) {
  return {
    selector: `ImportExpression[source.value=/${regex.replaceAll("/", "\\x2F")}/]`,
    message,
  };
}

/** A module opens no connection of its own: no database, cache or queue driver. */
const drivers = {
  regex:
    "^(pg|pg-.+|postgres|@neondatabase/.+|@vercel/postgres|mysql2?|mongodb|mongoose|sqlite3|better-sqlite3|ioredis|iovalkey|redis|@redis/.+|@valkey/.+|bullmq|bull|bee-queue|amqplib|kafkajs|bun|bun:.+|drizzle-orm/(node-postgres|postgres-js|pg-proxy|pglite|neon-http|neon-serverless|vercel-postgres|bun-sql)(/.*)?)$",
  message:
    "A module opens no connection of its own: it reaches the database, cache and queue through ctx.",
};

/** A module reads no environment variables: configuration comes from ctx.settings. */
const ENV_MESSAGE =
  "A module reads no environment variables: its configuration comes from ctx.settings.";
const environment = {
  regex: "^(node:)?process$",
  message: ENV_MESSAGE,
};

/** Lint checks only the imports it can read: no require of any kind. */
const REQUIRE_MESSAGE =
  "A module imports with import statements or import() of a string literal, never require.";
const nodeModule = { regex: "^(node:)?module$", message: REQUIRE_MESSAGE };

/** The syntax a module package may not use, besides the import rules. */
const moduleSyntax = [
  {
    selector: "MemberExpression[object.name='process'][property.name='env']",
    message: ENV_MESSAGE,
  },
  {
    selector: "MemberExpression[object.name='process'][property.value='env']",
    message: ENV_MESSAGE,
  },
  {
    selector:
      "MemberExpression[object.property.name='process'][property.name='env']",
    message: ENV_MESSAGE,
  },
  {
    selector:
      "VariableDeclarator[init.name='process'][id.type='ObjectPattern']",
    message: ENV_MESSAGE,
  },
  {
    selector: "MemberExpression[object.name='Bun'][property.name='env']",
    message: ENV_MESSAGE,
  },
  {
    selector:
      "MemberExpression[object.type='MetaProperty'][property.name=/^(env|require)$/]",
    message: `${ENV_MESSAGE} ${REQUIRE_MESSAGE}`,
  },
  {
    selector: "CallExpression[callee.name='createRequire']",
    message: REQUIRE_MESSAGE,
  },
  {
    selector: "CallExpression[callee.property.name='createRequire']",
    message: REQUIRE_MESSAGE,
  },
  {
    selector: "ImportExpression[source.type!='Literal']",
    message: "A module calls import() only with a string literal.",
  },
];

/**
 * The modules the rules below are for: any (`*`), then each one in this
 * repository by its id, so that it is told from the others.
 */
const modulesFolder = new URL("./packages/modules/", import.meta.url);
const moduleIds = [
  "*",
  ...(existsSync(modulesFolder)
    ? readdirSync(modulesFolder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => name)
    : []),
];

/**
 * The imports one of a module's packages may not make. `banned` is the core
 * entry that side may not use. The Nx rule knows kinds of packages, not
 * which module they are of, so another module's notifications are refused
 * here. These blocks come last, because a later block replaces a rule's
 * options: the second repeats the digit rule.
 */
function modulePackage(id, side, banned) {
  const files = `packages/modules/${id}/${side}/**/*`;
  const own = id === "*" ? ".+" : id;
  const otherModules = {
    regex: `^@mediaapp/module-(?!${own}-notifications$)`,
    message: "A module never imports another module.",
  };
  const refused = [
    coreSource,
    banned,
    otherModules,
    drivers,
    environment,
    nodeModule,
  ];
  const dynamic = [...refused.map(dynamicImport), ...moduleSyntax];
  return [
    {
      files: [`${files}.{ts,tsx,js,mjs}`],
      rules: {
        "no-restricted-imports": ["error", { patterns: refused }],
        "no-restricted-syntax": ["error", ...dynamic],
        "no-restricted-globals": [
          "error",
          { name: "require", message: REQUIRE_MESSAGE },
        ],
      },
    },
    {
      files: [`${files}.{ts,tsx}`],
      ignores: ["**/*.test.{ts,tsx}"],
      rules: { "no-restricted-syntax": ["error", ...latinDigits, ...dynamic] },
    },
  ];
}

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/",
      "**/dist/",
      "**/.next/",
      "**/.source/",
      ".nx/",
      // Agent worktrees: each holds a copy of the repository.
      ".claude/",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  ...nx.configs["flat/base"],
  {
    files: ["**/*.{ts,tsx,js,mjs}"],
    rules: {
      "@nx/enforce-module-boundaries": [
        "error",
        {
          enforceBuildableLibDependency: false,
          allow: [],
          // The allowed-imports table from the module contract, section 3.
          depConstraints: [
            {
              sourceTag: "type:api",
              onlyDependOnLibsWithTags: [
                "type:core",
                "type:shared",
                "type:module-server",
              ],
            },
            {
              sourceTag: "type:web",
              onlyDependOnLibsWithTags: [
                "type:shared",
                "type:ui",
                "type:module-web",
              ],
            },
            {
              sourceTag: "type:module-server",
              onlyDependOnLibsWithTags: [
                "type:core",
                "type:shared",
                "type:module-notifications",
              ],
            },
            {
              sourceTag: "type:module-web",
              onlyDependOnLibsWithTags: [
                "type:shared",
                "type:ui",
                "type:module-notifications",
              ],
            },
            {
              sourceTag: "type:module-notifications",
              onlyDependOnLibsWithTags: ["type:shared"],
            },
            {
              sourceTag: "type:core",
              onlyDependOnLibsWithTags: ["type:shared"],
            },
            {
              sourceTag: "type:ui",
              onlyDependOnLibsWithTags: ["type:shared"],
            },
            {
              sourceTag: "type:shared",
              onlyDependOnLibsWithTags: ["type:shared"],
            },
            {
              sourceTag: "type:docs",
              onlyDependOnLibsWithTags: ["type:shared"],
            },
          ],
        },
      ],
    },
  },
  // Core has two entries (module contract, section 3): `@mediaapp/core` for
  // modules and `@mediaapp/core/host` for apps/api and tests. The Nx rule sees
  // one project and cannot tell them apart, so this block and the module
  // package blocks at the end do.
  {
    files: ["**/*.{ts,tsx,js,mjs}"],
    ignores: ["packages/core/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [coreSource] }],
    },
  },
  {
    // Layout uses logical CSS properties, so it works in both directions:
    // `ms-4`, not `ml-4`. Physical classes are allowed only behind `ltr:` or
    // `rtl:`.
    files: ["**/*.{tsx,jsx}"],
    plugins: { "better-tailwindcss": tailwind },
    settings: {
      "better-tailwindcss": { entryPoint: "apps/web/src/app.css" },
    },
    rules: { "better-tailwindcss/enforce-logical-properties": "error" },
  },
  {
    // Digits are Latin (0-9) in every language (ui-direction-f.md, section
    // 3). `Intl` picks Arabic-Indic digits for some Arabic locales, so
    // formatters are made in one place, where the digits are pinned.
    files: ["**/*.{ts,tsx}"],
    ignores: ["packages/ui/src/lib/locale.ts", "**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": ["error", ...latinDigits],
    },
  },
  ...moduleIds.flatMap((id) => [
    ...modulePackage(id, "server", {
      regex: "^@mediaapp/core/host$",
      message:
        "A module imports only @mediaapp/core and reaches the database, cache and queue through ctx.",
    }),
    ...modulePackage(id, "web", {
      regex: "^@mediaapp/core(/.*)?$",
      message:
        "A module's web package imports shared, ui and its own notifications only.",
    }),
    ...modulePackage(id, "notifications", {
      regex: "^@mediaapp/(?!shared$)",
      message: "A module's notifications package imports shared only.",
    }),
  ]),
  prettier,
);
