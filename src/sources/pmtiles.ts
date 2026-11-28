import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from "node:zlib";
import { type Decoder, decodeMlt, decodeMvt, maxDecompressedBytes, type Tile, type ZoomWeight } from "./formats.ts";

// PMTiles v3: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md

const headerLength = 127;

const compression = { gzip: 2, brotli: 3, zstd: 4 } as const;

const tileType = { mvt: 1, mlt: 6 } as const;

interface Header {
  rootDirectoryOffset: number;
  rootDirectoryLength: number;
  leafDirectoriesOffset: number;
  tileDataOffset: number;
  internalCompression: number;
  tileCompression: number;
  tileType: number;
}

/** A run of `runLength` tile ids that use the same stored tile, or with a `runLength` of 0 a leaf directory. */
interface Entry {
  tileId: number;
  runLength: number;
  length: number;
  offset: number;
}

/** The fields of the fixed 127-byte little-endian header that a walk needs. */
function readHeader(bytes: Uint8Array): Header {
  const view = new DataView(bytes.buffer, bytes.byteOffset, headerLength);
  const uint64 = (at: number): number => Number(view.getBigUint64(at, true));
  return {
    rootDirectoryOffset: uint64(8),
    rootDirectoryLength: uint64(16),
    leafDirectoriesOffset: uint64(40),
    tileDataOffset: uint64(56),
    internalCompression: bytes[97],
    tileCompression: bytes[98],
    tileType: bytes[99],
  };
}

/** Reads varints one after another, multiplying instead of shifting because offsets pass 2^32. */
function varintReader(bytes: Uint8Array): () => number {
  let position = 0;
  return () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = bytes[position++];
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) {
        return value;
      }
    }
  };
}

/** A count, then columns of varints: tile-id deltas, run lengths, lengths, offsets + 1 (0: after the previous). */
function readDirectory(bytes: Uint8Array): Entry[] {
  const next = varintReader(bytes);
  const count = next();
  const column = (): number[] => Array.from({ length: count }, next);

  const tileIds = column();
  const runLengths = column();
  const lengths = column();
  const offsets = column();

  for (let i = 1; i < count; i++) {
    tileIds[i] += tileIds[i - 1];
  }
  for (let i = 0; i < count; i++) {
    offsets[i] = offsets[i] === 0 ? offsets[i - 1] + lengths[i - 1] : offsets[i] - 1;
  }

  return tileIds.map((tileId, i) => ({
    tileId,
    runLength: runLengths[i],
    length: lengths[i],
    offset: offsets[i],
  }));
}

/** The decoder for the tile type the header names. */
function decoderOf(type: number): Decoder {
  switch (type) {
    case tileType.mvt:
      return decodeMvt;
    case tileType.mlt:
      return decodeMlt;
    default:
      throw new Error(`unsupported tile type ${type}`);
  }
}

/** Decompresses by the type the header names; uncompressed bytes pass through. */
function decompress(bytes: Uint8Array, type: number): Uint8Array {
  const options = { maxOutputLength: maxDecompressedBytes };
  switch (type) {
    case compression.gzip:
      return gunzipSync(bytes, options);
    case compression.brotli:
      return brotliDecompressSync(bytes, options);
    case compression.zstd:
      return zstdDecompressSync(bytes, options);
    default:
      return bytes;
  }
}

/** Tile ids count up through the zooms, so zoom z starts after 4^0 + … + 4^(z-1) ids. */
function firstTileId(zoom: number): number {
  return (4 ** zoom - 1) / 3;
}

/** How many tile ids of each zoom a run covers, as a run can cross into the next zoom. */
function zoomWeights({ tileId, runLength }: Entry): ZoomWeight[] {
  const weights: ZoomWeight[] = [];
  const end = tileId + runLength;
  let zoom = 0;
  for (let id = tileId; id < end;) {
    while (firstTileId(zoom + 1) <= id) {
      zoom++;
    }
    const next = Math.min(end, firstTileId(zoom + 1));
    weights.push({ zoom, tiles: next - id });
    id = next;
  }
  return weights;
}

/** Every stored tile, leaf directories depth-first, so tiles come in tile-id order. */
export function* readPmtiles(path: string): Generator<Tile> {
  using stack = new DisposableStack();
  const fd = stack.adopt(openSync(path, "r"), closeSync);
  const { size } = fstatSync(fd);
  const read = (offset: number, length: number): Uint8Array => {
    if (offset + length > size) {
      throw new Error(`${length} bytes at offset ${offset} run past the end of the ${size}-byte archive`);
    }
    const bytes = new Uint8Array(length);
    readSync(fd, bytes, 0, length, offset);
    return bytes;
  };

  const header = readHeader(read(0, headerLength));
  const decode = decoderOf(header.tileType);

  /** The tiles of one directory, and of the leaf directories it points to. */
  function* walk(offset: number, length: number): Generator<Tile> {
    for (const entry of readDirectory(decompress(read(offset, length), header.internalCompression))) {
      if (entry.runLength === 0) {
        yield* walk(header.leafDirectoriesOffset + entry.offset, entry.length);
        continue;
      }
      yield {
        zooms: zoomWeights(entry),
        features: decode(decompress(read(header.tileDataOffset + entry.offset, entry.length), header.tileCompression)),
      };
    }
  }

  yield* walk(header.rootDirectoryOffset, header.rootDirectoryLength);
}
