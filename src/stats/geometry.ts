export type SimpleGeometry = "Point" | "LineString" | "Polygon";

export function simpleGeometry(type: unknown): SimpleGeometry | null {
  switch (type) {
    case null:
      return null;
    case "Point":
    case "MultiPoint":
      return "Point";
    case "LineString":
    case "MultiLineString":
      return "LineString";
    case "Polygon":
    case "MultiPolygon":
      return "Polygon";
    default:
      throw new TypeError(`Unsupported geometry type ${String(type)}`);
  }
}
