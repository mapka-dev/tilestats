import { HyperLogLog } from "distillate/hll";
import { z } from "zod";
import {
  type AttributeBody,
  type GeometryCounts,
  type Limits,
  LimitsInputSchema,
  type OutputValue,
  type RawInteger,
  type TypeCounts,
  type VectorStats,
} from "./schema.ts";
import { decode, type TileFeature, type ZoomWeights } from "./sources/decode.ts";

export type GeometryType = "Point" | "MultiPoint" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon";

/** null and undefined are absent, as are NaN and the infinities. */
export type Value = string | number | boolean | bigint | null | undefined;

export interface Feature {
  layer: string;
  geometry: GeometryType | null;
  properties: Record<string, Value>;
}

export type FeatureInput = Iterable<Feature> | AsyncIterable<Feature>;

/** A path to a .pmtiles or .mbtiles archive, or features. */
export type Input = string | FeatureInput;

export interface Options {
  limits?: Partial<Limits>;
}

const OptionsSchema = z.strictObject({ limits: LimitsInputSchema });

// The statistics, updated in place, one feature at a time.

/** A present attribute value: strings truncated, bigints only outside the safe integer range. */
type Scalar = string | number | bigint | boolean;
type Numeric = number | bigint;

/** Where a feature is seen: how many tiles of each zoom, and their sum. A feature stream counts at zoom 0. */
interface Seen {
  zooms: ZoomWeights;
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
  /** Every value counted while there are at most `maxDistinct`, then a sketch and the smallest examples. */
  values: { exact: true; counts: Map<Scalar, number> } | { exact: false; sketch: HyperLogLog; examples: Scalar[] };
}

const simpleGeometry: Record<GeometryType, keyof GeometryCounts> = {
  Point: "Point",
  MultiPoint: "Point",
  LineString: "LineString",
  MultiLineString: "LineString",
  Polygon: "Polygon",
  MultiPolygon: "Polygon",
};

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

/** The HyperLogLog input, as SPEC.md fixes it: a type letter keeps `"1"`, `1` and `true` apart. */
function sketchKey(value: Scalar): string {
  switch (typeof value) {
    case "string":
      return `s${value}`;
    case "number":
      return `n${value}`;
    case "bigint":
      return `i${value}`;
    case "boolean":
      return value ? "b1" : "b0";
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
    case "boolean":
      return "boolean";
  }
}

const ranks: TypeCounts = { boolean: 0, number: 1, bigint: 1, string: 2 };

/** Booleans, then numbers and bigints together numerically, then strings by code unit. */
function compareValues(a: Scalar, b: Scalar): number {
  const [typeA, typeB] = [typeOf(a), typeOf(b)];
  const byRank = ranks[typeA] - ranks[typeB];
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
  return typeA === typeB ? 0 : typeA === "number" ? -1 : 1;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function addCounts(counts: number[], zooms: ZoomWeights): void {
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
    } else {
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
    const largest = layer.attributes.keys().reduce((a, b) => (compareText(a, b) > 0 ? a : b));
    if (compareText(name, largest) > 0) {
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
  const range = attribute.range;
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

function addValue(attribute: Attribute, value: Scalar, at: Seen, limits: Limits): void {
  addCounts(attribute.present, at.zooms);
  attribute.types[typeOf(value)] += at.weight;
  if (typeof value === "number" || typeof value === "bigint") {
    addRange(attribute, value);
  }

  const values = attribute.values;
  if (!values.exact) {
    values.sketch.add(sketchKey(value));
    keepExample(values.examples, value, limits.maxExamples);
    return;
  }
  values.counts.set(value, (values.counts.get(value) ?? 0) + at.weight);
  if (values.counts.size > limits.maxDistinct) {
    // Past the limit only a sketch of the values and the smallest of them are kept.
    const sketch = new HyperLogLog({ p: 12 });
    const examples: Scalar[] = [];
    for (const counted of values.counts.keys()) {
      sketch.add(sketchKey(counted));
      keepExample(examples, counted, limits.maxExamples);
    }
    attribute.values = { exact: false, sketch, examples };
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

// The document.

function outputValue(value: Scalar): OutputValue {
  return typeof value === "bigint" ? JSON.rawJSON(value.toString()) : value;
}

function bound(value: Numeric): number | RawInteger {
  return typeof value === "bigint" ? JSON.rawJSON(value.toString()) : value;
}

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
  const types = { ...attribute.types };
  const values = toValues(attribute, limits);
  const others = (["string", "boolean"] as const).filter((type) => types[type] > 0);
  const range = attribute.range;
  if (!range) {
    return { type: others.length === 1 ? others[0] : "mixed", types, values };
  }
  const [min, max] = [bound(range.min), bound(range.max)];
  if (others.length === 0) {
    return { type: range.integer ? "integer" : "number", types, min, max, values };
  }
  return { type: "mixed-numeric", types, min, max, integer: range.integer, values };
}

function toLayers<C>(layers: Map<string, Layer>, countsOf: (counts: number[]) => C, limits: Limits) {
  return layers
    .entries()
    .toArray()
    .sort(([a], [b]) => compareText(a, b))
    .map(([name, layer]) => ({
      layer: name,
      count: countsOf(layer.count),
      geometry: { ...layer.geometry },
      attributes: layer.attributes
        .entries()
        .toArray()
        .sort(([a], [b]) => compareText(a, b))
        .map(([attribute, stats]) => ({ attribute, present: countsOf(stats.present), ...toBody(stats, limits) })),
    }));
}

/** The indices of a sparse array enumerate in ascending order. */
const byZoom = (counts: number[]): Record<string, number> => Object.fromEntries(Object.entries(counts));
const total = (counts: number[]): number => counts[0] ?? 0;

// The loop.

const ONE_ROW: Seen = { zooms: [{ zoom: 0, tiles: 1 }], weight: 1 };

/** The vectorstats of the archive at `path`, or of a stream of features. */
export function tilestats(path: string, options?: Options): Promise<VectorStats<"zoom">>;
export function tilestats(features: FeatureInput, options?: Options): Promise<VectorStats<"total">>;
export function tilestats(input: Input, options?: Options): Promise<VectorStats>;
export async function tilestats(input: Input, options: Options = {}): Promise<VectorStats> {
  const parsed = OptionsSchema.safeParse(options);
  if (!parsed.success) {
    throw new TypeError(`Invalid options: ${z.prettifyError(parsed.error)}`, { cause: parsed.error });
  }
  const { limits } = parsed.data;
  const layers = new Map<string, Layer>();

  if (typeof input !== "string") {
    for await (const feature of input) {
      addFeature(layers, feature, ONE_ROW, limits);
    }
    return { version: 1, counts: "total", layers: toLayers(layers, total, limits) };
  }

  try {
    // Each stored tile is decoded once and counted for every tile address that uses it.
    for await (const tile of decode(input)) {
      const at: Seen = { zooms: tile.zooms, weight: tile.zooms.reduce((sum, { tiles }) => sum + tiles, 0) };
      for (const feature of tile.features) {
        addFeature(layers, feature, at, limits);
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${input}: ${reason}`, { cause: error });
  }
  return { version: 1, counts: "zoom", layers: toLayers(layers, byZoom, limits) };
}
