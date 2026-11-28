import { decodeTile } from "../../vendor/mlt.js";
import type { AttributeStats } from "../stats/attribute.ts";
import type { SimpleGeometry } from "../stats/geometry.ts";
import type { Stats } from "../stats/stats.ts";
import { normalize } from "../stats/value.ts";

// Indexed by the MLT geometry type: point, line, polygon, then their multi variants.
const geometries: SimpleGeometry[] = ["Point", "LineString", "Polygon", "Point", "LineString", "Polygon"];

export function addMltTile(stats: Stats, bytes: Uint8Array, zooms: readonly number[] | null): void {
  const maxStringLength = stats.limits.maxStringLength;
  for (const table of decodeTile(bytes)) {
    const count = table.numFeatures;
    if (count === 0) {
      continue;
    }
    const layer = stats.layer(table.name);
    const vectors = table.propertyVectors;
    const attributes: (AttributeStats | undefined | null)[] = new Array(vectors.length).fill(null);
    const geometry = table.geometryVector;

    for (let i = 0; i < count; i++) {
      layer.addFeature(geometries[geometry.geometryType(i)] ?? null, zooms);
      for (let v = 0; v < vectors.length; v++) {
        const raw: unknown = vectors[v].getValue(i);
        if (raw === null || raw === undefined || (typeof raw === "number" && !Number.isFinite(raw))) {
          continue;
        }
        const value = normalize(raw, maxStringLength);
        if (value === undefined) {
          continue;
        }
        let attribute = attributes[v];
        if (attribute === null) {
          attribute = layer.attribute(vectors[v].name);
          attributes[v] = attribute;
        }
        attribute?.add(value, zooms);
      }
    }
  }
}
