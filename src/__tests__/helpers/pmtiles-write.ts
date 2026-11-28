import { writeFile } from "node:fs/promises";
import { brotliCompressSync, gzipSync, zstdCompressSync } from "node:zlib";
import type { Compression } from "../../decode/decompress.ts";

export interface FixtureTile {
  z: number;
  x: number;
  y: number;
  data: Uint8Array;
}

export interface WriteOptions {
  tileType: "mvt" | "mlt" | number;
  compression: Compression;
  leafSize?: number;
  metadata?: Record<string, unknown>;
}

const compressionCodes: Record<Compression, number> = { none: 1, gzip: 2, brotli: 3, zstd: 4 };
const tileTypeCodes = { mvt: 1, mlt: 6 };

function rotate(n: number, xy: [number, number], rx: number, ry: number): void {
  if (ry === 0) {
    if (rx === 1) {
      xy[0] = n - 1 - xy[0];
      xy[1] = n - 1 - xy[1];
    }
    [xy[0], xy[1]] = [xy[1], xy[0]];
  }
}

export function zxyToTileId(z: number, x: number, y: number): number {
  let id = (4 ** z - 1) / 3;
  const xy: [number, number] = [x, y];
  let d = 0;
  for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
    const rx = (xy[0] & s) > 0 ? 1 : 0;
    const ry = (xy[1] & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    rotate(2 ** z, xy, rx, ry);
  }
  id += d;
  return id;
}

function compress(bytes: Uint8Array, compression: Compression): Uint8Array {
  switch (compression) {
    case "none":
      return bytes;
    case "gzip":
      return gzipSync(bytes);
    case "brotli":
      return brotliCompressSync(bytes);
    case "zstd":
      return zstdCompressSync(bytes);
  }
}

function varint(out: number[], value: number): void {
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
}

interface Entry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

function encodeDirectory(entries: Entry[]): Uint8Array {
  const out: number[] = [];
  varint(out, entries.length);
  let last = 0;
  for (const e of entries) {
    varint(out, e.tileId - last);
    last = e.tileId;
  }
  for (const e of entries) {
    varint(out, e.runLength);
  }
  for (const e of entries) {
    varint(out, e.length);
  }
  entries.forEach((e, i) => {
    const previous = entries[i - 1];
    varint(out, i > 0 && e.offset === previous.offset + previous.length ? 0 : e.offset + 1);
  });
  return Uint8Array.from(out);
}

export async function writePmtiles(
  path: string,
  tiles: FixtureTile[],
  options: WriteOptions,
): Promise<void> {
  const sorted = tiles
    .map((tile) => ({ id: zxyToTileId(tile.z, tile.x, tile.y), data: tile.data }))
    .sort((a, b) => a.id - b.id);

  const stored: Uint8Array[] = [];
  const offsets = new Map<string, Entry>();
  const entries: Entry[] = [];
  let tileBytes = 0;
  for (const { id, data } of sorted) {
    const key = Buffer.from(data).toString("base64");
    const previous = entries.at(-1);
    const known = offsets.get(key);
    if (
      known &&
      previous &&
      previous.offset === known.offset &&
      previous.tileId + previous.runLength === id
    ) {
      previous.runLength++;
      continue;
    }
    let entry: Entry;
    if (known) {
      entry = { tileId: id, offset: known.offset, length: known.length, runLength: 1 };
    } else {
      const bytes = compress(data, options.compression);
      entry = { tileId: id, offset: tileBytes, length: bytes.length, runLength: 1 };
      stored.push(bytes);
      tileBytes += bytes.length;
      offsets.set(key, entry);
    }
    entries.push(entry);
  }

  let root: Uint8Array;
  let leaves = Buffer.alloc(0);
  if (options.leafSize === undefined) {
    root = compress(encodeDirectory(entries), "gzip");
  } else {
    const pointers: Entry[] = [];
    const chunks: Uint8Array[] = [];
    let leafBytes = 0;
    for (let i = 0; i < entries.length; i += options.leafSize) {
      const leaf = compress(encodeDirectory(entries.slice(i, i + options.leafSize)), "gzip");
      pointers.push({
        tileId: entries[i].tileId,
        offset: leafBytes,
        length: leaf.length,
        runLength: 0,
      });
      chunks.push(leaf);
      leafBytes += leaf.length;
    }
    leaves = Buffer.concat(chunks);
    root = compress(encodeDirectory(pointers), "gzip");
  }
  const metadata = compress(
    Buffer.from(JSON.stringify(options.metadata ?? { name: "fixture", vector_layers: [] })),
    "gzip",
  );

  const header = Buffer.alloc(127);
  header.write("PMTiles", 0, "latin1");
  header[7] = 3;
  const rootOffset = 127;
  const metadataOffset = rootOffset + root.length;
  const leafOffset = metadataOffset + metadata.length;
  const dataOffset = leafOffset + leaves.length;
  const fields = [
    rootOffset,
    root.length,
    metadataOffset,
    metadata.length,
    leafOffset,
    leaves.length,
    dataOffset,
    tileBytes,
    tiles.length,
    entries.length,
    stored.length,
  ];
  fields.forEach((value, i) => {
    header.writeBigUInt64LE(BigInt(value), 8 + i * 8);
  });
  header[96] = 1;
  header[97] = compressionCodes.gzip;
  header[98] = compressionCodes[options.compression];
  header[99] =
    typeof options.tileType === "number" ? options.tileType : tileTypeCodes[options.tileType];

  await writeFile(path, Buffer.concat([header, root, metadata, leaves, ...stored]));
}
