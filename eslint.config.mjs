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

/**
 * The imports a module's server or web package may not make. `banned` is
 * the core entry that side may not use. These blocks come last, because a
 * later block replaces a rule's options: the second repeats the digit rule.
 */
function modulePackage(side, banned) {
  const files = `packages/modules/*/${side}/**/*`;
  const dynamic = [dynamicImport(coreSource), dynamicImport(banned)];
  return [
    {
      files: [`${files}.{ts,tsx,js,mjs}`],
      rules: {
        "no-restricted-imports": ["error", { patterns: [coreSource, banned] }],
        "no-restricted-syntax": ["error", ...dynamic],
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
              onlyDependOnLibsWithTags: ["type:core", "type:shared"],
            },
            {
              sourceTag: "type:module-web",
              onlyDependOnLibsWithTags: ["type:shared", "type:ui"],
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
  ...modulePackage("server", {
    regex: "^@mediaapp/core/host$",
    message:
      "A module imports only @mediaapp/core and reaches the database, cache and queue through ctx.",
  }),
  ...modulePackage("web", {
    regex: "^@mediaapp/core(/.*)?$",
    message: "A module's web package imports shared and ui only.",
  }),
  prettier,
);
