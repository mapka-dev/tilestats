import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { beforeAll, describe, test } from "vitest";
import { addMvtTile } from "../src/decode/mvt.ts";
import { openSource } from "../src/sources/source.ts";
import type { Stats } from "../src/stats/stats.ts";
import { normalize } from "../src/stats/value.ts";
import { tilestats } from "../src/tilestats.ts";

const path = process.env.TILESTATS_BENCH_MVT;
const TILES = 5000;
const geometries = [null, "Point", "LineString", "Polygon"] as const;

let tiles: Uint8Array[] = [];

function addWithVectorTile(stats: Stats, bytes: Uint8Array): void {
  const tile = new VectorTile(new PbfReader(bytes));
  for (const [name, layer] of Object.entries(tile.layers)) {
    const target = stats.layer(name);
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      target.addFeature(geometries[feature.type] ?? null, null);
      for (const [key, raw] of Object.entries(feature.properties)) {
        const value = normalize(raw, stats.limits.maxStringLength);
        if (value !== undefined) {
          target.attribute(key)?.add(value, null);
        }
      }
    }
  }
}

const title = "MVT reader over the first 5,000 tiles";

if (path === undefined) {
  describe.skip(title, () => {});
} else {
  describe(title, () => {
    beforeAll(async () => {
      const source = await openSource("pmtiles", path);
      try {
        const refs = (await source.list()).slice(0, TILES);
        tiles = [];
        for await (const bytes of source.read(refs)) {
          tiles.push(bytes);
        }
      } finally {
        await source.close();
      }
    }, 600_000);

    test("addMvtTile against @mapbox/vector-tile", { timeout: 600_000 }, async ({ bench }) => {
      await bench.compare(
        bench("addMvtTile", async () => {
          const stats = await tilestats([]);
          for (const bytes of tiles) {
            addMvtTile(stats, bytes, null);
          }
        }),
        bench("@mapbox/vector-tile with Object.entries(feature.properties)", async () => {
          const stats = await tilestats([]);
          for (const bytes of tiles) {
            addWithVectorTile(stats, bytes);
          }
        }),
        { iterations: 5, warmupIterations: 1, time: 0 },
      );
    });
  });
}
