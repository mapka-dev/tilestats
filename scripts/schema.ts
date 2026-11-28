import { writeFileSync } from "node:fs";
import { z } from "zod";
import {
  jsonSchemaMetadata,
  MixedAttributeSchema,
  RawIntegerSchema,
  VectorStatsSchema,
} from "../src/stats/schema.ts";

const rangeKeys = ["min", "max", "integer"];

export function generateSchema(): string {
  const { $schema, ...rest } = z.toJSONSchema(VectorStatsSchema, {
    target: "draft-2020-12",
    metadata: jsonSchemaMetadata,
    // RawInteger is a z.custom; the override below gives it its JSON form.
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema === RawIntegerSchema) {
        jsonSchema.type = "integer";
      } else if (zodSchema === MixedAttributeSchema) {
        // The range refinement has no JSON Schema form; this says the same structurally.
        const numerics = { anyOf: [{ required: ["number"] }, { required: ["bigint"] }] };
        jsonSchema.oneOf = [
          { properties: { types: numerics }, required: ["types", ...rangeKeys] },
          {
            properties: { types: { not: numerics } },
            required: ["types"],
            not: { anyOf: rangeKeys.map((key) => ({ required: [key] })) },
          },
        ];
      } else if (Object.keys(jsonSchema).length === 0) {
        throw new Error(`${zodSchema._zod.def.type} cannot be represented in JSON Schema`);
      }
    },
  });
  const schema = {
    $schema,
    $id: "https://mapka.dev/schema/vectorstats-1.json",
    title: "vectorstats version 1",
    ...rest,
  };
  return `${JSON.stringify(schema, null, 2)}\n`;
}

if (import.meta.main) {
  writeFileSync(new URL("../schema/vectorstats-1.json", import.meta.url), generateSchema());
}
