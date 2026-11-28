import { DatabaseSync, type StatementSync } from "node:sqlite";
import { decompress, isGzip } from "../decode/decompress.ts";
import type { TileFormat } from "../decode/tile.ts";
import type { TileRef, TileSource } from "./source.ts";

export type MbtilesRef = TileRef & { rowid: number };

const formats: Record<string, TileFormat> = { pbf: "mvt", mlt: "mlt" };

type Layout = "map-images" | "tiles-shallow" | "tiles";

const listSql: Record<Layout, string> = {
  "map-images": `SELECT DISTINCT images.rowid AS rowid, length(images.tile_data) AS size,
      map.zoom_level AS zoom
    FROM map JOIN images USING (tile_id) ORDER BY images.rowid, map.zoom_level`,
  "tiles-shallow": `SELECT DISTINCT tiles_data.tile_data_id AS rowid, length(tiles_data.tile_data) AS size,
      tiles_shallow.zoom_level AS zoom
    FROM tiles_shallow JOIN tiles_data USING (tile_data_id)
    ORDER BY tiles_data.tile_data_id, tiles_shallow.zoom_level`,
  tiles: "SELECT rowid, length(tile_data) AS size, zoom_level AS zoom FROM tiles ORDER BY rowid",
};

const readSql: Record<Layout, string> = {
  "map-images": "SELECT tile_data FROM images WHERE rowid = ?",
  "tiles-shallow": "SELECT tile_data FROM tiles_data WHERE tile_data_id = ?",
  tiles: "SELECT tile_data FROM tiles WHERE rowid = ?",
};

interface Row {
  rowid: number;
  size: number;
  zoom: number;
}

class MbtilesSource implements TileSource<MbtilesRef> {
  readonly path: string;
  readonly format: TileFormat;
  private readonly db: DatabaseSync;
  private readonly rows: Record<string, unknown>;
  private readonly layout: Layout;
  private closed = false;
  private readonly tile: StatementSync;

  constructor(
    path: string,
    format: TileFormat,
    db: DatabaseSync,
    rows: Record<string, unknown>,
    layout: Layout,
  ) {
    this.path = path;
    this.format = format;
    this.db = db;
    this.rows = rows;
    this.layout = layout;
    this.tile = db.prepare(readSql[layout]);
  }

  private fail(error: unknown): Error {
    const reason = error instanceof Error ? error.message : String(error);
    return new Error(`${this.path}: ${reason}`, { cause: error });
  }

  async list(): Promise<MbtilesRef[]> {
    try {
      const rows = this.db
        .prepare(listSql[this.layout])
        .all() as unknown as Row[];
      const refs: MbtilesRef[] = [];
      for (const { rowid, size, zoom } of rows) {
        const last = refs.at(-1);
        if (last?.rowid === rowid) {
          if (!last.zooms.includes(zoom)) {
            last.zooms.push(zoom);
          }
        } else {
          refs.push({ rowid, size, zooms: [zoom] });
        }
      }
      for (const ref of refs) {
        ref.zooms.sort((a, b) => a - b);
      }
      return refs;
    } catch (error) {
      throw this.fail(error);
    }
  }

  async *read(refs: readonly MbtilesRef[]): AsyncIterable<Uint8Array> {
    for (const { rowid } of refs) {
      try {
        const row = this.tile.get(rowid) as { tile_data: Uint8Array } | undefined;
        if (row === undefined) {
          throw new Error(`no tile at rowid ${rowid}`);
        }
        yield isGzip(row.tile_data) ? decompress(row.tile_data, "gzip") : row.tile_data;
      } catch (error) {
        throw this.fail(error);
      }
    }
  }

  async metadata(): Promise<Record<string, unknown>> {
    const { json, ...rest } = this.rows;
    if (typeof json !== "string") {
      return { ...rest };
    }
    try {
      return { ...rest, ...(JSON.parse(json) as Record<string, unknown>) };
    } catch (error) {
      throw this.fail(error);
    }
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

export async function open(path: string): Promise<TileSource<MbtilesRef>> {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const types = new Map(
      (
        db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view')").all() as {
          name: string;
          type: string;
        }[]
      ).map((row) => [row.name, row.type]),
    );
    const isTable = (name: string) => types.get(name) === "table";
    const tables = new Set(types.keys());
    if (!tables.has("metadata")) {
      throw new Error("not an MBTiles archive: no metadata table");
    }
    const rows: Record<string, unknown> = {};
    for (const { name, value } of db.prepare("SELECT name, value FROM metadata").all() as {
      name: string;
      value: unknown;
    }[]) {
      rows[name] = value;
    }
    if (typeof rows.format !== "string") {
      throw new Error("not an MBTiles archive: no format row in metadata");
    }
    const format = formats[rows.format];
    if (format === undefined) {
      throw new Error(`unsupported tile format ${rows.format}`);
    }
    let layout: Layout;
    if (isTable("map") && isTable("images")) {
      layout = "map-images";
    } else if (isTable("tiles_shallow") && isTable("tiles_data")) {
      layout = "tiles-shallow";
    } else if (isTable("tiles")) {
      layout = "tiles";
    } else if (types.get("tiles") === "view") {
      throw new Error(
        "unsupported MBTiles layout: tiles is a view without map/images or tiles_shallow/tiles_data",
      );
    } else {
      throw new Error("not an MBTiles archive: no tiles table");
    }
    return new MbtilesSource(path, format, db, rows, layout);
  } catch (error) {
    db?.close();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${path}: ${reason}`, { cause: error });
  }
}
