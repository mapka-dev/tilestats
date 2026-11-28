import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { generateSchema } from "../../../scripts/schema.ts";
import { VectorStatsSchema } from "../schema.ts";

const exactValues = { exact: true, distinct: 1, top: [["x", 1]] };
const estimatedValues = { exact: false, distinct: 5000, examples: ["x"] };
const text = {
  attribute: "a",
  present: 1,
  type: "string",
  types: { string: 1 },
  values: exactValues,
};
const doc = (attribute: object) => ({
  version: 1,
  layers: [{ layer: "l", count: 1, geometry: {}, attributes: [attribute] }],
});
const accepts = (attribute: object) => VectorStatsSchema.safeParse(doc(attribute)).success;
const numeric = { min: 1, max: 2, integer: true };

describe("vectorstats schema", () => {
  test("exact values with top and estimated values with examples are valid", () => {
    expect(accepts(text)).toBe(true);
    expect(accepts({ ...text, values: estimatedValues })).toBe(true);
  });

  test("exact values reject examples and estimated values reject top", () => {
    expect(accepts({ ...text, values: { exact: true, distinct: 1, examples: ["x"] } })).toBe(false);
    expect(accepts({ ...text, values: { exact: false, distinct: 1, top: [["x", 1]] } })).toBe(
      false,
    );
  });

  test.each([[true], [false]])("values with exact %s and both top and examples are rejected", (exact) => {
    const both = { exact, distinct: 1, top: [["x", 1]], examples: ["x"] };
    expect(accepts({ ...text, values: both })).toBe(false);
  });

  test("top and examples no longer sit on the attribute", () => {
    expect(accepts({ ...text, top: [["x", 1]] })).toBe(false);
    expect(accepts({ ...text, exact: true })).toBe(false);
  });

  test("the schema rejects unknown keys at every level", () => {
    expect(accepts({ ...text, extra: 1 })).toBe(false);
    expect(accepts({ ...text, types: { date: 1 } })).toBe(false);
    expect(accepts({ ...text, values: { ...exactValues, extra: 1 } })).toBe(false);
    expect(VectorStatsSchema.safeParse({ ...doc(text), extra: 1 }).success).toBe(false);
    const layer = { layer: "l", count: 1, geometry: { Multi: 1 }, attributes: [] };
    expect(VectorStatsSchema.safeParse({ version: 1, layers: [layer] }).success).toBe(false);
  });

  test("an unknown type is rejected", () => {
    expect(accepts({ ...text, type: "date" })).toBe(false);
  });

  test.each(["string", "boolean", "json"])("a %s attribute has no range", (type) => {
    expect(accepts({ ...text, type })).toBe(true);
    expect(accepts({ ...text, type, ...numeric })).toBe(false);
  });

  test("a number attribute has min, max and integer, all three", () => {
    const number = { ...text, type: "number", types: { number: 1 } };
    expect(accepts({ ...number, ...numeric })).toBe(true);
    expect(accepts(number)).toBe(false);
    expect(accepts({ ...number, min: 1, max: 2 })).toBe(false);
    expect(accepts({ ...number, integer: true })).toBe(false);
  });

  test.each([[{ number: 1 }], [{ bigint: 1 }], [{ string: 1, number: 1 }]])(
    "a mixed attribute with types %o has a range and nothing less",
    (types) => {
      const mixed = { ...text, type: "mixed", types: { string: 1, ...types } };
      expect(accepts({ ...mixed, ...numeric })).toBe(true);
      expect(accepts(mixed)).toBe(false);
      expect(accepts({ ...mixed, min: 1, max: 2 })).toBe(false);
    },
  );

  test("a mixed attribute without numbers has no range", () => {
    const mixed = { ...text, type: "mixed", types: { string: 1, boolean: 1 } };
    expect(accepts(mixed)).toBe(true);
    expect(accepts({ ...mixed, ...numeric })).toBe(false);
    expect(accepts({ ...mixed, min: 1 })).toBe(false);
  });

  test("a raw integer is a value and a bound, any other object is not", () => {
    const big = JSON.rawJSON("9223372036854775807");
    const number = { ...text, type: "number", types: { bigint: 1 } };
    const values = { exact: true, distinct: 1, top: [[big, 1]] };
    expect(accepts({ ...number, values, min: big, max: big, integer: true })).toBe(true);
    const fake = { exact: true, distinct: 1, top: [[{ rawJSON: "1" }, 1]] };
    expect(accepts({ ...text, values: fake })).toBe(false);
  });

  test("the committed JSON Schema is the generated one", () => {
    const committed = readFileSync(
      new URL("../../../schema/vectorstats-1.json", import.meta.url),
      "utf8",
    );
    expect(committed).toBe(generateSchema());
  });
});

describe("generated JSON Schema", () => {
  const schema = JSON.parse(generateSchema());
  type Branch = {
    additionalProperties: boolean;
    required: string[];
    properties: Record<string, { const?: unknown; type?: unknown; additionalProperties?: boolean }>;
    oneOf?: { required: string[] }[];
  };
  const attributes: Branch[] = schema.$defs.attribute.oneOf;
  const branch = (type: string) =>
    attributes.find((candidate) => candidate.properties.type.const === type) as Branch;

  test("it names its draft and id and forbids unknown keys", () => {
    expect(schema.$id).toBe("https://mapka.dev/schema/vectorstats-1.json");
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema.additionalProperties).toBe(false);
    expect(schema.$defs.layer.additionalProperties).toBe(false);
  });

  test("an attribute is one of five types, each strict", () => {
    expect(attributes.map((a) => a.properties.type.const).sort()).toEqual(
      ["boolean", "json", "mixed", "number", "string"],
    );
    for (const attribute of attributes) {
      expect(attribute.additionalProperties).toBe(false);
      expect(attribute.properties.types.additionalProperties).toBe(false);
    }
  });

  test("only number and mixed attributes may have a range, number requires it", () => {
    for (const type of ["string", "boolean", "json"]) {
      expect(branch(type).properties).not.toHaveProperty("min");
    }
    expect(branch("number").required).toEqual(expect.arrayContaining(["min", "max", "integer"]));
    expect(branch("mixed").required).not.toContain("min");
    expect(branch("number").properties.min.type).toContain("integer");
  });

  test("a mixed attribute has its range exactly when its types has number or bigint", () => {
    const mixed = branch("mixed");
    expect(mixed.oneOf).toHaveLength(2);
    expect(mixed.oneOf?.[0].required).toEqual(["types", "min", "max", "integer"]);
  });

  test("values keep top and examples apart", () => {
    const values: Branch[] = schema.$defs.values.oneOf;
    expect(values).toHaveLength(2);
    const [exact, estimate] = [true, false].map(
      (flag) => values.find((candidate) => candidate.properties.exact.const === flag) as Branch,
    );
    expect(exact.required).toContain("top");
    expect(exact.properties).not.toHaveProperty("examples");
    expect(estimate.required).toContain("examples");
    expect(estimate.properties).not.toHaveProperty("top");
    expect(exact.additionalProperties).toBe(false);
    expect(estimate.additionalProperties).toBe(false);
  });
});
