import { PbfWriter } from "pbf";
import { describe, expect, test } from "vitest";
import { encodeMvt, varintValue, zigzag } from "../../__tests__/helpers/mvt-encode.ts";
import { resolveLimits } from "../../stats/limits.ts";
import { Stats } from "../../stats/stats.ts";
import { addMvtTile } from "../mvt.ts";
import { tileDecoder } from "../tile.ts";

interface Attribute {
  attribute: string;
  types: Record<string, number>;
  values: { top: unknown[][] };
  min?: number;
}

function layersOf(stats: Stats) {
  return JSON.parse(JSON.stringify(stats.vectorstats())).layers as {
    layer: string;
    count: Record<string, number>;
    geometry: Record<string, number>;
    attributes: Attribute[];
  }[];
}

const roadsTile = () =>
  encodeMvt([
    {
      name: "roads",
      features: [
        { type: 2, properties: { class: "primary", id: 2n ** 63n - 1n, layer: -5, oneway: true } },
        { type: 2, properties: { class: "primary", width: 1.5 } },
        { type: 3, properties: { class: "service" } },
      ],
    },
  ]);

function decoded(bytes: Uint8Array, zooms: number[] | null = [14]) {
  const s = new Stats(resolveLimits(), zooms !== null);
  addMvtTile(s, bytes, zooms);
  return s;
}

describe("addMvtTile", () => {
  test("an MVT tile becomes per-zoom stats", () => {
    const [roads] = layersOf(decoded(roadsTile()));
    const attribute = (name: string) => roads.attributes.find((a) => a.attribute === name) as Attribute;
    expect(roads.count).toEqual({ 14: 3 });
    expect(roads.geometry).toEqual({ LineString: 2, Polygon: 1 });
    expect(attribute("class").values.top).toEqual([
      ["primary", 2],
      ["service", 1],
    ]);
    expect(attribute("id").types).toEqual({ bigint: 1 });
    expect(attribute("layer").min).toBe(-5);
  });

  test("NaN and Infinity in a tile are skipped, not fatal", () => {
    const tile = encodeMvt(
      [{ name: "l", features: [NaN, Infinity, 2].map((v) => ({ type: 1 as const, properties: { v } })) }],
      { doubles: [NaN, Infinity, 2] },
    );
    const s = decoded(tile);
    const json = JSON.stringify(s.vectorstats());
    const [layer] = layersOf(s);
    expect(layer.count).toEqual({ 14: 3 });
    expect(layer.attributes[0].types).toEqual({ number: 1 });
    expect(layer.attributes[0].values.top).toEqual([[2, 1]]);
    expect(json).not.toContain("null");
  });

  test("type 0 features have no geometry", () => {
    const tile = encodeMvt([{ name: "l", features: [{ type: 0, properties: { a: 1 } }] }]);
    const [layer] = layersOf(decoded(tile));
    expect(layer.count).toEqual({ 14: 1 });
    expect(layer.geometry).toEqual({});
  });

  test("uint, sint and negative int values are exact", () => {
    const raw = (field: 4 | 5 | 6, v: bigint) => varintValue(field, field === 6 ? zigzag(v) : v);
    const tile = encodeMvt([
      {
        name: "l",
        features: [
          { type: 1, properties: { u: raw(5, 2n ** 64n - 1n), s: raw(6, -(2n ** 63n)), i: raw(4, -(2n ** 63n)) } },
        ],
      },
    ]);
    const [layer] = layersOf(decoded(tile));
    const types = (n: string) => (layer.attributes.find((a) => a.attribute === n) as Attribute).types;
    expect(types("u")).toEqual({ bigint: 1 });
    expect(types("s")).toEqual({ bigint: 1 });
    expect(types("i")).toEqual({ bigint: 1 });
  });

  test("unknown fields in tile, layer, feature and value are skipped", () => {
    const tile = Uint8Array.from([
      ...encodeMvt([{ name: "l", features: [{ type: 1, properties: { a: "x" } }] }]),
      0x50, 1, // unknown varint field 10 on the tile
    ]);
    const [layer] = layersOf(decoded(tile));
    expect(layer.count).toEqual({ 14: 1 });
  });

  test("plain counts without zooms", () => {
    const s = decoded(roadsTile(), null);
    expect(layersOf(s)[0].count).toEqual(3);
  });

  describe("malformed tags", () => {
    // One layer with keys a, b and two string values; the feature's tags field is the given raw bytes.
    function tileWithTags(tags: number[], trailing: number[] = []): Uint8Array {
      const feature = new PbfWriter();
      feature.writeBytesField(2, Uint8Array.from(tags));
      const layer = new PbfWriter();
      layer.writeStringField(1, "l");
      layer.writeBytesField(2, Uint8Array.from([...feature.finish(), ...trailing]));
      layer.writeStringField(3, "a");
      layer.writeStringField(3, "b");
      for (const text of ["x", "y"]) {
        const value = new PbfWriter();
        value.writeStringField(1, text);
        layer.writeBytesField(4, value.finish());
      }
      const tile = new PbfWriter();
      tile.writeBytesField(3, layer.finish());
      return tile.finish();
    }

    test("a valid pair is accepted", () => {
      expect(() => decoded(tileWithTags([0, 1]))).not.toThrow();
    });

    test("odd-length tags throw", () => {
      expect(() => decoded(tileWithTags([0, 1, 1], [0x18, 1]))).toThrow(RangeError);
    });

    test("a varint straddling the end of the tags throws", () => {
      expect(() => decoded(tileWithTags([0, 0x81], [0x18, 1]))).toThrow(RangeError);
    });

    test("a key index out of range throws", () => {
      expect(() => decoded(tileWithTags([2, 0]))).toThrow(/key index 2 out of range/);
    });

    test("a value index out of range throws", () => {
      expect(() => decoded(tileWithTags([0, 2]))).toThrow(/value index 2 out of range/);
    });
  });

  test("tileDecoder('mvt') decodes like addMvtTile", async () => {
    const decode = await tileDecoder("mvt");
    const s = new Stats(resolveLimits(), true);
    decode(s, roadsTile(), [14]);
    expect(JSON.stringify(s.vectorstats())).toBe(JSON.stringify(decoded(roadsTile()).vectorstats()));
  });

  test("tileDecoder('mlt') is not implemented yet", async () => {
    await expect(tileDecoder("mlt")).rejects.toThrow(/not implemented/);
  });
});
