import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type FixtureTile, writePmtiles } from "../../__tests__/helpers/pmtiles-write.ts";
import { encodeMvt } from "../../__tests__/helpers/mvt-encode.ts";
import { resolveLimits } from "../../stats/limits.ts";
import { collectArchive, type RunOptions } from "../pool.ts";

let dir: string;
let path: string;
let corruptPath: string;

function fixtureTiles(): FixtureTile[] {
  const tiles: FixtureTile[] = [];
  const seen = new Set<string>();
  for (let i = 0; tiles.length < 300; i++) {
    const z = i % 15;
    const k = Math.floor(i / 15);
    const x = k % 2 ** z;
    const y = Math.floor(k / 2 ** z) % 2 ** z;
    if (seen.has(`${z}/${x}/${y}`)) {
      continue;
    }
    seen.add(`${z}/${x}/${y}`);
    const layers = [
      {
        name: i % 3 === 0 ? "roads" : "water",
        features: Array.from({ length: 1 + (i % 5) }, (_, f) => ({
          type: 1 as const,
          properties: { kind: `k${(i + f) % 7}`, rank: i * 3 + f, id: `t${i}-${f}` },
        })),
      },
    ];
    tiles.push({ z, x, y, data: encodeMvt(layers) });
  }
  return tiles;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tilestats-pool-"));
  path = join(dir, "fixture.pmtiles");
  corruptPath = join(dir, "corrupt.pmtiles");
  const tiles = fixtureTiles();
  await writePmtiles(path, tiles, { tileType: "mvt", compression: "gzip" });
  const bad = tiles.map((tile, i) =>
    i === 150 ? { ...tile, data: Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]) } : tile,
  );
  await writePmtiles(corruptPath, bad, { tileType: "mvt", compression: "gzip" });
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const options = (extra: Partial<RunOptions> = {}): RunOptions => ({
  threads: 1,
  limits: resolveLimits(),
  sample: false,
  chunkBytes: 1024,
  ...extra,
});

test("output is identical with 1 and 4 threads", async () => {
  const one = await collectArchive("pmtiles", path, options());
  const four = await collectArchive("pmtiles", path, options({ threads: 4 }));
  expect(one.vectorstats().layers.length).toBeGreaterThan(0);
  expect(JSON.stringify(four.vectorstats())).toBe(JSON.stringify(one.vectorstats()));
  expect(four.toJSON()).toEqual(one.toJSON());
});

test("progress ends at the total", async () => {
  const calls: { done: number; total: number }[] = [];
  await collectArchive(
    "pmtiles",
    path,
    options({ threads: 3, onProgress: (p) => calls.push({ ...p }) }),
  );
  expect(calls.length).toBeGreaterThan(1);
  expect(calls.at(-1)).toEqual({ done: 300, total: 300 });
  for (let i = 1; i < calls.length; i++) {
    expect(calls[i].done).toBeGreaterThan(calls[i - 1].done);
  }
});

test("abort terminates the workers and rejects with the reason", async () => {
  const controller = new AbortController();
  const reason = new Error("stop now");
  const before = process.getActiveResourcesInfo().length;
  await expect(
    collectArchive(
      "pmtiles",
      path,
      options({
        threads: 4,
        signal: controller.signal,
        onProgress: () => controller.abort(reason),
      }),
    ),
  ).rejects.toBe(reason);
  expect(process.getActiveResourcesInfo().length).toBeLessThanOrEqual(before);
});

test("a corrupt tile in a worker rejects with the path and stops the pool", async () => {
  await expect(collectArchive("pmtiles", corruptPath, options({ threads: 4 }))).rejects.toThrow(
    corruptPath,
  );
});

test("a corrupt tile inline rejects with the path", async () => {
  await expect(collectArchive("pmtiles", corruptPath, options())).rejects.toThrow(corruptPath);
});

test("a missing archive rejects with the path in the worker path too", async () => {
  const missing = join(dir, "missing.pmtiles");
  await expect(collectArchive("pmtiles", missing, options({ threads: 4 }))).rejects.toThrow(
    missing,
  );
});
