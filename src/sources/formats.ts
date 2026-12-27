import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { decodeTile } from "../../vendor/mlt.js";

/** The most a tile or directory may take decompressed: real ones are far smaller, a decompression bomb is not. */
export const maxDecompressedBytes = 64 * 1024 * 1024;

export type GeometryType = "Point" | "MultiPoint" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon";

/** A feature decoded from a tile. Its property values are untyped until the stats normalize them. */
export interface TileFeature {
  layer: string;
  geometry: GeometryType | null;
  properties: Record<string, unknown>;
}

/** How many tiles of one zoom use a stored tile. */
export interface ZoomWeight {
  zoom: number;
  tiles: number;
}

/** The features of one stored tile, decoded as they are iterated, and the tiles that use it. */
export interface Tile {
  readonly zooms: readonly ZoomWeight[];
  readonly features: Iterable<TileFeature>;
}

export type Decoder = (bytes: Uint8Array) => Iterable<TileFeature>;

// Indexed by the MVT geometry type.
const mvtGeometries = [null, "Point", "LineString", "Polygon"] as const;

// Indexed by the MLT geometry type.
const mltGeometries = ["Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon"] as const;

/** Geometry is never loaded: only its type is read. */
export function* decodeMvt(bytes: Uint8Array): Generator<TileFeature> {
  const tile = new VectorTile(new PbfReader(bytes));
  for (const layer of Object.values(tile.layers)) {
    for (let i = 0; i < layer.length; i++) {
      const { type, properties } = layer.feature(i);
      yield {
        layer: layer.name,
        geometry: mvtGeometries[type],
        properties,
      };
    }
  }
}

/**
 * MLT is columnar: a table is a layer, each property is a column with a value per feature, null where the feature has
 * none. Nulls are left out, as MVT leaves out a missing property. Shared-dictionary children are already their own
 * columns (`name:` + `en` is `name:en`).
 */
export function* decodeMlt(bytes: Uint8Array): Generator<TileFeature> {
  for (const { name, numFeatures, geometryVector, propertyVectors } of decodeTile(bytes)) {
    for (let i = 0; i < numFeatures; i++) {
      const properties: Record<string, unknown> = {};
      for (const column of propertyVectors) {
        const value = column.getValue(i);
        if (value !== null) {
          properties[column.name] = value;
        }
      }
      yield {
        layer: name,
        geometry: mltGeometries[geometryVector.geometryType(i)] ?? null,
        properties,
      };
    }
  }
}
