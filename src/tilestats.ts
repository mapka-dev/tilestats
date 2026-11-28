import { HyperLogLog } from "distillate/hll";
import { z } from "zod";
import {
  type AttributeBody,
  type CountMode,
  type CountsJSON,
  type GeometryCounts,
  type Limits,
  type Options,
  OptionsSchema,
  type OutputValue,
  type RawInteger,
  type TypeCounts,
  type VectorStats,
  type VectorStatsLayer,
} from "./schema.ts";
import { decode } from "./sources/decode.ts";
import type { GeometryType, TileFeature, ZoomWeight } from "./sources/formats.ts";

export type { GeometryType } from "./sources/formats.ts";

/** null and undefined are absent, as are NaN and the infinities. */
export type Value = string | number | boolean | bigint | null | undefined;

/** A feature as a caller gives it. */
export interface Feature extends TileFeature {
  properties: Record<string, Value>;
}

export type FeatureInput = Iterable<Feature> | AsyncIterable<Feature>;

// Values

/** A present attribute value: strings truncated, bigints only outside the safe integer range. */
type Scalar = string | number | bigint | boolean;
type Numeric = number | bigint;

const minSafe = BigInt(Number.MIN_SAFE_INTEGER);
const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);

function truncate(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const last = text.charCodeAt(max - 1);
  // A cut between the halves of a surrogate pair would leave a lone high surrogate.
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** null for an absent value: undefined, null, NaN, the infinities, and anything that is not a scalar. */
function normalize(raw: unknown, maxStringLength: number): Scalar | null {
  switch (typeof raw) {
    case "string":
      return truncate(raw, maxStringLength);
    case "number":
      return Number.isFinite(raw) ? raw : null;
    case "bigint":
      return raw >= minSafe && raw <= maxSafe ? Number(raw) : raw;
    case "boolean":
      return raw;
    default:
      return null;
  }
}

function typeOf(value: Scalar): keyof TypeCounts {
  switch (typeof value) {
    case "string":
      return "string";
    case "number":
      return "number";
    case "bigint":
      return "bigint";
    default:
      return "boolean";
  }
}

/** Booleans, then numbers and bigints together, then strings. */
function rank(value: Scalar): number {
  switch (typeof value) {
    case "boolean":
      return 0;
    case "string":
      return 2;
    default:
      return 1;
  }
}

/** Booleans, then numbers and bigints together numerically, then strings by code unit. */
function compareValues(a: Scalar, b: Scalar): number {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) {
    return byRank;
  }
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  // A number and a bigint can compare equal (2^60 as a float); the number comes first.
  return typeof a === typeof b ? 0 : typeof a === "number" ? -1 : 1;
}

/** The HyperLogLog input, as SPEC.md fixes it: a type letter keeps `"1"`, `1` and `true` apart. */
function sketchKey(value: Scalar): string {
  switch (typeof value) {
    case "string":
      return `s${value}`;
    case "number":
      return `n${value}`;
    case "bigint":
      return `i${value}`;
    default:
      return value ? "b1" : "b0";
  }
}

/** A bigint as integer text that `JSON.stringify` writes unquoted. */
function outputValue<T>(value: T | bigint): T | RawInteger {
  return typeof value === "bigint" ? JSON.rawJSON(value.toString()) : value;
}

// Statistics, updated in place one feature at a time

/** Where a feature is seen: how many tiles of each zoom, and their sum. */
interface Seen {
  zooms: readonly ZoomWeight[];
  weight: number;
}

interface Layer {
  /** Indexed by zoom. */
  count: number[];
  geometry: GeometryCounts;
  attributes: Map<string, Attribute>;
}

interface Attribute {
  present: number[];
  types: TypeCounts;
  range: { min: Numeric; max: Numeric; integer: boolean } | null;
  /** Every value counted while there are at most `maxDistinct`, then estimated. */
  values: Exact | Estimated;
}

interface Exact {
  exact: true;
  counts: Map<Scalar, number>;
}

/** A sketch of the distinct values, and the smallest of them. */
interface Estimated {
  exact: false;
  sketch: HyperLogLog;
  examples: Scalar[];
}

