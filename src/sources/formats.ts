import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { decodeTile } from "../../vendor/mlt.js";
import type { GeometryType } from "../tilestats.ts";

/** A feature decoded from a tile. Its property values are untyped until the stats normalize them. */
export interface TileFeature {
  layer: string;
  geometry: GeometryType | null;
  properties: Record<string, unknown>;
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
      const feature = layer.feature(i);
      yield { 
        layer: layer.name, 
        geometry: mvtGeometries[feature.type], 
        properties: feature.properties 
      };
    }
  }
}

/**
 * MLT is columnar: a table is a layer, each property is a column with a value per feature, null where the feature has
 * none. Shared-dictionary children are already their own columns (`name:` + `en` is `name:en`). Nulls, and the nested
 * values of map columns, are absent to the stats.
 */
export function* decodeMlt(bytes: Uint8Array): Generator<TileFeature> {
  for (const { name, numFeatures, geometryVector, propertyVectors } of decodeTile(bytes)) {
    for (let i = 0; i < numFeatures; i++) {
      yield {
        layer: name,
        geometry: mltGeometries[geometryVector.geometryType(i)] ?? null,
        properties: Object.fromEntries(propertyVectors.map((column) => [column.name, column.getValue(i)])),
      };
    }
  }
}
