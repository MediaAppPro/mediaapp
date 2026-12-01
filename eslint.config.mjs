import js from "@eslint/js";
import nx from "@nx/eslint-plugin";
import prettier from "eslint-config-prettier";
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
          depConstraints: [
            {
              sourceTag: "type:api",
              onlyDependOnLibsWithTags: [
                "type:core",
                "type:shared",
                "type:module",
              ],
            },
            {
              sourceTag: "type:web",
              onlyDependOnLibsWithTags: ["type:shared"],
            },
            {
              sourceTag: "type:module",
              onlyDependOnLibsWithTags: ["type:core", "type:shared"],
            },
            {
              sourceTag: "type:core",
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
  prettier,
);
