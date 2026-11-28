import { describe, expect, test } from "vitest";
import { z } from "zod";
import { simpleGeometry } from "../geometry.ts";
import { resolveLimits } from "../limits.ts";
import { Stats, type StatsJSON } from "../stats.ts";
import { normalize } from "../value.ts";

const v = (raw: unknown) => {
  const val = normalize(raw, 256);
  if (val === undefined) {
    throw new Error("test value is undefined");
  }
  return val;
};

function build(limits = resolveLimits(), zoomed = false): Stats {
  const s = new Stats(limits, zoomed);
  const zooms = zoomed ? [3] : null;
  const layer = s.layer("roads");
  layer.addFeature("LineString", zooms);
  layer.addFeature("Point", zooms);
  layer.attribute("name")?.add(v("a"), zooms);
  layer.attribute("name")?.add(v("b"), zooms);
  layer.attribute("lanes")?.add(v(2), zooms);
  return s;
}

describe("geometry", () => {
  test("multi geometries fold into their single type", () =>
    expect(simpleGeometry("MultiPolygon")).toBe("Polygon"));
  test("null stays null", () => expect(simpleGeometry(null)).toBeNull());
  test.each([["MULTIPOLYGON"], ["GeometryCollection"], [3]])("geometry %o is a TypeError", (g) =>
    expect(() => simpleGeometry(g)).toThrow(TypeError),
  );
});

describe("layers", () => {
  test("features count by geometry with the weight of their zooms", () => {
    const s = new Stats(resolveLimits(), true);
    s.layer("l").addFeature("Point", [1, 2]);
    s.layer("l").addFeature(null, [2]);
    const json = s.toJSON().layers.l;
    expect(json.count).toEqual({ 1: 1, 2: 2 });
    expect(json.geometry).toEqual({ Point: 2 });
  });

  test("maxAttributes keeps the smallest names whatever the order", () => {
    for (const order of [
      ["c", "a", "b"],
      ["a", "b", "c"],
      ["b", "c", "a"],
    ]) {
      const s = new Stats(resolveLimits({ maxAttributes: 2 }), false);
      const layer = s.layer("l");
      for (const name of order) {
        layer.attribute(name)?.add(v(1), null);
      }
      expect(Object.keys(s.toJSON().layers.l.attributes)).toEqual(["a", "b"]);
    }
  });

  test("a dropped attribute stays dropped on later occurrences", () => {
    const layer = new Stats(resolveLimits({ maxAttributes: 1 }), false).layer("l");
    layer.attribute("a")?.add(v(1), null);
    expect(layer.attribute("b")).toBeUndefined();
    expect(layer.attribute("b")).toBeUndefined();
  });

  test("the cap holds across merges in any order", () => {
    const limits = resolveLimits({ maxAttributes: 2 });
    const part = (names: string[]) => {
      const s = new Stats(limits, false);
      for (const name of names) {
        s.layer("l").attribute(name)?.add(v(1), null);
      }
      return s;
    };
    const parts = [part(["d", "c"]), part(["b", "e"]), part(["a", "c"])];
    const forward = Stats.merge(...parts).toJSON();
    const backward = Stats.merge(...[...parts].reverse()).toJSON();
    expect(forward).toEqual(backward);
    expect(Object.keys(forward.layers.l.attributes)).toEqual(["a", "b"]);
  });
});

