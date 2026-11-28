import { describe, expect, test } from "vitest";
import { tilestats } from "../../tilestats.ts";
import type { Feature } from "../../types.ts";

const features: Feature[] = [
  { layer: "roads", geometry: "LineString", properties: { name: "a", lanes: 2 } },
  { layer: "roads", geometry: "MultiLineString", properties: { name: "b" } },
  { layer: "poi", geometry: "Point", properties: { open: true, big: 2n ** 60n } },
];

async function* stream(): AsyncGenerator<Feature> {
  for (const feature of features) {
    yield feature;
  }
}

describe("feature streams", () => {
  test("sync iterables and async generators give the same stats", async () => {
    const sync = await tilestats(features);
    const async = await tilestats(stream());
    expect(async.toJSON()).toEqual(sync.toJSON());
  });

  test("counts are plain numbers for features", async () => {
    const s = await tilestats([{ layer: "a", geometry: "Point", properties: { x: 1 } }]);
    expect(s.vectorstats().layers[0].count).toBe(1);
  });

  test("a Date names the layer and the attribute", async () => {
    await expect(
      tilestats([{ layer: "roads", geometry: null, properties: { when: new Date() as never } }]),
    ).rejects.toThrow(/layer "roads", attribute "when"/);
  });

  test("a NaN in a feature is a TypeError", async () => {
    await expect(
      tilestats([{ layer: "a", geometry: null, properties: { x: Number.NaN } }]),
    ).rejects.toThrow(TypeError);
  });

  test("a feature without a layer is a TypeError", async () => {
    await expect(tilestats([{ geometry: null, properties: {} } as unknown as Feature])).rejects.toThrow(TypeError);
  });

  test("an unknown geometry type is a TypeError", async () => {
    await expect(
      tilestats([{ layer: "a", geometry: "Circle" as never, properties: {} }]),
    ).rejects.toThrow(TypeError);
  });

  test("an empty stream gives an empty output", async () => {
    expect((await tilestats([])).vectorstats()).toEqual({ version: 1, layers: [] });
  });

  test("an aborted signal rejects with its reason", async () => {
    await expect(
      tilestats(features, { signal: AbortSignal.abort(new Error("stop")) }),
    ).rejects.toThrow("stop");
  });
});
