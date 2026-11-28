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

function bound(val: Val): number | RawInteger {
  if (typeof val.value === "bigint") {
    return JSON.rawJSON(val.value.toString());
  }
  if (typeof val.value === "number") {
    return val.value;
  }
  throw new TypeError(`A ${val.type} is not a bound`);
}

function toValues(stats: AttributeStats): VectorStatsAttribute["values"] {
  const distinct = stats.distinct();
  if (stats.exact) {
    return { exact: true, distinct, top: stats.top().map(([val, count]) => [outputValue(val), count]) };
  }
  return { exact: false, distinct, examples: stats.examples().map(outputValue) };
}

function toAttribute(attribute: string, stats: AttributeStats): VectorStatsAttribute {
  const types: VectorStatsAttribute["types"] = {};
  for (const type of ["string", "number", "bigint", "boolean", "json"] as const) {
    const n = stats.types.get(type);
    if (n !== undefined) {
      types[type] = n;
    }
  }
  const present = stats.present.toJSON();
  const values = toValues(stats);
  const range =
    stats.min !== undefined && stats.max !== undefined
      ? { min: bound(stats.min), max: bound(stats.max), integer: stats.integer }
      : undefined;
  const kinds = new Set(Object.keys(types).map((type) => (type === "bigint" ? "number" : type)));
  const [kind] = kinds;
  if (kinds.size !== 1) {
    return { attribute, present, type: "mixed", types, ...range, values };
  }
  if (kind === "number") {
    if (range === undefined) {
      throw new Error(`The number attribute ${attribute} has no range`);
    }
    return { attribute, present, type: "number", types, ...range, values };
  }
  if (kind === "string" || kind === "boolean" || kind === "json") {
    return { attribute, present, type: kind, types, values };
  }
  throw new Error(`Unknown value type ${kind}`);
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
