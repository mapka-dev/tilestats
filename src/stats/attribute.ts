import type { Limits, ValueType } from "../types.ts";
import { asCount, type CountsJSON, isRecord, ZoomCounts } from "./counts.ts";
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

function parseTagged(tagged: unknown): Val {
  if (typeof tagged === "string" || typeof tagged === "boolean") {
    return fromTagged(tagged);
  }
  if (typeof tagged === "number" && Number.isFinite(tagged)) {
    return fromTagged(tagged);
  }
  if (isRecord(tagged) && Object.keys(tagged).length === 1) {
    if (typeof tagged.bigint === "string" && /^-?\d+$/.test(tagged.bigint)) {
      return fromTagged({ bigint: tagged.bigint });
    }
    if (typeof tagged.json === "string") {
      return fromTagged({ json: tagged.json });
    }
  }
  throw new TypeError("Malformed tagged value");
}

function parseNumeric(tagged: unknown): Val {
  const val = parseTagged(tagged);
  if (!isNumeric(val)) {
    throw new TypeError("The attribute min and max must be numbers");
  }
  return val;
}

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

  static fromJSON(input: unknown, limits: Limits, zoomed: boolean): AttributeStats {
    if (!isRecord(input)) {
      throw new TypeError("An attribute must be an object");
    }
    const json = input;
    const stats = new AttributeStats(limits, zoomed);
    stats.present.merge(ZoomCounts.fromJSON(json.present, zoomed));
    if (!isRecord(json.types)) {
      throw new TypeError("The attribute types must be an object");
    }
    for (const [type, n] of Object.entries(json.types)) {
      if (!typeOrder.includes(type as ValueType)) {
        throw new TypeError(`Unknown value type ${type}`);
      }
      stats.types.set(type as ValueType, asCount(n, `count of type ${type}`));
    }
    if (typeof json.integer !== "boolean") {
      throw new TypeError("The attribute integer flag must be a boolean");
    }
    stats.integer = json.integer;
    if ((json.min === undefined) !== (json.max === undefined)) {
      throw new TypeError("The attribute needs both min and max or neither");
    }
    if (json.min !== undefined) {
      stats.min = parseNumeric(json.min);
      stats.max = parseNumeric(json.max);
    }
    if (json.values !== undefined) {
      if (json.sketch !== undefined || json.examples !== undefined) {
        throw new TypeError("An attribute has either values or a sketch, not both");
      }
      if (!Array.isArray(json.values) || json.values.length > limits.maxDistinct) {
        throw new TypeError(
          `The attribute values must be an array of at most ${limits.maxDistinct} entries`,
        );
      }
      const values = new Map<string, { val: Val; count: number }>();
      for (const entry of json.values as unknown[]) {
        if (!Array.isArray(entry) || entry.length !== 2) {
          throw new TypeError("An attribute value must be a [value, count] pair");
        }
        const val = parseTagged(entry[0]);
        const count = asCount(entry[1], "value count");
        if (count < 1 || values.has(val.key)) {
          throw new TypeError(`The attribute value ${val.key} has a zero count or is duplicated`);
        }
        values.set(val.key, { val, count });
      }
      stats.values = values;
      return stats;
    }
    if (typeof json.sketch !== "string" || !Array.isArray(json.examples)) {
      throw new TypeError("An attribute has either values or a sketch with examples");
    }
    if (json.examples.length > limits.maxExamples) {
      throw new TypeError(`The attribute examples must be at most ${limits.maxExamples}`);
    }
    const sample = (json.examples as unknown[]).map(parseTagged);
    for (let i = 1; i < sample.length; i++) {
      if (compareVals(sample[i - 1], sample[i]) >= 0) {
        throw new TypeError("The attribute examples must be sorted and distinct");
      }
    }
    stats.values = null;
    stats.sketch = HyperLogLog.fromBase64(json.sketch);
    stats.sample = sample;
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
