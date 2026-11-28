import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { type Decoder, decodeMlt, decodeMvt, maxDecompressedBytes, type Tile } from "./formats.ts";

/** A stored tile and how many addresses of one zoom use it. A tile used at several zooms has a row for each. */
interface TileRow {
  data: Uint8Array;
  zoom: number;
  tiles: number;
}

/** A plain `tiles` table: every address has its own row. */
const tilesQuery = "SELECT tile_data AS data, zoom_level AS zoom, 1 AS tiles FROM tiles";

/** `map` addresses the deduplicated tiles in `images` (mbutil, Martin). */
const mapImagesQuery = `
  SELECT images.tile_data AS data, usage.zoom, usage.tiles
  FROM (SELECT tile_id, zoom_level AS zoom, count(*) AS tiles FROM map GROUP BY tile_id, zoom_level) AS usage
  JOIN images USING (tile_id)`;

/** `tiles_shallow` addresses the deduplicated tiles in `tiles_data` (Planetiler). */
const tilesShallowQuery = `
  SELECT tiles_data.tile_data AS data, usage.zoom, usage.tiles
  FROM (SELECT tile_data_id, zoom_level AS zoom, count(*) AS tiles FROM tiles_shallow GROUP BY tile_data_id, zoom_level) AS usage
  JOIN tiles_data USING (tile_data_id)`;

function queryOf(db: DatabaseSync): string {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
  if (tables.has("map") && tables.has("images")) {
    return mapImagesQuery;
  }
  if (tables.has("tiles_shallow") && tables.has("tiles_data")) {
    return tilesShallowQuery;
  }
  return tilesQuery;
}

/** The spec names MVT `pbf`; writers name MLT `mlt` (Martin) or by its media type (Planetiler). */
function decoderOf(db: DatabaseSync): Decoder {
  const format = db.prepare("SELECT value FROM metadata WHERE name = 'format'").get()?.value;
  switch (format) {
    case "pbf":
    case "mvt":
      return decodeMvt;
    case "mlt":
    case "application/vnd.maplibre-tile":
      return decodeMlt;
    default:
      throw new Error(`unsupported tile format ${String(format)}`);
  }
}

/** MBTiles does not record compression; a gzipped tile starts with the gzip magic, an uncompressed one cannot. */
function gunzip(bytes: Uint8Array): Uint8Array {
  return bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes, { maxOutputLength: maxDecompressedBytes }) : bytes;
}

/** Every stored tile, once for each zoom whose addresses use it. */
export function* readMbtiles(path: string): Generator<Tile> {
  using db = new DatabaseSync(path, { readOnly: true });
  const decode = decoderOf(db);
  const rows = db.prepare(queryOf(db)).iterate() as Iterable<TileRow>;
  for (const { data, zoom, tiles } of rows) {
    yield {
      zooms: [{ zoom, tiles }],
      features: decode(gunzip(data)),
    };
  }
}
