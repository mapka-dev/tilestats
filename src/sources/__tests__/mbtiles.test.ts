import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { encodeTile } from "../../../vendor/mlt.js";
import { writeMbtiles } from "../../__tests__/helpers/mbtiles-write.ts";
import { encodeMvt } from "../../__tests__/helpers/mvt-encode.ts";
import { type FixtureTile, writePmtiles } from "../../__tests__/helpers/pmtiles-write.ts";
import { tilestats } from "../../tilestats.ts";
import { open } from "../mbtiles.ts";
import { openSource } from "../source.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tilestats-mbtiles-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

let counter = 0;
const pathOf = (extension = "mbtiles") => join(dir, `fixture-${counter++}.${extension}`);

const tile = (n: number, tag = "a", layer = "roads") =>
  encodeMvt([
    {
      name: layer,
      features: Array.from({ length: n }, (_, i) => ({ type: 1 as const, properties: { tag, i } })),
    },
  ]);

const tiles: FixtureTile[] = [
  { z: 0, x: 0, y: 0, data: tile(1, "a") },
  { z: 1, x: 0, y: 1, data: tile(2, "b") },
  { z: 2, x: 3, y: 1, data: tile(3, "c") },
  { z: 2, x: 0, y: 3, data: tile(4, "d") },
];

async function countsOf(path: string, threads = 1): Promise<unknown> {
  const stats = await tilestats(path, { threads });
  return JSON.parse(JSON.stringify(stats.vectorstats()));
}

