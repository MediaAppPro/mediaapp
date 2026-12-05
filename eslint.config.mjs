import js from "@eslint/js";
import nx from "@nx/eslint-plugin";
import prettier from "eslint-config-prettier";
import tailwind from "eslint-plugin-better-tailwindcss";
import tseslint from "typescript-eslint";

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
  prettier,
);
