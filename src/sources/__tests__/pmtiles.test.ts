import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { encodeTile } from "../../../vendor/mlt.js";
import { writePmtiles, zxyToTileId } from "../../__tests__/helpers/pmtiles-write.ts";
import { encodeMvt } from "../../__tests__/helpers/mvt-encode.ts";
import { tilestats } from "../../tilestats.ts";
import { openSource } from "../source.ts";
import { readDirectory, readHeader, tileZoom } from "../pmtiles.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tilestats-pmtiles-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

let counter = 0;
const pathOf = () => join(dir, `fixture-${counter++}.pmtiles`);

/** A tile with `n` point features, distinguishable by `tag`. */
const tile = (n: number, tag = "a", layer = "roads") =>
  encodeMvt([
    {
      name: layer,
      features: Array.from({ length: n }, (_, i) => ({ type: 1 as const, properties: { tag, i } })),
    },
  ]);

async function countsOf(
  path: string,
  options = {},
): Promise<Record<string, Record<string, number>>> {
  const stats = await tilestats(path, { threads: 1, ...options });
  const layers = JSON.parse(JSON.stringify(stats.vectorstats())).layers as {
    layer: string;
    count: Record<string, number>;
  }[];
  return Object.fromEntries(layers.map((l) => [l.layer, l.count]));
}