describe("merge", () => {
  test("merging equals one pass", () => {
    const a = build();
    const b = build();
    const merged = Stats.merge(a, b).toJSON();
    const one = build();
    one.layer("roads").addFeature("LineString", null);
    one.layer("roads").addFeature("Point", null);
    one.layer("roads").attribute("name")?.add(v("a"), null);
    one.layer("roads").attribute("name")?.add(v("b"), null);
    one.layer("roads").attribute("lanes")?.add(v(2), null);
    expect(merged).toEqual(one.toJSON());
  });

  test("merge leaves its inputs untouched", () => {
    const a = build();
    const before = JSON.stringify(a.toJSON());
    Stats.merge(a, build());
    expect(JSON.stringify(a.toJSON())).toBe(before);
  });

  test("merging nothing fails", () => expect(() => Stats.merge()).toThrow(Error));
  test("merging states with different limits fails", () =>
    expect(() =>
      Stats.merge(
        new Stats(resolveLimits(), false),
        new Stats(resolveLimits({ maxTop: 5 }), false),
      ),
    ).toThrow(/limits/));
  test("merging per-zoom with plain counts fails", () =>
    expect(() =>
      Stats.merge(new Stats(resolveLimits(), true), new Stats(resolveLimits(), false)),
    ).toThrow(/zoom/));
});

describe("state", () => {
  test("layers and attributes are written in name order", () => {
    const s = new Stats(resolveLimits(), false);
    s.layer("z").attribute("y")?.add(v(1), null);
    s.layer("a").attribute("b")?.add(v(1), null);
    s.layer("a").attribute("a")?.add(v(1), null);
    const json = s.toJSON();
    expect(Object.keys(json.layers)).toEqual(["a", "z"]);
    expect(Object.keys(json.layers.a.attributes)).toEqual(["a", "b"]);
  });

  test("the state survives jsonb and keeps bigints exact", () => {
    const s = new Stats(resolveLimits(), false);
    s.layer("l")
      .attribute("id")
      ?.add(v(2n ** 63n - 1n), null);
    const text = JSON.stringify(s.toJSON());
    expect(text).toContain('"range":{"min":"i9223372036854775807","max":"i9223372036854775807","integer":true}');
    expect(text).toContain('"values":[["i9223372036854775807",1]]');
    expect(Stats.fromJSON(JSON.parse(text)).toJSON()).toEqual(s.toJSON());
  });

  test("a sketched, zoomed state round-trips and widens", () => {
    const limits = resolveLimits({ maxDistinct: 2, maxTop: 1, maxExamples: 2 });
    const s = build(limits, true);
    for (let i = 0; i < 10; i++) {
      s.layer("roads")
        .attribute("name")
        ?.add(v(`n${i}`), [4]);
    }
    const json = JSON.parse(JSON.stringify(s.toJSON())) as StatsJSON;
    expect(json.layers.roads.attributes.name.sketch).toBeTypeOf("string");
    const restored = Stats.fromJSON(json);
    expect(restored.toJSON()).toEqual(s.toJSON());
    expect(Stats.merge(restored, build(limits, true)).toJSON()).toEqual(
      Stats.merge(s, build(limits, true)).toJSON(),
    );
  });

  test("an unknown state version fails", () =>
    expect(() => Stats.fromJSON({ version: 2 })).toThrow(/Unsupported stats version 2/));
});

