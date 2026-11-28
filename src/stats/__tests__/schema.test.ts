import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, test } from "vitest";
import { generateSchema } from "../../../scripts/schema.ts";
import { resolveLimits } from "../limits.ts";
import { VectorStatsSchema } from "../schema.ts";
import { Stats } from "../stats.ts";
import { normalize } from "../value.ts";

const publishedSchema = JSON.parse(
  readFileSync(new URL("../../../schema/vectorstats-1.json", import.meta.url), "utf8"),
);
const ajv = new Ajv2020({ allowUnionTypes: true });
const validate = ajv.compile(publishedSchema);

/** zod's verdict, after checking that the published JSON Schema gives the same one. */
function verdict(value: unknown): boolean {
  const zod = VectorStatsSchema.safeParse(value).success;
  expect(validate(JSON.parse(JSON.stringify(value))), "JSON Schema agrees with zod").toBe(zod);
  return zod;
}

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
const accepts = (attribute: object) => verdict(doc(attribute));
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
    expect(verdict({ ...doc(text), extra: 1 })).toBe(false);
    const layer = { layer: "l", count: 1, geometry: { Multi: 1 }, attributes: [] };
    expect(verdict({ version: 1, layers: [layer] })).toBe(false);
  });

  test("a missing values is rejected", () => {
    const { values: _values, ...rest } = text;
    expect(accepts(rest)).toBe(false);
  });

  test("outputs of every kind of attribute and count are valid", () => {
    const v = (raw: unknown) => normalize(raw, 256) as NonNullable<ReturnType<typeof normalize>>;
    const fill = (stats: Stats, zooms: number[] | null) => {
      const layer = stats.layer("l");
      layer.addFeature("Point", zooms);
      const add = (name: string, raw: unknown) => layer.attribute(name)?.add(v(raw), zooms);
      add("string", "a");
      add("number", 1.5);
      add("bigint", 2n ** 63n - 1n);
      add("boolean", true);
      add("json", { a: [1] });
      add("mixed-number", "a");
      add("mixed-number", 2);
      add("mixed-bigint", "a");
      add("mixed-bigint", 2n ** 62n + 1n);
      add("mixed-none", "a");
      add("mixed-none", true);
      for (let i = 0; i < 6; i++) {
        add("estimated", `e${i}`);
      }
    };
    const small = resolveLimits({ maxDistinct: 3, maxTop: 3 });
    const states = [new Stats(small, true), new Stats(small, false), new Stats(small, false)];
    fill(states[0], [3, 4]);
    fill(states[1], null);
    const outputs = states.map((stats) => stats.vectorstats());
    const types = outputs[0].layers[0].attributes.map((a) => a.type);
    expect(new Set(types)).toEqual(new Set(["string", "number", "boolean", "json", "mixed"]));
    for (const output of outputs) {
      expect(verdict(output)).toBe(true);
    }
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
    expect(readFileSync(new URL("../../../schema/vectorstats-1.json", import.meta.url), "utf8")).toBe(
      generateSchema(),
    );
  });
});

describe("generated JSON Schema", () => {
  const schema = JSON.parse(generateSchema());
  type Branch = {
    additionalProperties: boolean;
    required: string[];
    properties: Record<string, { const?: unknown; type?: unknown; additionalProperties?: boolean }>;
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
