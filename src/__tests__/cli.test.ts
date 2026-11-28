import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { encodeMvt } from "./helpers/mvt-encode.ts";
import { writePmtiles } from "./helpers/pmtiles-write.ts";

const exec = promisify(execFile);
const cli = new URL("../cli.ts", import.meta.url).pathname;
const root = new URL("../../", import.meta.url).pathname;

async function cliRun(args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const { stdout, stderr } = await exec(process.execPath, [cli, ...args], {
      cwd: root,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout: string; stderr: string; code: number };
    return { stdout: failure.stdout, stderr: failure.stderr, code: failure.code };
  }
}

let dir: string;
let archive: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tilestats-cli-"));
  await mkdir(dir, { recursive: true });
  archive = join(dir, "fixture.pmtiles");
  await writePmtiles(
    archive,
    [
      {
        z: 0,
        x: 0,
        y: 0,
        data: encodeMvt([
          { name: "places", features: [{ type: 1, properties: { name: "a", rank: 1 } }] },
        ]),
      },
    ],
    {
      tileType: "mvt",
      compression: "gzip",
      metadata: { name: "fixture", vector_layers: [{ id: "places" }], tilestats: {} },
    },
  );
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("cli", () => {
  test("prints vectorstats", async () => {
    const { stdout, code } = await cliRun([archive, "--threads", "1"]);
    expect(code).toBe(0);
    const stats = JSON.parse(stdout);
    expect(stats.version).toBe(1);
    expect(stats.layers.map((layer: { layer: string }) => layer.layer)).toEqual(["places"]);
  });

  test("--sample is accepted", async () => {
    const { stdout, code } = await cliRun([archive, "--threads", "1", "--sample"]);
    expect(code).toBe(0);
    expect(JSON.parse(stdout).version).toBe(1);
  });

  test("--metadata sets vectorstats in the archive metadata and drops tilestats", async () => {
    const { stdout, code } = await cliRun([archive, "--threads", "1", "--metadata"]);
    expect(code).toBe(0);
    const metadata = JSON.parse(stdout);
    expect(Object.keys(metadata).sort()).toEqual(["name", "vector_layers", "vectorstats"]);
    expect(metadata.vectorstats.version).toBe(1);
  });

  test("--metadata rejects an input that is not an archive", async () => {
    const { stderr, code } = await cliRun([join(dir, "x.mvt"), "--metadata"]);
    expect(code).toBe(1);
    expect(stderr).toMatch(/\.pmtiles or \.mbtiles/);
  });

  test("--threads must be a positive integer", async () => {
    for (const value of ["x", "0", "1.5"]) {
      const { stderr, code } = await cliRun([archive, "--threads", value]);
      expect(code).toBe(1);
      expect(stderr).toMatch(/threads/);
      expect(stderr).not.toMatch(/\n\s+at /);
    }
  });

  test("a missing archive fails with its path", async () => {
    const missing = join(dir, "missing.pmtiles");
    const { stderr, code } = await cliRun([missing]);
    expect(code).toBe(1);
    expect(stderr).toContain(missing);
    expect(stderr).not.toMatch(/\n\s+at /);
  });

  test("an unsupported extension fails", async () => {
    const { stderr, code } = await cliRun([join(dir, "x.mvt")]);
    expect(code).toBe(1);
    expect(stderr).toMatch(/\.pmtiles or \.mbtiles/);
  });

  test("no archive prints usage and fails", async () => {
    const { stderr, code } = await cliRun([]);
    expect(code).toBe(1);
    expect(stderr).toMatch(/Usage/);
  });
});
