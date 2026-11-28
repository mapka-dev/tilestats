import { describe, expect, test } from "vitest";
import { encodeTile } from "../../../vendor/mlt.js";
import { encodeMvt } from "../../__tests__/helpers/mvt-encode.ts";
import { resolveLimits } from "../../stats/limits.ts";
import { Stats } from "../../stats/stats.ts";
import { addMltTile } from "../mlt.ts";
import { addMvtTile } from "../mvt.ts";
import { tileDecoder } from "../tile.ts";

const line = { type: "LineString", coordinates: [[0, 0], [1, 1]] } as const;
const fresh = () => new Stats(resolveLimits(), true);

function mltOf(properties: Record<string, never>[], propertyTypes = {}) {
  return encodeTile([{ name: "roads", features: properties.map((p) => ({ geometry: line, properties: p })) }], {
    propertyTypes,
  });
}

function attributeOf(stats: Stats, name: string) {
  const layers = JSON.parse(JSON.stringify(stats.vectorstats())).layers;
  return layers[0].attributes.find((a: { attribute: string }) => a.attribute === name);
}

const features = [
  { properties: { class: "primary", id: 2n ** 63n - 1n, small: 7n, width: 1.5, oneway: true } },
  { properties: { class: "service", small: 8n } },
];

const roadsMlt = () =>
  encodeTile(
    [{ name: "roads", features: features.map((f) => ({ geometry: line, ...f })) }],
    { propertyTypes: { small: "int64", width: "double", id: "int64" } },
  );

describe("addMltTile", () => {
  test("the same data as MVT and as MLT gives the same stats", () => {
    const mvt = encodeMvt([{ name: "roads", features: features.map((f) => ({ type: 2 as const, ...f })) }]);
    const [a, b] = [fresh(), fresh()];
    addMvtTile(a, mvt, [14]);
    addMltTile(b, roadsMlt(), [14]);
    expect(b.toJSON()).toEqual(a.toJSON());
  });

  test("an MLT MAP column is json", () => {
    const stats = fresh();
    addMltTile(stats, mltOf([{ tags: { a: 1, b: [1n, "x"] } } as never]), [14]);
    const tags = attributeOf(stats, "tags");
    expect(tags.types).toEqual({ json: 1 });
    expect(tags.values.top[0][0]).toBe('{"a":1,"b":[1,"x"]}');
  });

  test("NaN in an MLT double column is skipped", () => {
    const stats = fresh();
    addMltTile(stats, mltOf([{ width: Number.NaN }, { width: 2 }] as never, { width: "double" }), [14]);
    expect(attributeOf(stats, "width").types).toEqual({ number: 1 });
  });

  test("a layer without features records no layer", () => {
    const stats = fresh();
    addMltTile(stats, encodeTile([{ name: "empty", features: [] }]), [14]);
    expect(JSON.parse(JSON.stringify(stats.vectorstats())).layers).toEqual([]);
  });

  test("tileDecoder('mlt') decodes like addMltTile", async () => {
    const [a, b] = [fresh(), fresh()];
    addMltTile(a, roadsMlt(), [14]);
    (await tileDecoder("mlt"))(b, roadsMlt(), [14]);
    expect(b.toJSON()).toEqual(a.toJSON());
  });
});
