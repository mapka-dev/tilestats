import { extname } from "node:path";
import type { Tile } from "./formats.ts";
import { readMbtiles } from "./mbtiles.ts";
import { readPmtiles } from "./pmtiles.ts";

/** Every stored tile of the archive at `path`, one at a time, decoded by the reader its extension names. */
export function decode(path: string): AsyncIterable<Tile> | Iterable<Tile> {
  switch (extname(path).toLowerCase()) {
    case ".pmtiles":
      return readPmtiles(path);
    case ".mbtiles":
      return readMbtiles(path);
    default:
      throw new TypeError("unsupported archive: expected .pmtiles or .mbtiles");
  }
}
