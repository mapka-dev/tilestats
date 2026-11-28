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
