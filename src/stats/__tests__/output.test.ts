import { describe, expect, test } from "vitest";
import { resolveLimits } from "../limits.ts";
import { VectorStatsSchema } from "../schema.ts";
import { Stats } from "../stats.ts";
import { normalize } from "../value.ts";

const v = (raw: unknown, max = 256) => {
  const val = normalize(raw, max);
  if (val === undefined) {
    throw new Error("test value is undefined");
  }
  return val;
};

function small(): Stats {
  const s = new Stats(resolveLimits(), true);
  const layer = s.layer("roads");
  layer.addFeature("LineString", [14]);
  layer.attribute("class")?.add(v("primary"), [14]);
  layer.attribute("id")?.add(v(2n ** 63n - 1n), [14]);
  return s;
}

describe("vectorstats", () => {
  test("vectorstats of a small layer", () => {
    expect(JSON.parse(JSON.stringify(small().vectorstats()))).toEqual({
      version: 1,
      layers: [
        {
          layer: "roads",
          count: { 14: 1 },
          geometry: { LineString: 1 },
          attributes: [
            {
              attribute: "class",
              present: { 14: 1 },
              type: "string",
              types: { string: 1 },
              values: { exact: true, distinct: 1, top: [["primary", 1]] },
            },
            {
              attribute: "id",
              present: { 14: 1 },
              type: "number",
              types: { bigint: 1 },
              min: 9223372036854776000,
              max: 9223372036854776000,
              integer: true,
              values: { exact: true, distinct: 1, top: [[9223372036854776000, 1]] },
            },
          ],
        },
      ],
    });
  });

  test("attribute keys appear in the documented order", () => {
    const [attribute] = small().vectorstats().layers[0].attributes;
    expect(Object.keys(attribute)).toEqual(["attribute", "present", "type", "types", "values"]);
    const id = small().vectorstats().layers[0].attributes[1];
    expect(Object.keys(id)).toEqual([
      "attribute",
      "present",
      "type",
      "types",
      "min",
      "max",
      "integer",
      "values",
    ]);
  });

  test("bigints are written with all their digits", () => {
    const text = JSON.stringify(small().vectorstats());
    expect(text).toContain('"top":[[9223372036854775807,1]]');
    expect(text).toContain('"type":"number","types":{"bigint":1}');
    expect(text).toContain('"min":9223372036854775807');
    expect(text).toContain('"max":9223372036854775807');
  });

  test("an estimated attribute has examples and no top", () => {
    const s = new Stats(resolveLimits({ maxDistinct: 3, maxTop: 3 }), false);
    const layer = s.layer("poi");
    for (const name of ["d", "b", "a", "c"]) {
      layer.addFeature("Point", null);
      layer.attribute("name")?.add(v(name), null);
    }
    const [attribute] = s.vectorstats().layers[0].attributes;
    expect(attribute.values.exact).toBe(false);
    expect(attribute.values).toHaveProperty("examples", ["a", "b", "c", "d"]);
    expect("top" in attribute.values).toBe(false);
    expect(attribute.values.distinct).toBeGreaterThan(3);
    expect(s.vectorstats().layers[0].count).toBe(4);
  });

  test("json values appear as their canonical text", () => {
    const s = new Stats(resolveLimits(), false);
    const layer = s.layer("l");
    layer.addFeature("Point", null);
    layer.attribute("tags")?.add(v({ b: 1, a: 2 }), null);
    const [attribute] = s.vectorstats().layers[0].attributes;
    expect(attribute.type).toBe("json");
    expect(attribute.values).toHaveProperty("top", [['{"a":2,"b":1}', 1]]);
    expect(attribute.types).toEqual({ json: 1 });
  });

  test("layers and attributes are sorted by name in code unit order", () => {
    const s = new Stats(resolveLimits(), false);
    for (const name of ["b", "10", "2", "a"]) {
      s.layer(name).attribute("9")?.add(v(1), null);
      s.layer(name).attribute("10")?.add(v(1), null);
    }
    const { layers } = s.vectorstats();
    expect(layers.map((l) => l.layer)).toEqual(["10", "2", "a", "b"]);
    expect(layers[0].attributes.map((a) => a.attribute)).toEqual(["10", "9"]);
  });

  test("min, max and integer are absent without numbers", () => {
    const [attribute] = small().vectorstats().layers[0].attributes;
    expect(attribute).not.toHaveProperty("min");
    expect(attribute).not.toHaveProperty("integer");
  });

  test("type is the single kind of the values, numbers and bigints both number, else mixed", () => {
    const s = new Stats(resolveLimits(), false);
    const layer = s.layer("l");
    layer.addFeature("Point", null);
    layer.attribute("s")?.add(v("a"), null);
    layer.attribute("b")?.add(v(true), null);
    layer.attribute("n")?.add(v(1), null);
    layer.attribute("n")?.add(v(2n ** 63n - 1n), null);
    layer.attribute("m")?.add(v("a"), null);
    layer.attribute("m")?.add(v(1.5), null);
    layer.attribute("t")?.add(v("a"), null);
    layer.attribute("t")?.add(v(true), null);
    const byName = Object.fromEntries(s.vectorstats().layers[0].attributes.map((a) => [a.attribute, a]));
    expect(Object.entries(byName).map(([name, a]) => [name, a.type])).toEqual([
      ["b", "boolean"],
      ["m", "mixed"],
      ["n", "number"],
      ["s", "string"],
      ["t", "mixed"],
    ]);
    expect(byName.m).toMatchObject({ min: 1.5, max: 1.5, integer: false });
    expect(byName.t).not.toHaveProperty("min");
  });

  test("output validates against the schema", () => {
    const zoomed = new Stats(resolveLimits({ maxDistinct: 3, maxTop: 3 }), true);
    const layer = zoomed.layer("mixed");
    for (const [i, name] of ["d", "b", "a", "c", "e"].entries()) {
      layer.addFeature(i % 2 ? "Polygon" : "Point", [i, i + 1]);
      layer.attribute("name")?.add(v(name), [i, i + 1]);
      layer.attribute("n")?.add(v(i / 2), [i]);
      layer.attribute("flag")?.add(v(i % 2 === 0), [i]);
      layer.attribute("big")?.add(v(-(2n ** 62n) - BigInt(i)), [i]);
      layer.attribute("tags")?.add(v({ k: [i] }), [i]);
    }
    zoomed.layer("empty");
    const plain = new Stats(resolveLimits(), false);
    plain.layer("p").addFeature(null, null);
    plain.layer("p").attribute("a")?.add(v(1), null);
    for (const stats of [zoomed, plain, small(), new Stats(resolveLimits(), false)]) {
      const output = stats.vectorstats();
      expect(VectorStatsSchema.parse(output)).toEqual(output);
    }
  });
});
