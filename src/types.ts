import type { SimpleGeometry } from "./stats/geometry.ts";

export type GeometryType = "Point" | "MultiPoint" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon";

export type Nested = string | number | bigint | boolean | null | Nested[] | { [key: string]: Nested };

export type Value = string | number | boolean | bigint | null | undefined | Nested[] | { [key: string]: Nested };

export type ValueType = "string" | "number" | "bigint" | "boolean" | "json";

export interface Limits {
  maxAttributes: number;
  maxDistinct: number;
  maxTop: number;
  maxExamples: number;
  maxStringLength: number;
}

/** What `JSON.rawJSON` returns: text that `JSON.stringify` writes unquoted. */
export type RawInteger = { readonly rawJSON: string };

export type OutputValue = string | number | boolean | RawInteger;

export type Counts = number | Record<string, number>;

export interface VectorStatsAttribute {
  attribute: string;
  present: Counts;
  types: Partial<Record<ValueType, number>>;
  distinct: number;
  exact: boolean;
  top?: [OutputValue, number][];
  examples?: OutputValue[];
  min?: number | RawInteger;
  max?: number | RawInteger;
  integer?: boolean;
}

export interface VectorStatsLayer {
  layer: string;
  count: Counts;
  geometry: Partial<Record<SimpleGeometry, number>>;
  attributes: VectorStatsAttribute[];
}

export interface VectorStats {
  version: 1;
  layers: VectorStatsLayer[];
}
