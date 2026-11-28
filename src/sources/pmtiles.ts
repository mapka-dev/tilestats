import { open } from "node:fs/promises";
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from "node:zlib";
import {
  Compression,
  type Entry,
  ResolvedValueCache,
  type Source,
  TileType,
  tileIdToZxy,
  zxyToTileId,
} from "pmtiles";
import { type Decoder, decodeMlt, decodeMvt } from "./formats.ts";
import type { Tile, ZoomWeights } from "./decode.ts";

function decoderOf(tileType: TileType): Decoder {
  switch (tileType) {
    case TileType.Mvt:
      return decodeMvt;
    case TileType.Mlt:
      return decodeMlt;
    default:
      throw new Error(`unsupported tile type ${TileType[tileType] ?? tileType}`);
  }
}

function decompress(bytes: Uint8Array, compression: Compression): Uint8Array {
  switch (compression) {
    case Compression.Gzip:
      return gunzipSync(bytes);
    case Compression.Brotli:
      return brotliDecompressSync(bytes);
    case Compression.Zstd:
      return zstdDecompressSync(bytes);
    default:
      return bytes;
  }
}

/** For the library, which reads the header and the directories. */
async function decompressBuffer(buffer: ArrayBuffer, compression: Compression): Promise<ArrayBuffer> {
  return new Uint8Array(decompress(new Uint8Array(buffer), compression)).buffer;
}

/** How many tile ids of each zoom a run covers: a run of the same tile can cross into the next zoom. */
function zoomWeights({ tileId, runLength }: Entry): ZoomWeights {
  const weights: { zoom: number; tiles: number }[] = [];
  const end = tileId + runLength;
  for (let id = tileId; id < end; ) {
    const [zoom] = tileIdToZxy(id);
    const next = Math.min(end, zxyToTileId(zoom + 1, 0, 0));
    weights.push({ zoom, tiles: next - id });
    id = next;
  }
  return weights;
}

/** Every stored tile, leaf directories depth-first, so tiles come in tile-id order. */
export async function* readPmtiles(path: string): AsyncGenerator<Tile> {
  await using file = await open(path, "r");
  const source: Source = {
    getKey: () => path,
    getBytes: async (offset, length) => {
      const bytes = new Uint8Array(length);
      const { bytesRead } = await file.read(bytes, 0, length, offset);
      // Only the header read, 16 KiB from the start, can run past the end of a small archive.
      return { data: bytesRead === length ? bytes.buffer : bytes.buffer.slice(0, bytesRead) };
    },
  };
  const cache = new ResolvedValueCache(100, false, decompressBuffer);
  const header = await cache.getHeader(source);
  const decode = decoderOf(header.tileType);

  async function* walk(offset: number, length: number): AsyncGenerator<Tile> {
    for (const entry of await cache.getDirectory(source, offset, length, header)) {
      if (entry.runLength === 0) {
        yield* walk(header.leafDirectoryOffset + entry.offset, entry.length);
        continue;
      }
      const { data } = await source.getBytes(header.tileDataOffset + entry.offset, entry.length);
      yield { 
        zooms: zoomWeights(entry), 
        features: decode(decompress(new Uint8Array(data), header.tileCompression)) };
    }
  }

  yield* walk(header.rootDirectoryOffset, header.rootDirectoryLength);
}
