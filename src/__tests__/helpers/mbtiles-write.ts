import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import type { FixtureTile } from "./pmtiles-write.ts";

export interface MbtilesWriteOptions {
  format: string;
  layout: "tiles" | "map-images" | "tiles-shallow" | "tiles-view";
  gzip: boolean;
  /** Extra metadata rows, written after `format`. */
  metadata?: Record<string, string>;
  /** Leave out the metadata table entirely. */
  noMetadataTable?: boolean;
}

/** Writes an MBTiles file; identical tile bytes share one image in the map-images layout. */
export function writeMbtiles(
  path: string,
  tiles: readonly FixtureTile[],
  options: MbtilesWriteOptions,
): void {
  const db = new DatabaseSync(path);
  try {
    if (!options.noMetadataTable) {
      db.exec("CREATE TABLE metadata (name TEXT, value TEXT)");
      const insert = db.prepare("INSERT INTO metadata VALUES (?, ?)");
      insert.run("format", options.format);
      for (const [name, value] of Object.entries(options.metadata ?? {})) {
        insert.run(name, value);
      }
    }
    const stored = (data: Uint8Array) => (options.gzip ? gzipSync(data) : data);
    const row = (tile: FixtureTile) => 2 ** tile.z - 1 - tile.y;
    if (options.layout === "tiles") {
      db.exec(
        "CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)",
      );
      const insert = db.prepare("INSERT INTO tiles VALUES (?, ?, ?, ?)");
      for (const tile of tiles) {
        insert.run(tile.z, tile.x, row(tile), stored(tile.data));
      }
    } else if (options.layout === "tiles-shallow") {
      db.exec(`
        CREATE TABLE tiles_data (tile_data_id INTEGER PRIMARY KEY, tile_data BLOB);
        CREATE TABLE tiles_shallow (zoom_level INTEGER NOT NULL, tile_column INTEGER NOT NULL,
          tile_row INTEGER NOT NULL, tile_data_id INTEGER,
          PRIMARY KEY (zoom_level, tile_column, tile_row)) WITHOUT ROWID;
        CREATE VIEW tiles AS SELECT tiles_shallow.zoom_level AS zoom_level,
          tiles_shallow.tile_column AS tile_column, tiles_shallow.tile_row AS tile_row,
          tiles_data.tile_data AS tile_data
          FROM tiles_shallow JOIN tiles_data ON tiles_data.tile_data_id = tiles_shallow.tile_data_id;
      `);
      const insertShallow = db.prepare("INSERT INTO tiles_shallow VALUES (?, ?, ?, ?)");
      const insertData = db.prepare("INSERT INTO tiles_data VALUES (?, ?)");
      const ids = new Map<string, number>();
      for (const tile of tiles) {
        const key = createHash("md5").update(tile.data).digest("hex");
        let id = ids.get(key);
        if (id === undefined) {
          id = ids.size + 1;
          ids.set(key, id);
          insertData.run(id, stored(tile.data));
        }
        insertShallow.run(tile.z, tile.x, row(tile), id);
      }
    } else if (options.layout === "tiles-view") {
      db.exec(`
        CREATE TABLE other (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);
        CREATE VIEW tiles AS SELECT * FROM other;
      `);
    } else {
      db.exec(`
        CREATE TABLE map (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_id TEXT);
        CREATE TABLE images (tile_data BLOB, tile_id TEXT);
        CREATE VIEW tiles AS SELECT map.zoom_level AS zoom_level, map.tile_column AS tile_column,
          map.tile_row AS tile_row, images.tile_data AS tile_data
          FROM map JOIN images ON images.tile_id = map.tile_id;
      `);
      const insertMap = db.prepare("INSERT INTO map VALUES (?, ?, ?, ?)");
      const insertImage = db.prepare("INSERT INTO images VALUES (?, ?)");
      const seen = new Set<string>();
      for (const tile of tiles) {
        const id = createHash("md5").update(tile.data).digest("hex");
        if (!seen.has(id)) {
          seen.add(id);
          insertImage.run(stored(tile.data), id);
        }
        insertMap.run(tile.z, tile.x, row(tile), id);
      }
    }
  } finally {
    db.close();
  }
}