describe("pmtiles archives", () => {
  test.each(["none", "gzip", "brotli", "zstd"] as const)("reads %s tiles", async (compression) => {
    const path = pathOf();
    await writePmtiles(
      path,
      [
        { z: 0, x: 0, y: 0, data: tile(1, "a") },
        { z: 1, x: 0, y: 0, data: tile(2, "b") },
        { z: 2, x: 3, y: 1, data: tile(3, "c") },
      ],
      { tileType: "mvt", compression },
    );
    expect(await countsOf(path)).toEqual({ roads: { 0: 1, 1: 2, 2: 3 } });
  });

  test("walks leaf directories", async () => {
    const path = pathOf();
    const tiles = Array.from({ length: 50 }, (_, i) => ({
      z: 6,
      x: i,
      y: 0,
      data: tile(1, `t${i}`),
    }));
    await writePmtiles(path, tiles, { tileType: "mvt", compression: "gzip", leafSize: 8 });
    expect(await countsOf(path)).toEqual({ roads: { 6: 50 } });
  });

  test("a tile stored once and used twice at one zoom counts once", async () => {
    const path = pathOf();
    const data = tile(4);
    await writePmtiles(
      path,
      [
        { z: 3, x: 0, y: 0, data },
        { z: 3, x: 1, y: 0, data },
      ],
      { tileType: "mvt", compression: "gzip" },
    );
    expect(await countsOf(path)).toEqual({ roads: { 3: 4 } });
  });

  test("a tile used at two zooms counts in each", async () => {
    const path = pathOf();
    const data = tile(4);
    await writePmtiles(
      path,
      [
        { z: 2, x: 0, y: 0, data },
        { z: 3, x: 0, y: 0, data },
      ],
      { tileType: "mvt", compression: "gzip" },
    );
    expect(await countsOf(path)).toEqual({ roads: { 2: 4, 3: 4 } });
  });

  test("a run of one tile across a zoom boundary counts once per zoom", async () => {
    const path = pathOf();
    const data = tile(2);
    // tile ids 4 and 5 are the last two of z1 and ids 5.. start z2: ids 4 (z1), 5 (z2) are adjacent
    const last = { z: 1, ...{ x: 1, y: 0 } };
    expect(zxyToTileId(last.z, last.x, last.y)).toBe(4);
    await writePmtiles(
      path,
      [
        { z: 1, x: 1, y: 0, data },
        { z: 2, x: 0, y: 0, data },
        { z: 2, x: 0, y: 1, data },
      ],
      { tileType: "mvt", compression: "none" },
    );
    expect(await countsOf(path)).toEqual({ roads: { 1: 2, 2: 2 } });
  });

  test("an MLT archive is read", async () => {
    const path = pathOf();
    const line = {
      type: "LineString",
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    } as const;
    const data = encodeTile([
      { name: "waterways", features: [{ geometry: line, properties: {} }] },
    ]);
    await writePmtiles(path, [{ z: 4, x: 1, y: 1, data }], {
      tileType: "mlt",
      compression: "gzip",
    });
    expect(await countsOf(path)).toEqual({ waterways: { 4: 1 } });
  });

  test("sampling decodes every tile up to fullMaxZoom and perZoom above", async () => {
    const path = pathOf();
    const low = Array.from({ length: 10 }, (_, i) => ({
      z: 5,
      x: i,
      y: 0,
      data: tile(1, `l${i}`),
    }));
    const high = Array.from({ length: 40 }, (_, i) => ({
      z: 12,
      x: i,
      y: 0,
      data: tile(2, `h${i}`),
    }));
    await writePmtiles(path, [...low, ...high], { tileType: "mvt", compression: "gzip" });
    expect(await countsOf(path, { sample: { fullMaxZoom: 10, perZoom: 4 } })).toEqual({
      roads: { 5: 10, 12: 8 },
    });
  });

  test("small chunks give the same stats as one chunk", async () => {
    const path = pathOf();
    const tiles = Array.from({ length: 30 }, (_, i) => ({
      z: 7,
      x: i,
      y: 0,
      data: tile(1 + (i % 3), `t${i}`),
    }));
    await writePmtiles(path, tiles, { tileType: "mvt", compression: "gzip" });
    const { collectArchive } = await import("../../run/pool.ts");
    const limits = (await import("../../stats/limits.ts")).resolveLimits();
    const big = await collectArchive("pmtiles", path, { threads: 1, limits, sample: false });
    const small = await collectArchive("pmtiles", path, {
      threads: 1,
      limits,
      sample: false,
      chunkBytes: 1,
    });
    expect(small.toJSON()).toEqual(big.toJSON());
  });

  test("progress reports tiles done out of the total", async () => {
    const path = pathOf();
    const tiles = Array.from({ length: 5 }, (_, i) => ({
      z: 3,
      x: i,
      y: 0,
      data: tile(1, `t${i}`),
    }));
    await writePmtiles(path, tiles, { tileType: "mvt", compression: "gzip" });
    const { collectArchive } = await import("../../run/pool.ts");
    const limits = (await import("../../stats/limits.ts")).resolveLimits();
    const seen: { done: number; total?: number }[] = [];
    await collectArchive("pmtiles", path, {
      threads: 1,
      limits,
      sample: false,
      chunkBytes: 1,
      onProgress: (p) => seen.push(p),
    });
    expect(seen.at(-1)).toEqual({ done: 5, total: 5 });
  });

  test("an aborted run rejects", async () => {
    const path = pathOf();
    await writePmtiles(path, [{ z: 0, x: 0, y: 0, data: tile(1) }], {
      tileType: "mvt",
      compression: "gzip",
    });
    await expect(tilestats(path, { threads: 1, signal: AbortSignal.abort() })).rejects.toThrow();
  });

  test("an archive with no tiles gives an empty output", async () => {
    const path = pathOf();
    await writePmtiles(path, [], { tileType: "mvt", compression: "gzip" });
    const stats = await tilestats(path, { threads: 1 });
    expect(JSON.parse(JSON.stringify(stats.vectorstats()))).toEqual({ version: 1, layers: [] });
  });

  test("raster archives are rejected", async () => {
    const path = pathOf();
    await writePmtiles(path, [{ z: 0, x: 0, y: 0, data: new Uint8Array([1]) }], {
      tileType: 2,
      compression: "none",
    });
    const error = await tilestats(path, { threads: 1 }).then(
      () => null,
      (e: Error) => e,
    );
    expect(error?.message).toContain(path);
    expect(error?.message).toMatch(/tile type/i);
  });

  test("a missing archive rejects with its path", async () => {
    await expect(tilestats("/nonexistent/x.pmtiles", { threads: 1 })).rejects.toThrow(
      /\/nonexistent\/x\.pmtiles/,
    );
  });

  test("a corrupt tile rejects with the archive path", async () => {
    const path = pathOf();
    await writePmtiles(path, [{ z: 0, x: 0, y: 0, data: new Uint8Array([1, 2, 3, 4]) }], {
      tileType: "mvt",
      compression: "none",
    });
    await expect(tilestats(path, { threads: 1 })).rejects.toThrow(path);
  });

  test("a gzip tile that does not inflate rejects with the archive path", async () => {
    const path = pathOf();
    await writePmtiles(path, [{ z: 0, x: 0, y: 0, data: tile(1) }], {
      tileType: "mvt",
      compression: "gzip",
    });
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(path);
    bytes.fill(0xee, bytes.length - 8);
    const broken = pathOf();
    await writeFile(broken, bytes);
    await expect(tilestats(broken, { threads: 1 })).rejects.toThrow(broken);
  });

  test("a file that is not a PMTiles archive rejects with its path", async () => {
    const path = pathOf();
    await writeFile(path, new Uint8Array(200));
    await expect(tilestats(path, { threads: 1 })).rejects.toThrow(path);
  });

  test("metadata returns the archive's JSON metadata", async () => {
    const path = pathOf();
    await writePmtiles(path, [{ z: 0, x: 0, y: 0, data: tile(1) }], {
      tileType: "mvt",
      compression: "gzip",
    });
    const source = await openSource("pmtiles", path);
    try {
      expect(await source.metadata()).toEqual({ name: "fixture", vector_layers: [] });
    } finally {
      await source.close();
    }
  });

  test("list groups the zooms of a shared tile and sorts by offset", async () => {
    const path = pathOf();
    const shared = tile(1, "shared");
    await writePmtiles(
      path,
      [
        { z: 2, x: 0, y: 0, data: shared },
        { z: 3, x: 0, y: 0, data: shared },
        { z: 3, x: 5, y: 5, data: tile(1, "other") },
      ],
      { tileType: "mvt", compression: "none" },
    );
    const source = await openSource("pmtiles", path);
    try {
      const refs = await source.list();
      expect(refs.map((r) => r.zooms)).toEqual([[2, 3], [3]]);
    } finally {
      await source.close();
    }
  });

  test("read yields decompressed bytes in refs order", async () => {
    const path = pathOf();
    const [a, b, c] = [tile(1, "a"), tile(2, "b"), tile(3, "c")];
    await writePmtiles(
      path,
      [
        { z: 4, x: 0, y: 0, data: a },
        { z: 4, x: 1, y: 0, data: b },
        { z: 4, x: 2, y: 0, data: c },
      ],
      { tileType: "mvt", compression: "gzip" },
    );
    const source = await openSource("pmtiles", path);
    try {
      const refs = await source.list();
      const out: Uint8Array[] = [];
      for await (const bytes of source.read([refs[2], refs[0]])) {
        out.push(bytes);
      }
      expect(out.map((bytes) => Buffer.from(bytes).toString("hex"))).toEqual(
        [c, a].map((bytes) => Buffer.from(bytes).toString("hex")),
      );
    } finally {
      await source.close();
    }
  });
});

describe("pmtiles primitives", () => {
  test("tileZoom follows the cumulative tile count of each zoom", () => {
    expect([0, 1, 4, 5, 20, 21, 84, 85, 2 ** 40].map(tileZoom)).toEqual([
      0, 1, 1, 2, 2, 3, 3, 4, 20,
    ]);
  });

  test("readHeader rejects a bad magic and a bad version", () => {
    expect(() => readHeader(new Uint8Array(127))).toThrow(/PMTiles/);
    const bytes = new Uint8Array(127);
    bytes.set(Buffer.from("PMTiles"));
    bytes[7] = 2;
    expect(() => readHeader(bytes)).toThrow(/version/);
  });

  test("readDirectory applies the offset delta rule", () => {
    // 2 entries: ids 1, 3; runs 1, 2; lengths 10, 20; offsets: 5 -> 4, then 0 -> follows the first
    const entries = readDirectory(Uint8Array.from([2, 1, 2, 1, 2, 10, 20, 5, 0]));
    expect(entries).toEqual([
      { tileId: 1, offset: 4, length: 10, runLength: 1 },
      { tileId: 3, offset: 14, length: 20, runLength: 2 },
    ]);
  });
});
