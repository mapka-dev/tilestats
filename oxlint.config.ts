import node from "@chyzwar/oxlint-config/node";
import { defineConfig } from "oxlint";

export default defineConfig({
  extends: [node],
  ignorePatterns: [".yarn/**", "dist/**", "vendor/**", "schema/**"],
  rules: {
    // A `default` covers the rest: the types `typeof` can return beyond those of a Scalar, the tile types we skip
    "typescript/switch-exhaustiveness-check": ["error", { considerDefaultExhaustiveForUnions: true }],
  },
});
