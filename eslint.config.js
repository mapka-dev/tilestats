import nodeConfig from "@chyzwar/eslint-config/node";

export default [
  ...nodeConfig,
  {
    ignores: [
      ".yarn/",
      "dist/",
      "vendor/",
      "schema/",
    ],
  },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    languageOptions: {
      parserOptions: {
        tsconfigRootDir: import.meta.dirname,
        projectService: {
          allowDefaultProject: ["scripts/*.ts"],
        },
      },
    },
    rules: {
      // A `default` covers the rest: the types `typeof` can return beyond those of a Scalar, the tile types we skip.
      "@typescript-eslint/switch-exhaustiveness-check": ["error", { considerDefaultExhaustiveForUnions: true }],
    },
  },
];
