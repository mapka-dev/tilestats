import type { z } from "zod";
import type { Limits } from "../types.ts";
import { AttributeStats } from "./attribute.ts";
import { ZoomCounts } from "./counts.ts";
import type { SimpleGeometry } from "./geometry.ts";
import type { LayerJSONSchema } from "./schema.ts";

export type LayerJSON = z.infer<typeof LayerJSONSchema>;

const geometryOrder: SimpleGeometry[] = ["Point", "LineString", "Polygon"];

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class LayerStats {
  readonly count: ZoomCounts;
  readonly geometry = new Map<SimpleGeometry, number>();
  readonly attributes = new Map<string, AttributeStats>();
  private largest: string | undefined;

  private readonly limits: Limits;
  private readonly zoomed: boolean;

  constructor(limits: Limits, zoomed: boolean) {
    this.limits = limits;
    this.zoomed = zoomed;
    this.count = new ZoomCounts(zoomed);
  }

  addFeature(geometry: SimpleGeometry | null, zooms: readonly number[] | null): void {
    this.count.add(zooms);
    if (geometry !== null) {
      this.geometry.set(
        geometry,
        (this.geometry.get(geometry) ?? 0) + (zooms === null ? 1 : zooms.length),
      );
    }
  }

  attribute(name: string): AttributeStats | undefined {
    const existing = this.attributes.get(name);
    if (existing !== undefined) {
      return existing;
    }
    if (this.attributes.size >= this.limits.maxAttributes) {
      // largest is set whenever the map is non-empty
      if (compareNames(name, this.largest as string) > 0) {
        return undefined;
      }
      this.attributes.delete(this.largest as string);
    }
    const created = new AttributeStats(this.limits, this.zoomed);
    this.attributes.set(name, created);
    this.largest = name;
    for (const key of this.attributes.keys()) {
      if (compareNames(key, this.largest) > 0) {
        this.largest = key;
      }
    }
    return created;
  }

  merge(other: LayerStats): void {
    this.count.merge(other.count);
    for (const [geometry, n] of other.geometry) {
      this.geometry.set(geometry, (this.geometry.get(geometry) ?? 0) + n);
    }
    for (const [name, attribute] of other.attributes) {
      let own = this.attributes.get(name);
      if (own === undefined) {
        own = new AttributeStats(this.limits, this.zoomed);
        this.attributes.set(name, own);
      }
      own.merge(attribute);
    }
    this.trim();
  }

  toJSON(): LayerJSON {
    const geometry: LayerJSON["geometry"] = {};
    for (const type of geometryOrder) {
      const n = this.geometry.get(type);
      if (n !== undefined) {
        geometry[type] = n;
      }
    }
    return {
      count: this.count.toJSON(),
      geometry,
      attributes: Object.fromEntries(
        [...this.attributes]
          .sort(([a], [b]) => compareNames(a, b))
          .map(([name, attribute]) => [name, attribute.toJSON()]),
      ),
    };
  }

  static fromJSON(json: LayerJSON, limits: Limits, zoomed: boolean): LayerStats {
    const layer = new LayerStats(limits, zoomed);
    layer.count.merge(ZoomCounts.fromJSON(json.count, zoomed));
    for (const type of geometryOrder) {
      const n = json.geometry[type];
      if (n !== undefined) {
        layer.geometry.set(type, n);
      }
    }
    for (const [name, attribute] of Object.entries(json.attributes)) {
      layer.attributes.set(name, AttributeStats.fromJSON(attribute, limits, zoomed));
    }
    layer.trim();
    return layer;
  }

  private trim(): void {
    if (this.attributes.size > this.limits.maxAttributes) {
      const names = [...this.attributes.keys()].sort(compareNames);
      for (const name of names.slice(this.limits.maxAttributes)) {
        this.attributes.delete(name);
      }
    }
    this.largest = [...this.attributes.keys()].sort(compareNames).at(-1);
  }
}
