import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { collectFeatures } from "./sources/features.ts";
import { resolveLimits } from "./stats/limits.ts";
import type { Stats } from "./stats/stats.ts";
import type { Feature, Input, Options } from "./types.ts";

const expected = "expected .pmtiles or .mbtiles";

function isIterable(input: unknown): input is Iterable<Feature> | AsyncIterable<Feature> {
  return (
    typeof input === "object" &&
    input !== null &&
    (Symbol.iterator in input || Symbol.asyncIterator in input)
  );
}

function archiveKind(path: string): "pmtiles" | "mbtiles" {
  const lower = path.toLowerCase();
  if (lower.endsWith(".pmtiles")) {
    return "pmtiles";
  }
  if (lower.endsWith(".mbtiles")) {
    return "mbtiles";
  }
  throw new Error(`Unsupported input "${path}": ${expected}`);
}

export async function tilestats(input: Input, options: Options = {}): Promise<Stats> {
  const threads = options.threads ?? availableParallelism();
  if (!Number.isInteger(threads) || threads < 1) {
    throw new RangeError(`threads must be a positive integer, got ${String(threads)}`);
  }
  const limits = resolveLimits(options.limits);

  if (typeof input === "string" || input instanceof URL) {
    let path: string;
    if (typeof input === "string") {
      path = input;
    } else if (input.protocol === "file:") {
      path = fileURLToPath(input);
    } else {
      throw new TypeError(`Unsupported input "${input.href}": ${expected}`);
    }
    const kind = archiveKind(path);
    if (kind === "pmtiles") {
      const { collectArchive } = await import("./run/pool.ts");
      return collectArchive(kind, path, {
        threads,
        limits,
        sample: options.sample ?? false,
        signal: options.signal,
        onProgress: options.onProgress,
      });
    }
    throw new Error(`Reading ${kind} archives is not implemented yet`);
  }
  if (isIterable(input)) {
    return collectFeatures(input, limits, options.signal);
  }
  throw new TypeError(
    `Unsupported input "${String(input)}": ${expected} or an iterable of features`,
  );
}
