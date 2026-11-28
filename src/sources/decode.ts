import type { TileFeature } from "./formats.ts";
import { readMbtiles } from "./mbtiles.ts";
import { readPmtiles } from "./pmtiles.ts";

export type { TileFeature } from "./formats.ts";

/** How many tiles of each zoom a stored tile stands for: one per address that uses it. */
export type ZoomWeights = readonly { zoom: number; tiles: number }[];

/** The features of one stored tile, decoded as they are iterated, and how many tiles of each zoom use it. */
export interface Tile {
  readonly zooms: ZoomWeights;
  readonly features: Iterable<TileFeature>;
}

/** Every stored tile of the archive at `path`, one at a time, decoded by the reader its extension names. */
export function decode(path: string): AsyncGenerator<Tile> {
  const extension = path.toLowerCase();
  if (extension.endsWith(".pmtiles")) {
    return readPmtiles(path);
  }
  if (extension.endsWith(".mbtiles")) {
    return readMbtiles(path);
  }
  throw new TypeError("unsupported archive: expected .pmtiles or .mbtiles");
}
