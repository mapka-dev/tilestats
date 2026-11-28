#!/usr/bin/env node
import { parseArgs } from "node:util";
import { openSource } from "./sources/source.ts";
import { archiveKind, tilestats } from "./tilestats.ts";
import type { Options } from "./types.ts";

const usage = "Usage: tilestats <archive.pmtiles|archive.mbtiles> [--threads N] [--sample] [--metadata]";

function write(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(text, (error) => (error ? reject(error) : resolve()));
  });
}

function progressReporter(): NonNullable<Options["onProgress"]> {
  let last = 0;
  const tty = process.stderr.isTTY;
  return ({ done, total }) => {
    const now = Date.now();
    if (now - last < 1000) {
      return;
    }
    last = now;
    const line = total === undefined ? `${done} tiles` : `${done}/${total} tiles`;
    process.stderr.write(tty ? `\r${line}` : `${line}\n`);
  };
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      threads: { type: "string" },
      sample: { type: "boolean", default: false },
      metadata: { type: "boolean", default: false },
    },
  });
  if (positionals.length !== 1) {
    throw new Error(usage);
  }
  const [path] = positionals;

  let threads: number | undefined;
  if (values.threads !== undefined) {
    threads = /^\d+$/.test(values.threads) ? Number(values.threads) : Number.NaN;
    if (!Number.isSafeInteger(threads) || threads < 1) {
      throw new Error(`--threads must be a positive integer, got "${values.threads}"`);
    }
  }
  const kind = values.metadata ? archiveKind(path) : undefined;

  const stats = await tilestats(path, {
    threads,
    sample: values.sample ? { fullMaxZoom: 10, perZoom: 20_000 } : false,
    onProgress: progressReporter(),
  });
  if (process.stderr.isTTY) {
    process.stderr.write("\r\x1b[K");
  }

  if (kind === undefined) {
    await write(`${JSON.stringify(stats.vectorstats())}\n`);
    return;
  }
  const source = await openSource(kind, path);
  let metadata: Record<string, unknown>;
  try {
    metadata = await source.metadata();
  } finally {
    await source.close();
  }
  const { tilestats: _dropped, ...rest } = metadata;
  await write(`${JSON.stringify({ ...rest, vectorstats: stats.vectorstats() })}\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
