import { writeFileSync } from "node:fs";
import { z } from "zod";
import { jsonSchemaMetadata, VectorStatsSchema } from "../src/schema.ts";

export function generateSchema(): string {
  const { $schema, ...rest } = z.toJSONSchema(VectorStatsSchema, {
    target: "draft-2020-12",
    metadata: jsonSchemaMetadata,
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
