import { describe, expect, test } from "vitest";
import { validateVectorStats } from "../../__tests__/helpers/schema.ts";
import { resolveLimits } from "../limits.ts";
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
              types: { string: 1 },
              distinct: 1,
              exact: true,
              top: [["primary", 1]],
            },
            {
              attribute: "id",
              present: { 14: 1 },
              types: { bigint: 1 },
              distinct: 1,
              exact: true,
              top: [[9223372036854776000, 1]],
              min: 9223372036854776000,
              max: 9223372036854776000,
              integer: true,
            },
          ],
        },
      ],
    });
  });

  test("attribute keys appear in the documented order", () => {
    const [attribute] = small().vectorstats().layers[0].attributes;
    expect(Object.keys(attribute)).toEqual([
      "attribute",
      "present",
      "types",
      "distinct",
      "exact",
      "top",
    ]);
    const id = small().vectorstats().layers[0].attributes[1];
    expect(Object.keys(id)).toEqual([
      "attribute",
      "present",
      "types",
      "distinct",
      "exact",
      "top",
      "min",
      "max",
      "integer",
    ]);
  });

  test("bigints are written with all their digits", () => {
    const text = JSON.stringify(small().vectorstats());
    expect(text).toContain('"top":[[9223372036854775807,1]]');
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
    expect(attribute.exact).toBe(false);
    expect(attribute.examples).toEqual(["a", "b", "c", "d"]);
    expect("top" in attribute).toBe(false);
    expect(attribute.distinct).toBeGreaterThan(3);
    expect(s.vectorstats().layers[0].count).toBe(4);
  });

  test("json values appear as their canonical text", () => {
    const s = new Stats(resolveLimits(), false);
    const layer = s.layer("l");
    layer.addFeature("Point", null);
    layer.attribute("tags")?.add(v({ b: 1, a: 2 }), null);
    const [attribute] = s.vectorstats().layers[0].attributes;
    expect(attribute.top).toEqual([['{"a":2,"b":1}', 1]]);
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
    expect(validateVectorStats(zoomed.vectorstats())).toBe(true);
    expect(validateVectorStats(plain.vectorstats())).toBe(true);
    expect(validateVectorStats(small().vectorstats())).toBe(true);
    expect(validateVectorStats(new Stats(resolveLimits(), false).vectorstats())).toBe(true);
  });

  test("the schema rejects examples on an exact attribute", () => {
    const doc = {
      version: 1,
      layers: [
        {
          layer: "l",
          count: 1,
          geometry: {},
          attributes: [
            {
              attribute: "a",
              present: 1,
              types: { string: 1 },
              distinct: 1,
              exact: true,
              examples: ["x"],
            },
          ],
        },
      ],
    };
    expect(validateVectorStats(doc)).toBe(false);
  });

  test("the schema rejects an estimated attribute with top and unknown keys", () => {
    const attribute = {
      attribute: "a",
      present: 1,
      types: { string: 1 },
      distinct: 5000,
      exact: false,
      top: [["x", 1]],
    };
    const doc = (a: object) => ({
      version: 1,
      layers: [{ layer: "l", count: 1, geometry: {}, attributes: [a] }],
    });
    expect(validateVectorStats(doc(attribute))).toBe(false);
    expect(validateVectorStats(doc({ ...attribute, top: undefined, examples: ["x"] }))).toBe(true);
    expect(
      validateVectorStats(doc({ ...attribute, top: undefined, examples: ["x"], extra: 1 })),
    ).toBe(false);
  });
});
