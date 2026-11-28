import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";

const schema = JSON.parse(
  readFileSync(new URL("../../../schema/vectorstats-1.json", import.meta.url), "utf8"),
);
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

export function validateVectorStats(value: unknown): boolean {
  const ok = validate(JSON.parse(JSON.stringify(value)));
  if (!ok) {
    console.error(JSON.stringify(validate.errors, null, 2));
  }
  return ok;
}
