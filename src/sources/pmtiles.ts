import { type FileHandle, open as openFile } from "node:fs/promises";
import { type Compression, decompress } from "../decode/decompress.ts";
import type { TileFormat } from "../decode/tile.ts";
import type { TileRef, TileSource } from "./source.ts";

export interface PmtilesHeader {
  rootOffset: number;
  rootLength: number;
  metadataOffset: number;
  metadataLength: number;
  leafOffset: number;
  leafLength: number;
  dataOffset: number;
  dataLength: number;
  internalCompression: Compression;
  tileCompression: Compression;
  tileType: number;
}

export interface DirectoryEntry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

export type PmtilesRef = TileRef & { offset: number };

const HEADER_BYTES = 127;
const MAX_LEAF_DEPTH = 8;
const MAX_READ_BYTES = 16 * 1024 * 1024;
const MAX_ZOOM = 26;

const compressions: Record<number, Compression> = { 1: "none", 2: "gzip", 3: "brotli", 4: "zstd" };
const tileTypes: Record<number, string> = { 2: "png", 3: "jpeg", 4: "webp", 5: "avif" };
const formats: Record<number, TileFormat> = { 1: "mvt", 6: "mlt" };

const firstTileIdOfZoom = (z: number): number => (4 ** z - 1) / 3;

export function tileZoom(tileId: number): number {
  if (!Number.isSafeInteger(tileId) || tileId < 0) {
    throw new RangeError(`Invalid tile id ${tileId}`);
  }
  for (let z = 0; z <= MAX_ZOOM; z++) {
    if (tileId < firstTileIdOfZoom(z + 1)) {
      return z;
    }
  }
  throw new RangeError(`Tile id ${tileId} is beyond zoom ${MAX_ZOOM}`);
}

function compressionOf(code: number, field: string): Compression {
  const compression = compressions[code];
  if (compression === undefined) {
    throw new Error(`unsupported ${field} code ${code}`);
  }
  return compression;
}

