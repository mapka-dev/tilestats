import type { Limits, ValueType } from "../types.ts";
import { type CountsJSON, ZoomCounts } from "./counts.ts";
import { HyperLogLog } from "./hll.ts";
import { compareVals, fromTagged, type TaggedValue, toTagged, type Val } from "./value.ts";

export interface AttributeJSON {
  present: CountsJSON;
  types: Partial<Record<ValueType, number>>;
  integer: boolean;
  min?: TaggedValue;
  max?: TaggedValue;
  values?: [TaggedValue, number][];
  sketch?: string;
  examples?: TaggedValue[];
}

const typeOrder: ValueType[] = ["boolean", "number", "bigint", "string", "json"];

function isNumeric(val: Val): boolean {
  return val.type === "number" || val.type === "bigint";
}

export class AttributeStats {
  readonly present: ZoomCounts;
  readonly types = new Map<ValueType, number>();
  min: Val | undefined;
  max: Val | undefined;
  integer = true;
  private values: Map<string, { val: Val; count: number }> | null = new Map();
  private sketch: HyperLogLog | null = null;
  private sample: Val[] = [];

  private readonly limits: Limits;

  constructor(limits: Limits, zoomed: boolean) {
    this.limits = limits;
    this.present = new ZoomCounts(zoomed);
  }

  get exact(): boolean {
    return this.values !== null;
  }

  add(val: Val, zooms: readonly number[] | null): void {
    const weight = zooms === null ? 1 : zooms.length;
    this.present.add(zooms);
    this.types.set(val.type, (this.types.get(val.type) ?? 0) + weight);
    this.track(val);
    if (this.values === null) {
      this.feed(val);
      return;
    }
    const entry = this.values.get(val.key);
    if (entry) {
      entry.count += weight;
    } else {
      this.values.set(val.key, { val, count: weight });
      this.crossIfNeeded();
    }
  }

  merge(other: AttributeStats): void {
    this.present.merge(other.present);
    for (const [type, n] of other.types) {
      this.types.set(type, (this.types.get(type) ?? 0) + n);
    }
    if (other.min !== undefined) {
      this.track(other.min);
    }
    if (other.max !== undefined) {
      this.track(other.max);
    }
    this.integer &&= other.integer;
    if (this.values !== null && other.values !== null) {
      for (const [key, { val, count }] of other.values) {
        const entry = this.values.get(key);
        if (entry) {
          entry.count += count;
        } else {
          this.values.set(key, { val, count });
        }
      }
      this.crossIfNeeded();
      return;
    }
    this.cross();
    if (other.values !== null) {
      for (const { val } of other.values.values()) {
        this.feed(val);
      }
    } else {
      this.hll().merge(other.hll());
      for (const val of other.sample) {
        this.keep(val);
      }
    }
  }

  distinct(): number {
    if (this.values !== null) {
      return this.values.size;
    }
    return Math.max(Math.round(this.hll().estimate()), this.limits.maxDistinct + 1);
  }

  top(): [Val, number][] {
    if (this.values === null) {
      return [];
    }
    return [...this.values.values()]
      .sort((a, b) => b.count - a.count || compareVals(a.val, b.val))
      .slice(0, this.limits.maxTop)
      .map(({ val, count }) => [val, count]);
  }

  examples(): Val[] {
    return this.values === null ? [...this.sample] : [];
  }

  toJSON(): AttributeJSON {
    const types: Partial<Record<ValueType, number>> = {};
    for (const type of typeOrder) {
      const n = this.types.get(type);
      if (n !== undefined) {
        types[type] = n;
      }
    }
    const json: AttributeJSON = { present: this.present.toJSON(), types, integer: this.integer };
    if (this.min !== undefined && this.max !== undefined) {
      json.min = toTagged(this.min);
      json.max = toTagged(this.max);
    }
    if (this.values !== null) {
      json.values = [...this.values.values()]
        .sort((a, b) => compareVals(a.val, b.val))
        .map(({ val, count }) => [toTagged(val), count]);
    } else {
      json.sketch = this.hll().toBase64();
      json.examples = this.sample.map(toTagged);
    }
    return json;
  }

  static fromJSON(json: AttributeJSON, limits: Limits, zoomed: boolean): AttributeStats {
    const stats = new AttributeStats(limits, zoomed);
    stats.present.merge(ZoomCounts.fromJSON(json.present, zoomed));
    for (const [type, n] of Object.entries(json.types) as [ValueType, number][]) {
      stats.types.set(type, n);
    }
    stats.integer = json.integer;
    if (json.min !== undefined && json.max !== undefined) {
      stats.min = fromTagged(json.min);
      stats.max = fromTagged(json.max);
    }
    if (json.values !== undefined) {
      for (const [tagged, count] of json.values) {
        const val = fromTagged(tagged);
        stats.values?.set(val.key, { val, count });
      }
    } else {
      stats.values = null;
      stats.sketch = HyperLogLog.fromBase64(json.sketch ?? "");
      stats.sample = (json.examples ?? []).map(fromTagged);
    }
    return stats;
  }

  private hll(): HyperLogLog {
    if (this.sketch === null) {
      throw new Error("The attribute is exact and has no sketch");
    }
    return this.sketch;
  }

  private track(val: Val): void {
    if (!isNumeric(val)) {
      return;
    }
    if (this.min === undefined || compareVals(val, this.min) < 0) {
      this.min = val;
    }
    if (this.max === undefined || compareVals(val, this.max) > 0) {
      this.max = val;
    }
    if (typeof val.value === "number" && !Number.isInteger(val.value)) {
      this.integer = false;
    }
  }

  private crossIfNeeded(): void {
    if (this.values !== null && this.values.size > this.limits.maxDistinct) {
      this.cross();
    }
  }

  private cross(): void {
    if (this.values === null) {
      return;
    }
    const values = this.values;
    this.values = null;
    this.sketch = new HyperLogLog();
    for (const { val } of values.values()) {
      this.feed(val);
    }
  }

  private feed(val: Val): void {
    this.hll().add(val.key);
    this.keep(val);
  }

  private keep(val: Val): void {
    const sample = this.sample;
    const max = this.limits.maxExamples;
    if (sample.length >= max && compareVals(val, sample[sample.length - 1]) >= 0) {
      return;
    }
    let low = 0;
    let high = sample.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (compareVals(sample[mid], val) < 0) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    if (low < sample.length && compareVals(sample[low], val) === 0) {
      return;
    }
    sample.splice(low, 0, val);
    if (sample.length > max) {
      sample.pop();
    }
  }
}
