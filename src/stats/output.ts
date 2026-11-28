import type {
  OutputValue,
  RawInteger,
  VectorStats,
  VectorStatsAttribute,
  VectorStatsLayer,
} from "../types.ts";
import type { AttributeStats } from "./attribute.ts";
import type { LayerStats } from "./layer.ts";
import type { Stats } from "./stats.ts";
import type { Val } from "./value.ts";

function outputValue(val: Val): OutputValue {
  if (val.type === "bigint") {
    return JSON.rawJSON((val.value as bigint).toString());
  }
  return val.value as OutputValue;
}

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toAttribute(attribute: string, stats: AttributeStats): VectorStatsAttribute {
  const types = {} as VectorStatsAttribute["types"];
  for (const type of ["string", "number", "bigint", "boolean", "json"] as const) {
    const n = stats.types.get(type);
    if (n !== undefined) {
      types[type] = n;
    }
  }
  const out: VectorStatsAttribute = {
    attribute,
    present: stats.present.toJSON(),
    types,
    distinct: stats.distinct(),
    exact: stats.exact,
  };
  if (stats.exact) {
    out.top = stats.top().map(([val, count]) => [outputValue(val), count]);
  } else {
    out.examples = stats.examples().map(outputValue);
  }
  if (stats.min !== undefined && stats.max !== undefined) {
    out.min = outputValue(stats.min) as number | RawInteger;
    out.max = outputValue(stats.max) as number | RawInteger;
    out.integer = stats.integer;
  }
  return out;
}

function toLayer(layer: string, stats: LayerStats): VectorStatsLayer {
  const geometry: VectorStatsLayer["geometry"] = {};
  for (const type of ["Point", "LineString", "Polygon"] as const) {
    const n = stats.geometry.get(type);
    if (n !== undefined) {
      geometry[type] = n;
    }
  }
  return {
    layer,
    count: stats.count.toJSON(),
    geometry,
    attributes: [...stats.attributes]
      .sort(([a], [b]) => compareNames(a, b))
      .map(([name, attribute]) => toAttribute(name, attribute)),
  };
}

export function toVectorStats(stats: Stats): VectorStats {
  return {
    version: 1,
    layers: [...stats.layerEntries()]
      .sort(([a], [b]) => compareNames(a, b))
      .map(([name, layer]) => toLayer(name, layer)),
  };
}