const simpleGeometry: Record<GeometryType, keyof GeometryCounts> = {
  Point: "Point",
  MultiPoint: "Point",
  LineString: "LineString",
  MultiLineString: "LineString",
  Polygon: "Polygon",
  MultiPolygon: "Polygon",
};

function seen(zooms: readonly ZoomWeight[]): Seen {
  return { zooms, weight: zooms.reduce((sum, { tiles }) => sum + tiles, 0) };
}

function addCounts(counts: number[], zooms: readonly ZoomWeight[]): void {
  for (const { zoom, tiles } of zooms) {
    counts[zoom] = (counts[zoom] ?? 0) + tiles;
  }
}

/** Inserts `value` into the sorted `examples`, keeping only the `max` smallest. */
function keepExample(examples: Scalar[], value: Scalar, max: number): void {
  if (examples.length >= max && compareValues(value, examples[examples.length - 1]) >= 0) {
    return;
  }
  let low = 0;
  let high = examples.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (compareValues(examples[mid], value) < 0) {
      low = mid + 1;
    }
    else {
      high = mid;
    }
  }
  if (low < examples.length && compareValues(examples[low], value) === 0) {
    return;
  }
  examples.splice(low, 0, value);
  if (examples.length > max) {
    examples.pop();
  }
}

/**
 * The attribute `name` of `layer`. A layer keeps the `maxAttributes` smallest names: at the limit a smaller name takes
 * the place of the largest, and a larger one gets null.
 */
function attributeOf(layer: Layer, name: string, limits: Limits): Attribute | null {
  const existing = layer.attributes.get(name);
  if (existing) {
    return existing;
  }
  if (layer.attributes.size >= limits.maxAttributes) {
    const largest = layer.attributes.keys().reduce((a, b) => (a > b ? a : b));
    if (name > largest) {
      return null;
    }
    layer.attributes.delete(largest);
  }
  const created: Attribute = {
    present: [],
    types: { string: 0, number: 0, bigint: 0, boolean: 0 },
    range: null,
    values: { exact: true, counts: new Map() },
  };
  layer.attributes.set(name, created);
  return created;
}

function addRange(attribute: Attribute, value: Numeric): void {
  const integer = typeof value === "bigint" || Number.isInteger(value);
  const { range } = attribute;
  if (!range) {
    attribute.range = { min: value, max: value, integer };
    return;
  }
  if (value < range.min) {
    range.min = value;
  }
  if (value > range.max) {
    range.max = value;
  }
  range.integer &&= integer;
}

function addEstimated(values: Estimated, value: Scalar, limits: Limits): void {
  values.sketch.add(sketchKey(value));
  keepExample(values.examples, value, limits.maxExamples);
}

function estimate(counts: Map<Scalar, number>, limits: Limits): Estimated {
  const values: Estimated = { exact: false, sketch: new HyperLogLog({ p: 12 }), examples: [] };
  for (const value of counts.keys()) {
    addEstimated(values, value, limits);
  }
  return values;
}

function addValue(attribute: Attribute, value: Scalar, at: Seen, limits: Limits): void {
  addCounts(attribute.present, at.zooms);
  attribute.types[typeOf(value)] += at.weight;
  if (typeof value === "number" || typeof value === "bigint") {
    addRange(attribute, value);
  }

  const { values } = attribute;
  if (!values.exact) {
    addEstimated(values, value, limits);
    return;
  }
  values.counts.set(value, (values.counts.get(value) ?? 0) + at.weight);
  if (values.counts.size > limits.maxDistinct) {
    attribute.values = estimate(values.counts, limits);
  }
}

function addFeature(layers: Map<string, Layer>, feature: TileFeature, at: Seen, limits: Limits): void {
  let layer = layers.get(feature.layer);
  if (!layer) {
    layer = { count: [], geometry: { Point: 0, LineString: 0, Polygon: 0 }, attributes: new Map() };
    layers.set(feature.layer, layer);
  }
  addCounts(layer.count, at.zooms);
  if (feature.geometry) {
    layer.geometry[simpleGeometry[feature.geometry]] += at.weight;
  }
  for (const name in feature.properties) {
    const value = normalize(feature.properties[name], limits.maxStringLength);
    if (value === null) {
      continue;
    }
    const attribute = attributeOf(layer, name, limits);
    if (attribute) {
      addValue(attribute, value, at, limits);
    }
  }
}

