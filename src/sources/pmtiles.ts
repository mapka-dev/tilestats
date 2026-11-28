import { readSync } from "node:fs";
import { open } from "node:fs/promises";
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from "node:zlib";
import { Compression, type Entry, ResolvedValueCache, type Source, TileType, tileIdToZxy } from "pmtiles";
import { type Decoder, decodeMlt, decodeMvt, type Tile, type ZoomWeight } from "./formats.ts";

function decoderOf(tileType: TileType): Decoder {
  switch (tileType) {
    case TileType.Mvt:
      return decodeMvt;
    case TileType.Mlt:
      return decodeMlt;
    default:
      throw new Error(`unsupported tile type ${TileType[tileType]}`);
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
// eslint-disable-next-line @typescript-eslint/require-await -- the library's DecompressFunc returns a Promise
async function decompressBuffer(buffer: ArrayBuffer, compression: Compression): Promise<ArrayBuffer> {
  // A result under 32 KiB is a slice of Node's shared Buffer pool, and the library reads its ArrayBuffer from byte 0.
  return new Uint8Array(decompress(new Uint8Array(buffer), compression)).buffer;
}

/** Tile ids count up through the zooms: zoom z starts after the 4^0 + … + 4^(z-1) tiles of the zooms before it. */
function firstTileId(zoom: number): number {
  return (4 ** zoom - 1) / 3;
}

/** How many tile ids of each zoom a run covers: a run of the same tile can cross into the next zoom. */
function zoomWeights({ tileId, runLength }: Entry): ZoomWeight[] {
  const weights: ZoomWeight[] = [];
  const end = tileId + runLength;
  for (let id = tileId; id < end;) {
    const [zoom] = tileIdToZxy(id);
    const next = Math.min(end, firstTileId(zoom + 1));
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
      await file.read(bytes, 0, length, offset);
      return { data: bytes.buffer };
    },
  };
  // The cache is how the library parses the header and directories. The walk reads each directory once, so it only
  // needs to keep the root, which the header read already holds; more entries just keep parsed leaves alive.
  const cache = new ResolvedValueCache(2, false, decompressBuffer);
  const header = await cache.getHeader(source);
  const decode = decoderOf(header.tileType);

  async function* walk(offset: number, length: number): AsyncGenerator<Tile> {
    for (const entry of await cache.getDirectory(source, offset, length, header)) {
      if (entry.runLength === 0) {
        yield* walk(header.leafDirectoryOffset + entry.offset, entry.length);
        continue;
      }
      // Tiles are consumed one at a time, so an async read would only add a round trip per tile.
      const bytes = new Uint8Array(entry.length);
      readSync(file.fd, bytes, 0, entry.length, header.tileDataOffset + entry.offset);
      yield {
        zooms: zoomWeights(entry),
        features: decode(decompress(bytes, header.tileCompression)),
      };
    }
  }

  yield* walk(header.rootDirectoryOffset, header.rootDirectoryLength);
}
