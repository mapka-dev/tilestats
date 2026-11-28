import { brotliCompressSync, gzipSync, zstdCompressSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { type Compression, decompress, isGzip } from "../decompress.ts";

const payload = new TextEncoder().encode("vector tile bytes ".repeat(50));

const compressors: Record<Compression, (bytes: Uint8Array) => Uint8Array> = {
  none: (bytes) => bytes,
  gzip: gzipSync,
  brotli: brotliCompressSync,
  zstd: zstdCompressSync,
};

describe("decompress", () => {
  test.each(["none", "gzip", "brotli", "zstd"] as const)("%s round trips", (compression) => {
    const out = decompress(compressors[compression](payload), compression);
    expect(Buffer.from(out).equals(Buffer.from(payload))).toBe(true);
  });

  test("isGzip checks the magic bytes", () => {
    expect(isGzip(gzipSync(payload))).toBe(true);
    expect(isGzip(payload)).toBe(false);
    expect(isGzip(new Uint8Array([0x1f]))).toBe(false);
  });
});
