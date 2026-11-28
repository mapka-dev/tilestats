import { simpleGeometry } from "../stats/geometry.ts";
import { Stats } from "../stats/stats.ts";
import { normalize } from "../stats/value.ts";
import type { Feature, Limits } from "../types.ts";

export async function collectFeatures(
  input: Iterable<Feature> | AsyncIterable<Feature>,
  limits: Limits,
  signal?: AbortSignal,
): Promise<Stats> {
  const stats = new Stats(limits, false);
  for await (const feature of input) {
    signal?.throwIfAborted();
    addFeature(stats, feature, limits);
  }
  return stats;
}

function addFeature(stats: Stats, feature: Feature, limits: Limits): void {
  if (typeof feature !== "object" || feature === null || typeof feature.layer !== "string") {
    throw new TypeError("Feature needs a string layer");
  }
  const { layer: name, properties } = feature;
  if (typeof properties !== "object" || properties === null) {
    throw new TypeError(`layer "${name}": properties must be an object`);
  }
  const geometry = simpleGeometry(feature.geometry);
  const entries: [string, ReturnType<typeof normalize>][] = [];
  for (const [attribute, raw] of Object.entries(properties)) {
    try {
      entries.push([attribute, normalize(raw, limits.maxStringLength)]);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new TypeError(`layer "${name}", attribute "${attribute}": ${reason}`);
    }
  }
  const layer = stats.layer(name);
  layer.addFeature(geometry, null);
  for (const [attribute, val] of entries) {
    if (val !== undefined) {
      layer.attribute(attribute)?.add(val, null);
    }
  }
}