describe("mbtiles archives", () => {
  test.each(["tiles", "map-images", "tiles-shallow"] as const)("reads the %s layout", async (layout) => {
    const path = pathOf();
    writeMbtiles(path, tiles, { format: "pbf", layout, gzip: true });
    const pm = pathOf("pmtiles");
    await writePmtiles(pm, tiles, { tileType: "mvt", compression: "gzip" });
    const stats = (await countsOf(path)) as { layers: { layer: string; count: object }[] };
    expect(stats.layers[0].count).toEqual({ 0: 1, 1: 2, 2: 7 });
    expect(stats).toEqual(await countsOf(pm));
  });

  test("a gzipped tile is sniffed", async () => {
    const [a, b] = [pathOf(), pathOf()];
    writeMbtiles(a, tiles, { format: "pbf", layout: "tiles", gzip: true });
    writeMbtiles(b, tiles, { format: "pbf", layout: "tiles", gzip: false });
    expect(await countsOf(a)).toEqual(await countsOf(b));
  });

  test("an MLT MBTiles is read", async () => {
    const path = pathOf();
    const line = {
      type: "LineString",
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    } as const;
    const data = encodeTile([{ name: "waterways", features: [{ geometry: line, properties: {} }] }]);
    writeMbtiles(path, [{ z: 4, x: 1, y: 1, data }], { format: "mlt", layout: "tiles", gzip: true });
    const stats = (await countsOf(path)) as { layers: { layer: string; count: object }[] };
    expect(stats.layers.map((l) => [l.layer, l.count])).toEqual([["waterways", { 4: 1 }]]);
  });

  test("map-images dedupes a tile shared at one zoom", async () => {
    const path = pathOf();
    const data = tile(4);
    writeMbtiles(
      path,
      [
        { z: 3, x: 0, y: 0, data },
        { z: 3, x: 5, y: 2, data },
        { z: 4, x: 1, y: 1, data },
      ],
      { format: "pbf", layout: "map-images", gzip: false },
    );
    const source = await open(path);
    try {
      const refs = await source.list();
      expect(refs).toHaveLength(1);
      expect(refs[0].zooms).toEqual([3, 4]);
    } finally {
      await source.close();
    }
    const stats = (await countsOf(path)) as { layers: { count: object }[] };
    expect(stats.layers[0].count).toEqual({ 3: 4, 4: 4 });
  });

  test("tiles-shallow dedupes a tile_data_id per zoom and keeps each zoom", async () => {
    const path = pathOf();
    const data = tile(4);
    writeMbtiles(
      path,
      [
        { z: 3, x: 0, y: 0, data },
        { z: 3, x: 5, y: 2, data },
        { z: 4, x: 1, y: 1, data },
        { z: 4, x: 2, y: 1, data: tile(1, "z") },
      ],
      { format: "pbf", layout: "tiles-shallow", gzip: true },
    );
    const source = await open(path);
    try {
      const refs = await source.list();
      expect(refs).toEqual([
        { rowid: 1, size: refs[0].size, zooms: [3, 4] },
        { rowid: 2, size: refs[1].size, zooms: [4] },
      ]);
      expect(refs[0].size).toBeGreaterThan(0);
    } finally {
      await source.close();
    }
    const stats = (await countsOf(path)) as { layers: { count: object }[] };
    expect(stats.layers[0].count).toEqual({ 3: 4, 4: 5 });
  });

  test("a tiles view over unknown tables is an unsupported layout", async () => {
    const path = pathOf();
    writeMbtiles(path, [], { format: "pbf", layout: "tiles-view", gzip: false });
    await expect(open(path)).rejects.toThrow(
      `${path}: unsupported MBTiles layout: tiles is a view without map/images or tiles_shallow/tiles_data`,
    );
  });

  test("close is idempotent", async () => {
    const path = pathOf();
    writeMbtiles(path, tiles, { format: "pbf", layout: "tiles", gzip: false });
    const source = await open(path);
    await source.close();
    await expect(source.close()).resolves.toBeUndefined();
  });

  test("refs are plain objects ordered by rowid with the stored size", async () => {
    const path = pathOf();
    writeMbtiles(path, tiles, { format: "pbf", layout: "tiles", gzip: false });
    const source = await open(path);
    try {
      const refs = await source.list();
      expect(structuredClone(refs)).toEqual(refs);
      expect(refs.map((r) => r.rowid)).toEqual([1, 2, 3, 4]);
      expect(refs.map((r) => r.size)).toEqual(tiles.map((t) => t.data.length));
      expect(refs.map((r) => r.zooms)).toEqual([[0], [1], [2], [2]]);
      const read: Uint8Array[] = [];
      for await (const bytes of source.read(refs)) {
        read.push(bytes);
      }
      expect(read.map((b) => Buffer.from(b).equals(Buffer.from(tiles[read.indexOf(b)].data)))).toEqual([
        true,
        true,
        true,
        true,
      ]);
      expect(source.format).toBe("mvt");
    } finally {
      await source.close();
    }
  });

  test("output is identical with 1 and 4 threads", async () => {
    const path = pathOf();
    const many = Array.from({ length: 200 }, (_, i) => ({
      z: 8,
      x: i,
      y: 0,
      data: tile(1 + (i % 4), `t${i % 9}`, i % 2 ? "roads" : "water"),
    }));
    writeMbtiles(path, many, { format: "pbf", layout: "tiles", gzip: true });
    const one = await tilestats(path, { threads: 1 });
    const four = await tilestats(path, { threads: 4 });
    expect(JSON.stringify(four.vectorstats())).toBe(JSON.stringify(one.vectorstats()));
    expect(four.toJSON()).toEqual(one.toJSON());
  });

  test("an unknown format is rejected", async () => {
    const path = pathOf();
    writeMbtiles(path, tiles, { format: "png", layout: "tiles", gzip: false });
    await expect(open(path)).rejects.toThrow(/png/);
    await expect(open(path)).rejects.toThrow(path);
  });

  test("a missing metadata table is rejected with the path", async () => {
    const path = pathOf();
    writeMbtiles(path, tiles, { format: "pbf", layout: "tiles", gzip: false, noMetadataTable: true });
    await expect(open(path)).rejects.toThrow(path);
  });

  test("a missing format row is rejected with the path", async () => {
    const path = pathOf();
    writeMbtiles(path, tiles, { format: "pbf", layout: "tiles", gzip: false });
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path);
    db.exec("DELETE FROM metadata");
    db.close();
    await expect(open(path)).rejects.toThrow(/format/);
    await expect(open(path)).rejects.toThrow(path);
  });

  test("a file that is not SQLite is rejected with the path", async () => {
    const path = pathOf();
    await writeFile(path, "this is not a database, just some text ".repeat(20));
    await expect(open(path)).rejects.toThrow(path);
  });

  test("a missing file is rejected with the path", async () => {
    const path = join(dir, "missing.mbtiles");
    await expect(open(path)).rejects.toThrow(path);
  });

  test("metadata spreads the json row", async () => {
    const path = pathOf();
    writeMbtiles(path, tiles, {
      format: "pbf",
      layout: "tiles",
      gzip: false,
      metadata: { name: "demo", json: '{"vector_layers":[]}' },
    });
    const source = await openSource("mbtiles", path);
    try {
      const metadata = await source.metadata();
      expect(metadata.vector_layers).toEqual([]);
      expect(metadata.name).toBe("demo");
      expect(metadata.format).toBe("pbf");
      expect(metadata.json).toBeUndefined();
    } finally {
      await source.close();
    }
  });
});
