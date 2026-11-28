import type { z } from "zod";
import type {
  CountsSchema,
  VectorStatsAttributeSchema,
  VectorStatsLayerSchema,
  VectorStatsSchema,
} from "./stats/schema.ts";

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

export type Counts = z.infer<typeof CountsSchema>;

export type VectorStatsAttribute = z.infer<typeof VectorStatsAttributeSchema>;

export type VectorStatsLayer = z.infer<typeof VectorStatsLayerSchema>;

export type VectorStats = z.infer<typeof VectorStatsSchema>;

export interface Feature {
  layer: string;
  geometry: GeometryType | null;
  properties: Record<string, Value>;
}

export type Input = string | URL | Iterable<Feature> | AsyncIterable<Feature>;

export interface Sample {
  fullMaxZoom: number;
  perZoom: number;
}

export interface Options {
  threads?: number;
  sample?: false | Sample;
  limits?: Partial<Limits>;
  signal?: AbortSignal;
  onProgress?: (progress: { done: number; total?: number }) => void;
}
