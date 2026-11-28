import { execFile } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { tilestats } from "../tilestats.ts";
import type { Input } from "../types.ts";

const run = promisify(execFile);

describe("tilestats", () => {
  test.each(["data.geojson", "tile.mvt"])("%s is rejected", async (path) => {
    await expect(tilestats(path)).rejects.toThrow(/Unsupported input/);
  });

  test("a non-file URL is rejected", async () => {
    await expect(tilestats(new URL("https://example.com/a.pmtiles"))).rejects.toThrow(
      /Unsupported input/,
    );
  });

  test("an .mbtiles path dispatches to its archive reader", async () => {
    await expect(tilestats("/nonexistent/A.MBTiles")).rejects.toThrow(/\/nonexistent\/A\.MBTiles/);
    await expect(tilestats(pathToFileURL("/nonexistent/a.mbtiles"))).rejects.toThrow(
      /\/nonexistent\/a\.mbtiles/,
    );
  });

  test("a .pmtiles path dispatches to its archive reader", async () => {
    await expect(tilestats("/nonexistent/a.pmtiles")).rejects.toThrow(/\/nonexistent\/a\.pmtiles/);
    await expect(tilestats(pathToFileURL("/nonexistent/A.PMTiles"))).rejects.toThrow(
      /\/nonexistent\/A\.PMTiles/,
    );
  });

  test("non-iterables are rejected", async () => {
    await expect(tilestats(42 as unknown as Input)).rejects.toThrow(TypeError);
  });

  test("threads must be a positive integer", async () => {
    await expect(tilestats([], { threads: 0 })).rejects.toThrow(RangeError);
    await expect(tilestats([], { threads: 1.5 })).rejects.toThrow(RangeError);
  });

  test("invalid limits are rejected", async () => {
    await expect(tilestats([], { limits: { maxTop: 0 } })).rejects.toThrow(RangeError);
  });

  test("a feature stream loads no source, decoder or pool module", async () => {
    const hook = fileURLToPath(new URL("./helpers/resolve-hook.mjs", import.meta.url));
    const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
    const code = `const { tilestats } = await import(${JSON.stringify(entry)});
      await tilestats([{ layer: "a", geometry: "Point", properties: { x: 1 } }]);`;
    const { stdout } = await run(process.execPath, [
      "--import",
      hook,
      "--input-type=module",
      "-e",
      code,
    ]);
    const urls = stdout.split("\n").filter((line) => line.startsWith("RESOLVED "));
    expect(urls.some((url) => url.endsWith("/src/stats/stats.ts"))).toBe(true);
    expect(
      urls.filter((url) =>
        /\/(decode|run)\/|sources\/(pmtiles|mbtiles|source)|vendor\/mlt/.test(url),
      ),
    ).toEqual([]);
  });
});
