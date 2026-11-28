import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { type FixtureTile, writePmtiles } from "../../__tests__/helpers/pmtiles-write.ts";
import { encodeMvt } from "../../__tests__/helpers/mvt-encode.ts";
import { resolveLimits } from "../../stats/limits.ts";
import { collectArchive, type RunOptions } from "../pool.ts";

const spawned = vi.hoisted(() => [] as { exited: boolean }[]);
vi.mock("node:worker_threads", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:worker_threads")>();
  class RecordingWorker extends original.Worker {
    record = { exited: false };
    constructor(...args: ConstructorParameters<typeof original.Worker>) {
      super(...args);
      spawned.push(this.record);
      this.once("exit", () => {
        this.record.exited = true;
      });
    }
  }
  return { ...original, Worker: RecordingWorker };
});

beforeEach(() => {
  spawned.length = 0;
});

let dir: string;
let tinyPath: string;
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
          properties: {
            kind: `k${(i + f) % 7}`,
            rank: i * 3 + f,
            id: `t${i}-${f}`,
            [`extra${i % 6}`]: f,
          },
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
  tinyPath = join(dir, "tiny.pmtiles");
  await writePmtiles(tinyPath, fixtureTiles().slice(0, 3), {
    tileType: "mvt",
    compression: "gzip",
  });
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
  expect(spawned).toHaveLength(4);
  expect(spawned.every((w) => w.exited)).toBe(true);
});

test("a corrupt tile in a worker rejects with the path and stops the pool", async () => {
  await expect(collectArchive("pmtiles", corruptPath, options({ threads: 4 }))).rejects.toThrow(
    corruptPath,
  );
  expect(spawned).toHaveLength(4);
  expect(spawned.every((w) => w.exited)).toBe(true);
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

test("threads 4 over many chunks starts 4 workers", async () => {
  await collectArchive("pmtiles", path, options({ threads: 4 }));
  expect(spawned).toHaveLength(4);
  expect(spawned.every((w) => w.exited)).toBe(true);
});

test("threads 4 over a single chunk starts 1 worker or none", async () => {
  await collectArchive("pmtiles", tinyPath, options({ threads: 4, chunkBytes: 1 << 20 }));
  expect(spawned).toHaveLength(0);
  await collectArchive("pmtiles", tinyPath, options({ threads: 4, chunkBytes: 1 }));
  expect(spawned).toHaveLength(3);
});

test("threads 1 starts no worker", async () => {
  await collectArchive("pmtiles", path, options());
  expect(spawned).toHaveLength(0);
});

test("abort after the archive is listed rejects with the reason and starts no worker", async () => {
  const controller = new AbortController();
  const reason = new Error("late stop");
  const real = controller.signal.throwIfAborted.bind(controller.signal);
  let calls = 0;
  controller.signal.throwIfAborted = () => {
    real();
    if (++calls === 1) {
      controller.abort(reason);
    }
  };
  await expect(
    collectArchive("pmtiles", path, options({ threads: 4, signal: controller.signal })),
  ).rejects.toBe(reason);
  expect(spawned).toHaveLength(0);
});

test("output is identical with 1 and 4 threads when every limit truncates", async () => {
  const limits = resolveLimits({ maxAttributes: 3, maxDistinct: 5, maxTop: 3, maxExamples: 2 });
  const one = await collectArchive("pmtiles", path, options({ limits }));
  const four = await collectArchive("pmtiles", path, options({ limits, threads: 4 }));
  expect(JSON.stringify(four.vectorstats())).toBe(JSON.stringify(one.vectorstats()));
  expect(four.toJSON()).toEqual(one.toJSON());
});