// Output

function toValues({ values }: Attribute, limits: Limits): AttributeBody["values"] {
  if (values.exact) {
    const top = values.counts
      .entries()
      .toArray()
      .sort(([a, countA], [b, countB]) => countB - countA || compareValues(a, b))
      .slice(0, limits.maxTop)
      .map(([value, count]): [OutputValue, number] => [outputValue(value), count]);
    return { exact: true, distinct: values.counts.size, top };
  }
  const distinct = Math.max(values.sketch.count(), limits.maxDistinct + 1);
  return { exact: false, distinct, examples: values.examples.map(outputValue) };
}

/** The kind of an attribute: numeric with a range, a single other kind, or mixed. */
function toBody(attribute: Attribute, limits: Limits): AttributeBody {
  const { types, range } = attribute;
  const values = toValues(attribute, limits);
  const others = (["string", "boolean"] as const).filter(type => types[type] > 0);
  if (!range) {
    return { type: others.length === 1 ? others[0] : "mixed", types, values };
  }
  const min = outputValue(range.min);
  const max = outputValue(range.max);
  if (others.length === 0) {
    return { type: range.integer ? "integer" : "number", types, min, max, values };
  }
  return { type: "mixed-numeric", types, min, max, integer: range.integer, values };
}

function toLayers<M extends CountMode>(
  layers: Map<string, Layer>,
  countsOf: (counts: number[]) => CountsJSON[M],
  limits: Limits,
): VectorStatsLayer<M>[] {
  return layers
    .entries()
    .toArray()
    .sort(([a], [b]) => compareValues(a, b))
    .map(([name, layer]) => ({
      layer: name,
      count: countsOf(layer.count),
      geometry: layer.geometry,
      attributes: layer.attributes
        .entries()
        .toArray()
        .sort(([a], [b]) => compareValues(a, b))
        .map(([attribute, stats]) => ({ attribute, present: countsOf(stats.present), ...toBody(stats, limits) })),
    }));
}

/** The indices of a sparse array enumerate in ascending order. */
function byZoom(counts: number[]): Record<string, number> {
  return Object.fromEntries(Object.entries(counts));
}

function total(counts: number[]): number {
  return counts.reduce((sum, count) => sum + count, 0);
}

const oneRow = seen([{ zoom: 0, tiles: 1 }]);

/** The vectorstats of the archive at `path`, or of a stream of features. */
export function tilestats(path: string, options?: Options): Promise<VectorStats<"zoom">>;
export function tilestats(features: FeatureInput, options?: Options): Promise<VectorStats<"total">>;
export function tilestats(input: string | FeatureInput, options?: Options): Promise<VectorStats>;
export async function tilestats(input: string | FeatureInput, options: Options = {}): Promise<VectorStats> {
  const parsed = OptionsSchema.safeParse(options);
  if (!parsed.success) {
    throw new TypeError(`Invalid options: ${z.prettifyError(parsed.error)}`, { cause: parsed.error });
  }
  const { limits } = parsed.data;
  const layers = new Map<string, Layer>();

  if (typeof input !== "string") {
    for await (const feature of input) {
      addFeature(layers, feature, oneRow, limits);
    }
    return {
      version: 1,
      counts: "total",
      layers: toLayers<"total">(layers, total, limits),
    };
  }

  try {
    // Each stored tile is decoded once and counted for every tile address that uses it.
    for (const tile of decode(input)) {
      const at = seen(tile.zooms);
      for (const feature of tile.features) {
        addFeature(layers, feature, at, limits);
      }
    }
  }
  catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${input}: ${reason}`, { cause: error });
  }
  return {
    version: 1,
    counts: "zoom",
    layers: toLayers<"zoom">(layers, byZoom, limits),
  };
}
