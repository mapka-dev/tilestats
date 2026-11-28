import type { TileFormat } from "../decode/tile.ts";

export interface TileRef {
  readonly zooms: number[];
  readonly size: number;
}

export interface TileSource<Ref extends TileRef = TileRef> {
  readonly path: string;
  readonly format: TileFormat;
  /** Every stored tile once, its zooms grouped, in read order. */
  list(): Promise<Ref[]>;
  /** Decompressed bytes, in refs order. */
  read(refs: readonly Ref[]): AsyncIterable<Uint8Array>;
  metadata(): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

export type SourceKind = "pmtiles" | "mbtiles";

export async function openSource(kind: SourceKind, path: string): Promise<TileSource> {
  switch (kind) {
    case "pmtiles":
      return (await import("./pmtiles.ts")).open(path);
    case "mbtiles":
      throw new Error(`${path}: reading mbtiles archives is not implemented yet`);
  }
}
