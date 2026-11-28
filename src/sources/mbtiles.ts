import { DatabaseSync, type StatementSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { type Decoder, decodeMlt, decodeMvt } from "./formats.ts";
import type { Tile, ZoomWeights } from "./decode.ts";

const decoders: Record<string, Decoder> = { pbf: decodeMvt, mlt: decodeMlt };

/**
 * `tiles`: one row per tile address. `map-images` and `tiles-shallow`: each stored tile once, and a table of the
 * addresses that use it.
 */
type Layout = "tiles" | "map-images" | "tiles-shallow";

/** Queries of a layout that stores each tile once. */
interface SharedQueries {
  /** Per stored tile and zoom, how many addresses use it, grouped by stored tile. */
  usage: string;
  /** The bytes of one stored tile. */
  data: string;
}

const sharedQueries: Record<Exclude<Layout, "tiles">, SharedQueries> = {
  "map-images": {
    usage: `SELECT tile_id AS id, zoom_level AS zoom, count(*) AS tiles FROM map
      GROUP BY tile_id, zoom_level ORDER BY tile_id, zoom_level`,
    data: "SELECT tile_data AS data FROM images WHERE tile_id = ?",
  },
  "tiles-shallow": {
    usage: `SELECT tile_data_id AS id, zoom_level AS zoom, count(*) AS tiles FROM tiles_shallow
      GROUP BY tile_data_id, zoom_level ORDER BY tile_data_id, zoom_level`,
    data: "SELECT tile_data AS data FROM tiles_data WHERE tile_data_id = ?",
  },
};

interface AddressRow {
  zoom: number;
  data: Uint8Array;
}

interface UsageRow {
  id: number | string;
  zoom: number;
  tiles: number;
}

function gunzip(bytes: Uint8Array): Uint8Array {
  return bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
}

function layoutOf(db: DatabaseSync): Layout {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
  if (tables.has("map") && tables.has("images")) {
    return "map-images";
  }
  if (tables.has("tiles_shallow") && tables.has("tiles_data")) {
    return "tiles-shallow";
  }
  return "tiles";
}

function decoderOf(db: DatabaseSync): Decoder {
  const format = String(db.prepare("SELECT value FROM metadata WHERE name = 'format'").get()?.value);
  const decode = decoders[format];
  if (!decode) {
    throw new Error(`unsupported tile format ${format}`);
  }
  return decode;
}

function* rowTiles(db: DatabaseSync, decode: Decoder): Generator<Tile> {
  const rows = db.prepare("SELECT zoom_level AS zoom, tile_data AS data FROM tiles").iterate();
  for (const { zoom, data } of rows as Iterable<AddressRow>) {
    yield { zooms: [{ zoom, tiles: 1 }], features: decode(gunzip(data)) };
  }
}

function storedTile(read: StatementSync, id: UsageRow["id"], decode: Decoder, zooms: ZoomWeights): Tile {
  const data = read.get(id)?.data as Uint8Array;
  return { zooms, features: decode(gunzip(data)) };
}

/** Streams the usage rows, which come grouped by stored tile, and reads each stored tile once. */
function* sharedTiles(db: DatabaseSync, decode: Decoder, { usage, data }: SharedQueries): Generator<Tile> {
  const read = db.prepare(data);
  let id: UsageRow["id"] = 0;
  let zooms: { zoom: number; tiles: number }[] = [];
  for (const row of db.prepare(usage).iterate() as Iterable<UsageRow>) {
    if (zooms.length > 0 && row.id !== id) {
      yield storedTile(read, id, decode, zooms);
      zooms = [];
    }
    id = row.id;
    zooms.push({ zoom: row.zoom, tiles: row.tiles });
  }
  if (zooms.length > 0) {
    yield storedTile(read, id, decode, zooms);
  }
}

/** Every stored tile, with the addresses of each zoom that use it. */
export async function* readMbtiles(path: string): AsyncGenerator<Tile> {
  using db = new DatabaseSync(path, { readOnly: true });
  const decode = decoderOf(db);
  const layout = layoutOf(db);
  if (layout === "tiles") {
    yield* rowTiles(db, decode);
  } else {
    yield* sharedTiles(db, decode, sharedQueries[layout]);
  }
}
