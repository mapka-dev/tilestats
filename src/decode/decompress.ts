import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from "node:zlib";

export type Compression = "none" | "gzip" | "brotli" | "zstd";

export function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function decompress(bytes: Uint8Array, compression: Compression): Uint8Array {
  switch (compression) {
    case "none":
      return bytes;
    case "gzip":
      return gunzipSync(bytes);
    case "brotli":
      return brotliDecompressSync(bytes);
    case "zstd":
      return zstdDecompressSync(bytes);
  }
}
