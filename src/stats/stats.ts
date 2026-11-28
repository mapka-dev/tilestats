import type { z } from "zod";
import type { Limits, VectorStats } from "../types.ts";
import { DEFAULT_LIMITS } from "./limits.ts";
import { LayerStats } from "./layer.ts";
import { toVectorStats } from "./output.ts";
import { StatsJSONSchema } from "./schema.ts";

export type StatsJSON = z.infer<typeof StatsJSONSchema>;

const limitNames = Object.keys(DEFAULT_LIMITS) as (keyof Limits)[];

function sameLimits(a: Limits, b: Limits): boolean {
  return limitNames.every((name) => a[name] === b[name]);
}

export class Stats {
  readonly limits: Limits;
  readonly zoomed: boolean;
  private readonly layers = new Map<string, LayerStats>();

  /** @internal */
  constructor(limits: Limits, zoomed: boolean) {
    this.limits = limits;
    this.zoomed = zoomed;
  }

  /** @internal */
  layer(name: string): LayerStats {
    let layer = this.layers.get(name);
    if (layer === undefined) {
      layer = new LayerStats(this.limits, this.zoomed);
      this.layers.set(name, layer);
    }
    return layer;
  }

  /** @internal */
  layerEntries(): IterableIterator<[string, LayerStats]> {
    return this.layers.entries();
  }

  static merge(...stats: Stats[]): Stats {
    if (stats.length === 0) {
      throw new Error("Nothing to merge");
    }
    const [first] = stats;
    const merged = new Stats({ ...first.limits }, first.zoomed);
    for (const other of stats) {
      if (!sameLimits(other.limits, merged.limits)) {
        throw new Error("Cannot merge stats with different limits");
      }
      if (other.zoomed !== merged.zoomed) {
        throw new Error("Cannot merge per-zoom stats with plain counts");
      }
      for (const [name, layer] of other.layers) {
        merged.layer(name).merge(layer);
      }
    }
    return merged;
  }

  static fromJSON(json: unknown): Stats {
    const state = StatsJSONSchema.parse(json);
    const stats = new Stats({ ...state.limits }, state.zoomed);
    for (const [name, layer] of Object.entries(state.layers)) {
      stats.layers.set(name, LayerStats.fromJSON(layer, stats.limits, stats.zoomed));
    }
    return stats;
  }

  toJSON(): StatsJSON {
    return {
      version: 1,
      limits: { ...this.limits },
      zoomed: this.zoomed,
      layers: Object.fromEntries(
        [...this.layers]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, layer]) => [name, layer.toJSON()]),
      ),
    };
  }

  vectorstats(): VectorStats {
    return toVectorStats(this);
  }
}