export function readHeader(bytes: Uint8Array): PmtilesHeader {
  if (
    bytes.length < HEADER_BYTES ||
    Buffer.from(bytes.subarray(0, 7)).toString("latin1") !== "PMTiles"
  ) {
    throw new Error("not a PMTiles archive");
  }
  if (bytes[7] !== 3) {
    throw new Error(`unsupported PMTiles version ${bytes[7]}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u64 = (at: number): number => {
    const value = view.getBigUint64(at, true);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("PMTiles header field exceeds 2^53");
    }
    return Number(value);
  };
  return {
    rootOffset: u64(8),
    rootLength: u64(16),
    metadataOffset: u64(24),
    metadataLength: u64(32),
    leafOffset: u64(40),
    leafLength: u64(48),
    dataOffset: u64(56),
    dataLength: u64(64),
    internalCompression: compressionOf(bytes[97], "internal compression"),
    tileCompression: compressionOf(bytes[98], "tile compression"),
    tileType: bytes[99],
  };
}

export function readDirectory(bytes: Uint8Array): DirectoryEntry[] {
  let pos = 0;
  const varint = (): number => {
    let result = 0;
    let scale = 1;
    for (;;) {
      if (pos >= bytes.length) {
        throw new RangeError("Truncated PMTiles directory");
      }
      const byte = bytes[pos++];
      result += (byte & 0x7f) * scale;
      if (byte < 0x80) {
        return result;
      }
      scale *= 0x80;
    }
  };
  const count = varint();
  if (count > bytes.length) {
    throw new RangeError("Corrupt PMTiles directory");
  }
  const entries: DirectoryEntry[] = Array.from({ length: count }, () => ({
    tileId: 0,
    offset: 0,
    length: 0,
    runLength: 0,
  }));
  let tileId = 0;
  for (const entry of entries) {
    tileId += varint();
    entry.tileId = tileId;
  }
  for (const entry of entries) {
    entry.runLength = varint();
  }
  for (const entry of entries) {
    entry.length = varint();
  }
  entries.forEach((entry, i) => {
    const value = varint();
    entry.offset = value === 0 && i > 0 ? entries[i - 1].offset + entries[i - 1].length : value - 1;
  });
  return entries;
}

class PmtilesSource implements TileSource<PmtilesRef> {
  readonly path: string;
  readonly format: TileFormat;
  private readonly file: FileHandle;
  private readonly header: PmtilesHeader;

  constructor(path: string, file: FileHandle, header: PmtilesHeader, format: TileFormat) {
    this.path = path;
    this.file = file;
    this.header = header;
    this.format = format;
  }

  private async bytesAt(offset: number, length: number): Promise<Buffer> {
    const buffer = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await this.file.read(buffer, filled, length - filled, offset + filled);
      if (bytesRead === 0) {
        throw new Error(`unexpected end of file at byte ${offset + filled}`);
      }
      filled += bytesRead;
    }
    return buffer;
  }

  private fail(error: unknown): Error {
    const reason = error instanceof Error ? error.message : String(error);
    return new Error(`${this.path}: ${reason}`, { cause: error });
  }

  async list(): Promise<PmtilesRef[]> {
    try {
      const byOffset = new Map<number, PmtilesRef>();
      const walk = async (offset: number, length: number, depth: number): Promise<void> => {
        const bytes = decompress(
          await this.bytesAt(offset, length),
          this.header.internalCompression,
        );
        for (const entry of readDirectory(bytes)) {
          if (entry.runLength === 0) {
            if (depth >= MAX_LEAF_DEPTH) {
              throw new Error("leaf directories nest too deeply");
            }
            await walk(this.header.leafOffset + entry.offset, entry.length, depth + 1);
            continue;
          }
          let ref = byOffset.get(entry.offset);
          if (ref === undefined) {
            ref = { offset: entry.offset, size: entry.length, zooms: [] };
            byOffset.set(entry.offset, ref);
          }
          const last = entry.tileId + entry.runLength - 1;
          for (let z = tileZoom(entry.tileId); firstTileIdOfZoom(z) <= last; z++) {
            if (!ref.zooms.includes(z)) {
              ref.zooms.push(z);
            }
          }
        }
      };
      await walk(this.header.rootOffset, this.header.rootLength, 0);
      for (const ref of byOffset.values()) {
        ref.zooms.sort((a, b) => a - b);
      }
      return [...byOffset.values()].sort((a, b) => a.offset - b.offset);
    } catch (error) {
      throw this.fail(error);
    }
  }

  async *read(refs: readonly PmtilesRef[]): AsyncIterable<Uint8Array> {
    let i = 0;
    while (i < refs.length) {
      let j = i + 1;
      let end = refs[i].offset + refs[i].size;
      while (
        j < refs.length &&
        refs[j].offset === end &&
        end + refs[j].size - refs[i].offset <= MAX_READ_BYTES
      ) {
        end += refs[j].size;
        j++;
      }
      const start = refs[i].offset;
      const block = await this.bytesAt(this.header.dataOffset + start, end - start).catch(
        (error: unknown) => {
          throw this.fail(error);
        },
      );
      for (let k = i; k < j; k++) {
        const raw = block.subarray(refs[k].offset - start, refs[k].offset - start + refs[k].size);
        try {
          yield decompress(raw, this.header.tileCompression);
        } catch (error) {
          throw this.fail(error);
        }
      }
      i = j;
    }
  }

  async metadata(): Promise<Record<string, unknown>> {
    try {
      const { metadataOffset, metadataLength, internalCompression } = this.header;
      if (metadataLength === 0) {
        return {};
      }
      const bytes = decompress(
        await this.bytesAt(metadataOffset, metadataLength),
        internalCompression,
      );
      return JSON.parse(Buffer.from(bytes).toString("utf8")) as Record<string, unknown>;
    } catch (error) {
      throw this.fail(error);
    }
  }

  close(): Promise<void> {
    return this.file.close();
  }
}

export async function open(path: string): Promise<TileSource<PmtilesRef>> {
  let file: FileHandle | undefined;
  try {
    file = await openFile(path, "r");
    const { bytesRead, buffer } = await file.read(Buffer.alloc(HEADER_BYTES), 0, HEADER_BYTES, 0);
    const header = readHeader(buffer.subarray(0, bytesRead));
    const format = formats[header.tileType];
    if (format === undefined) {
      const name = tileTypes[header.tileType];
      throw new Error(
        `unsupported tile type ${name === undefined ? header.tileType : `${name} (${header.tileType})`}`,
      );
    }
    return new PmtilesSource(path, file, header, format);
  } catch (error) {
    await file?.close();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${path}: ${reason}`, { cause: error });
  }
}
