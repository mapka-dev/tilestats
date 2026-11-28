import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, test } from "vitest";
import { tilestats } from "../src/tilestats.ts";

const run = promisify(execFile);
const archives = (process.env.TILESTATS_BENCH_ARCHIVES ?? "")
  .split(",")
  .map((path) => path.trim())
  .filter((path) => path !== "");
const oldScript = resolve(import.meta.dirname, "../../basemap/osm/tilestats.mjs");
const options = { iterations: 1, warmupIterations: 0, time: 0 };
const threadCounts = [...new Set([1, 4, 8, 16, availableParallelism()])];

async function oldAttributes(path: string): Promise<Map<string, string[]>> {
  const { stdout } = await run("node", [oldScript, path], {
    cwd: resolve(oldScript, ".."),
    maxBuffer: 1 << 30,
  });
  const metadata = JSON.parse(stdout) as {
    tilestats: { layers: { layer: string; attributes: { attribute: string }[] }[] };
  };
  return new Map(
    metadata.tilestats.layers.map((layer) => [
      layer.layer,
      layer.attributes.map((a) => a.attribute).sort(),
    ]),
  );
}

async function ourAttributes(path: string): Promise<Map<string, string[]>> {
  const stats = await tilestats(path);
  return new Map(
    stats
      .vectorstats()
      .layers.map((layer) => [layer.layer, layer.attributes.map((a) => a.attribute).sort()]),
  );
}

if (archives.length === 0) {
  describe.skip("archives", () => {});
} else {
  describe("archives", () => {
    for (const path of archives) {
      const comparable = existsSync(oldScript) && path.endsWith(".pmtiles");
      describe(basename(path), () => {
        if (comparable) {
          beforeAll(async () => {
            const [expected, actual] = await Promise.all([
              oldAttributes(path),
              ourAttributes(path),
            ]);
            const differences: string[] = [];
            for (const name of new Set([...expected.keys(), ...actual.keys()])) {
              const a = expected.get(name) ?? [];
              const b = actual.get(name) ?? [];
              const missing = a.filter((x) => !b.includes(x));
              const extra = b.filter((x) => !a.includes(x));
              if (missing.length > 0 || extra.length > 0) {
                differences.push(
                  `${name}: missing ${missing.slice(0, 5)} extra ${extra.slice(0, 5)}`,
                );
              }
            }
            if (differences.length > 0) {
              throw new Error(
                `Attribute names differ from the old script:\n${differences.join("\n")}`,
              );
            }
          }, 900_000);
        }

        test("threads against the old script", { timeout: 3_600_000 }, async ({ bench }) => {
          const cases = threadCounts.map((threads) =>
            bench(`tilestats threads=${threads}`, async () => {
              await tilestats(path, { threads });
            }),
          );
          if (comparable) {
            cases.push(
              bench("old tilestats.mjs", async () => {
                await run("node", [oldScript, path], {
                  cwd: resolve(oldScript, ".."),
                  maxBuffer: 1 << 30,
                });
              }),
            );
          }
          await bench.compare(...cases, options);
        });
      });
    }
  });
}
