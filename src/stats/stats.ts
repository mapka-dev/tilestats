import type { Limits, VectorStats } from "../types.ts";
import { isRecord } from "./counts.ts";
import { DEFAULT_LIMITS, resolveLimits } from "./limits.ts";
import { LayerStats, type LayerJSON } from "./layer.ts";
import { toVectorStats } from "./output.ts";

export interface StatsJSON {
  version: 1;
  limits: Limits;
  zoomed: boolean;
  layers: Record<string, LayerJSON>;
}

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
    if (!isRecord(json) || json.version !== 1) {
      throw new Error(
        `Unsupported stats version ${isRecord(json) ? String(json.version) : String(json)}`,
      );
    }
    if (
      !isRecord(json.limits) ||
      Object.keys(json.limits).sort().join() !== [...limitNames].sort().join()
    ) {
      throw new TypeError("The stats limits must have exactly the five limits");
    }
    const limits = resolveLimits(json.limits as Partial<Limits>);
    if (typeof json.zoomed !== "boolean" || !isRecord(json.layers)) {
      throw new TypeError("The stats need a boolean zoomed and a layers object");
    }
    const stats = new Stats(limits, json.zoomed);
    for (const [name, layer] of Object.entries(json.layers)) {
      stats.layers.set(name, LayerStats.fromJSON(layer, limits, json.zoomed));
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
