import type { Stats } from "../stats/stats.ts";

export type TileFormat = "mvt" | "mlt";
export type TileDecoder = (stats: Stats, bytes: Uint8Array, zooms: readonly number[] | null) => void;

export async function tileDecoder(format: TileFormat): Promise<TileDecoder> {
  switch (format) {
    case "mvt":
      return (await import("./mvt.ts")).addMvtTile;
    case "mlt":
      throw new Error("MLT decoding is not implemented");
  }
}