describe("fromJSON rejects invalid state", () => {
  type Path = (string | number)[];
  type Edit = [Path, unknown];
  type Row = [string, Edit[], Path];
  const small = resolveLimits({ maxDistinct: 2, maxTop: 1, maxExamples: 2, maxAttributes: 2 });

  function apply(base: unknown, edits: Edit[]): unknown {
    const root = structuredClone(base);
    for (const [path, value] of edits) {
      let node = root as Record<string | number, unknown>;
      for (const key of path.slice(0, -1)) {
        node = node[key] as Record<string | number, unknown>;
      }
      node[path[path.length - 1]] = value;
    }
    // undefined drops out, as it would in jsonb
    return JSON.parse(JSON.stringify(root));
  }

  function issuePaths(json: unknown): string[] {
    try {
      Stats.fromJSON(json);
    } catch (error) {
      expect(error).toBeInstanceOf(z.ZodError);
      return (error as z.ZodError).issues.map((issue) => issue.path.join("/"));
    }
    throw new Error("the state was accepted");
  }

  const exact = build(small).toJSON();
  const zoomedExact = build(small, true).toJSON();
  const sketchedStats = new Stats(small, false);
  for (let i = 0; i < 5; i++) {
    sketchedStats
      .layer("l")
      .attribute("a")
      ?.add(v(`n${i}`), null);
  }
  const sketched = sketchedStats.toJSON();
  const validSketch = sketched.layers.l.attributes.a.sketch;

  const roads = ["layers", "roads"];
  const name = [...roads, "attributes", "name"];
  const lanes = [...roads, "attributes", "lanes"];
  const rows: Row[] = [
    ["version 2", [[["version"], 2]], ["version"]],
    ["limits that fail resolveLimits", [[["limits", "maxTop"], 9999]], ["limits", "maxTop"]],
    ["limits with a zero limit", [[["limits", "maxExamples"], 0]], ["limits", "maxExamples"]],
    ["limits with a missing field", [[["limits", "maxTop"], undefined]], ["limits", "maxTop"]],
    ["limits with an unknown field", [[["limits", "extra"], 1]], ["limits"]],
    ["zoomed that is not a boolean", [[["zoomed"], 1]], ["zoomed"]],
    ["zoomed true with a plain layer count", [[["zoomed"], true]], [...roads, "count"]],
    ["layers that is not a record", [[["layers"], []]], ["layers"]],
    ["an unknown layer key", [[[...roads, "extra"], 1]], roads],
    [
      "a layer count that is a record when not zoomed",
      [[[...roads, "count"], { 1: 1 }]],
      [...roads, "count"],
    ],
    ["a negative layer count", [[[...roads, "count"], -1]], [...roads, "count"]],
    ["a fractional layer count", [[[...roads, "count"], 1.5]], [...roads, "count"]],
    ["an unknown geometry", [[[...roads, "geometry", "Multi"], 1]], [...roads, "geometry"]],
    [
      "a negative geometry count",
      [[[...roads, "geometry", "Point"], -1]],
      [...roads, "geometry", "Point"],
    ],
    [
      "more attributes than maxAttributes",
      [
        [[...roads, "attributes", "yyy"], exact.layers.roads.attributes.name],
        [[...roads, "attributes", "zzz"], exact.layers.roads.attributes.name],
      ],
      [...roads, "attributes"],
    ],
    ["an unknown attribute key", [[[...name, "extra"], 1]], name],
    ["an unknown value type", [[[...name, "types", "date"], 1]], [...name, "types"]],
    [
      "a present count that is a record when not zoomed",
      [[[...name, "present"], { 1: 1 }]],
      [...name, "present"],
    ],
    ["a present count that is negative", [[[...name, "present"], -2]], [...name, "present"]],
    [
      "an integer flag that is not a boolean",
      [[[...lanes, "range", "integer"], "yes"]],
      [...lanes, "range", "integer"],
    ],
    ["a range without a max", [[[...lanes, "range", "max"], undefined]], [...lanes, "range", "max"]],
    [
      "a range with an unknown key",
      [[[...lanes, "range", "extra"], 1]],
      [...lanes, "range"],
    ],
    [
      "a range min that is not numeric",
      [[[...lanes, "range", "min"], "sa"]],
      [...lanes, "range", "min"],
    ],
    [
      "a range max that is a malformed key",
      [[[...lanes, "range", "max"], "n1.0"]],
      [...lanes, "range", "max"],
    ],
    ["numbers without a range", [[[...lanes, "range"], undefined]], [...lanes, "range"]],
    [
      "a range on an attribute without numbers",
      [[[...name, "range"], { min: "n1", max: "n2", integer: true }]],
      [...name, "range"],
    ],
    ["an exact flag that is not a boolean", [[[...name, "exact"], "yes"]], [...name, "exact"]],
    ["an attribute without values", [[[...name, "values"], undefined]], [...name, "values"]],
    [
      "an exact attribute with a sketch",
      [[[...name, "sketch"], validSketch]],
      name,
    ],
    ["an exact attribute with examples", [[[...name, "examples"], []]], name],
    [
      "an estimated flag on values",
      [[[...name, "exact"], false]],
      [...name, "sketch"],
    ],
    [
      "more values than maxDistinct",
      [
        [
          [...name, "values"],
          [
            ["sa", 1],
            ["sb", 1],
            ["sc", 1],
          ],
        ],
      ],
      [...name, "values"],
    ],
    [
      "duplicate value keys",
      [
        [
          [...name, "values"],
          [
            ["sa", 1],
            ["sa", 1],
          ],
        ],
      ],
      [...name, "values", 1],
    ],
    ["a value count that is zero", [[[...name, "values"], [["sa", 0]]]], [...name, "values", 0, 1]],
    ["a value that is not a key", [[[...name, "values"], [[1, 1]]]], [...name, "values", 0, 0]],
    ["a malformed bigint key", [[[...name, "values"], [["ix", 1]]]], [...name, "values", 0, 0]],
    [
      "a bigint key in the safe range",
      [[[...name, "values"], [["i5", 1]]]],
      [...name, "values", 0, 0],
    ],
  ];
  test.each(rows)("%s", (_name, edits, path) => {
    expect(issuePaths(apply(exact, edits))).toContain(path.join("/"));
  });

  const zoomedRows: Row[] = [
    ["a zoomed layer count that is a number", [[[...roads, "count"], 2]], [...roads, "count"]],
    [
      "a zoom key that is not an integer",
      [[[...roads, "count"], { "1.5": 1 }]],
      [...roads, "count"],
    ],
    ["a negative zoom key", [[[...roads, "count"], { "-1": 1 }]], [...roads, "count"]],
    ["a negative zoom count", [[[...roads, "count"], { 1: -1 }]], [...roads, "count", "1"]],
    ["a zoomed present count that is a number", [[[...name, "present"], 2]], [...name, "present"]],
  ];
  test.each(zoomedRows)("%s", (_name, edits, path) => {
    expect(issuePaths(apply(zoomedExact, edits))).toContain(path.join("/"));
  });

  const sketch = ["layers", "l", "attributes", "a"];
  const sketchRows: Row[] = [
    ["a sketch that is not a string", [[[...sketch, "sketch"], 7]], [...sketch, "sketch"]],
    ["a sketch of the wrong size", [[[...sketch, "sketch"], "AAAA"]], [...sketch, "sketch"]],
    ["an exact flag set on a sketched state", [[[...sketch, "exact"], true]], [...sketch, "values"]],
    ["a sketch without examples", [[[...sketch, "examples"], undefined]], [...sketch, "examples"]],
    ["examples without a sketch", [[[...sketch, "sketch"], undefined]], [...sketch, "sketch"]],
    ["a sketch with values", [[[...sketch, "values"], []]], sketch],
    [
      "more examples than maxExamples",
      [
        [
          [...sketch, "examples"],
          ["sa", "sb", "sc"],
        ],
      ],
      [...sketch, "examples"],
    ],
    [
      "unsorted examples",
      [
        [
          [...sketch, "examples"],
          ["sb", "sa"],
        ],
      ],
      [...sketch, "examples", 1],
    ],
    [
      "duplicate examples",
      [
        [
          [...sketch, "examples"],
          ["sa", "sa"],
        ],
      ],
      [...sketch, "examples", 1],
    ],
    [
      "an example that is a malformed key",
      [[[...sketch, "examples"], ["x1"]]],
      [...sketch, "examples", 0],
    ],
  ];
  test.each(sketchRows)("%s", (_name, edits, path) => {
    expect(issuePaths(apply(sketched, edits))).toContain(path.join("/"));
  });

  test.each([
    ["a number", 5],
    ["null", null],
  ])("%s is not a state", (_name, json) => {
    expect(issuePaths(json)).toContain("");
  });

  test("the valid fixtures load", () => {
    expect(() => Stats.fromJSON(apply(exact, []))).not.toThrow();
    expect(() => Stats.fromJSON(apply(zoomedExact, []))).not.toThrow();
    expect(() => Stats.fromJSON(apply(sketched, []))).not.toThrow();
  });
});
