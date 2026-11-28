import { tileDecoder } from "../decode/tile.ts";
import { openSource, type SourceKind, type TileRef } from "../sources/source.ts";
import { Stats } from "../stats/stats.ts";
import type { Limits, Options, Sample } from "../types.ts";
import { sampleRefs } from "./sample.ts";

export interface RunOptions {
  threads: number;
  limits: Limits;
  sample: false | Sample;
  chunkBytes?: number;
  signal?: AbortSignal;
  onProgress?: Options["onProgress"];
}

/** Compressed bytes per chunk. */
export const CHUNK_BYTES = 4 * 1024 * 1024;

function chunksOf<Ref extends TileRef>(refs: readonly Ref[], chunkBytes: number): Ref[][] {
  const chunks: Ref[][] = [];
  let current: Ref[] = [];
  let bytes = 0;
  for (const ref of refs) {
    current.push(ref);
    bytes += ref.size;
    if (bytes >= chunkBytes) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

export async function collectArchive(
  kind: SourceKind,
  path: string,
  options: RunOptions,
): Promise<Stats> {
  const { limits, signal, onProgress } = options;
  signal?.throwIfAborted();
  const source = await openSource(kind, path);
  try {
    const listed = await source.list();
    const refs = options.sample === false ? listed : sampleRefs(listed, options.sample);
    const decode = await tileDecoder(source.format);
    const stats = new Stats(limits, true);
    let done = 0;
    for (const chunk of chunksOf(refs, options.chunkBytes ?? CHUNK_BYTES)) {
      signal?.throwIfAborted();
      let index = 0;
      for await (const bytes of source.read(chunk)) {
        try {
          decode(stats, bytes, chunk[index++].zooms);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new Error(`${path}: ${reason}`, { cause: error });
        }
      }
      done += chunk.length;
      onProgress?.({ done, total: refs.length });
    }
    return stats;
  } finally {
    await source.close();
  }
}
