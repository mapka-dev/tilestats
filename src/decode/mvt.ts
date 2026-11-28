import type { AttributeStats } from "../stats/attribute.ts";
import type { SimpleGeometry } from "../stats/geometry.ts";
import type { Stats } from "../stats/stats.ts";
import { normalize, type Val } from "../stats/value.ts";
import { Reader } from "./protobuf.ts";

const geometries: (SimpleGeometry | null)[] = [null, "Point", "LineString", "Polygon"];

// Reused across layers and tiles: the [start, end) offset pairs of a layer's features.
const featureBounds: number[] = [];

function region(r: Reader, limit: number): number {
  const length = r.varint();
  const stop = r.pos + length;
  if (stop > limit) {
    throw new RangeError("Truncated protobuf message");
  }
  return stop;
}

function readValue(r: Reader, stop: number, maxStringLength: number): Val | undefined {
  let value: unknown;
  while (r.pos < stop) {
    const { field, wire } = r.tag();
    switch (field) {
      case 1:
        value = r.string();
        break;
      case 2:
        value = r.float();
        break;
      case 3:
        value = r.double();
        break;
      case 4:
        value = r.varint64(true);
        break;
      case 5:
        value = r.varint64(false);
        break;
      case 6:
        value = r.svarint64();
        break;
      case 7:
        value = r.varint64(false) !== 0;
        break;
      default:
        r.skip(wire);
    }
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    return undefined;
  }
  return normalize(value, maxStringLength);
}

function addLayer(stats: Stats, r: Reader, end: number, zooms: readonly number[] | null): void {
  const maxStringLength = stats.limits.maxStringLength;
  let name = "";
  const keys: string[] = [];
  const values: (Val | undefined)[] = [];
  featureBounds.length = 0;

  while (r.pos < end) {
    const { field, wire } = r.tag();
    if (wire !== 2 || field < 1 || field > 4) {
      r.skip(wire);
      continue;
    }
    switch (field) {
      case 1:
        name = r.string();
        break;
      case 2: {
        const stop = region(r, end);
        featureBounds.push(r.pos, stop);
        r.pos = stop;
        break;
      }
      case 3:
        keys.push(r.string());
        break;
      default: {
        const stop = region(r, end);
        values.push(readValue(r, stop, maxStringLength));
        r.pos = stop;
      }
    }
  }

  if (featureBounds.length === 0) {
    return;
  }
  const layer = stats.layer(name);
  // null: not resolved yet. Resolved lazily so that an unused key never becomes an empty attribute.
  const attributes: (AttributeStats | undefined | null)[] = new Array(keys.length).fill(null);

  for (let f = 0; f < featureBounds.length; f += 2) {
    const stop = featureBounds[f + 1];
    r.pos = featureBounds[f];
    let type = 0;
    let tagsStart = 0;
    let tagsStop = 0;
    while (r.pos < stop) {
      const { field, wire } = r.tag();
      if (field === 3 && wire === 0) {
        type = r.varint();
      } else if (field === 2 && wire === 2) {
        tagsStop = region(r, stop);
        tagsStart = r.pos;
        r.pos = tagsStop;
      } else {
        r.skip(wire);
      }
    }
    layer.addFeature(geometries[type] ?? null, zooms);

    r.pos = tagsStart;
    while (r.pos < tagsStop) {
      const k = r.varint();
      if (r.pos >= tagsStop) {
        throw new RangeError("Malformed tags: odd length");
      }
      const v = r.varint();
      if (r.pos > tagsStop) {
        throw new RangeError("Malformed tags: varint crosses the end of the tags");
      }
      if (k >= keys.length) {
        throw new RangeError(`Tag key index ${k} out of range (${keys.length} keys)`);
      }
      if (v >= values.length) {
        throw new RangeError(`Tag value index ${v} out of range (${values.length} values)`);
      }
      const value = values[v];
      if (value === undefined) {
        continue;
      }
      let attribute = attributes[k];
      if (attribute === null) {
        attribute = layer.attribute(keys[k]);
        attributes[k] = attribute;
      }
      attribute?.add(value, zooms);
    }
  }
}

export function addMvtTile(stats: Stats, bytes: Uint8Array, zooms: readonly number[] | null): void {
  const r = new Reader(bytes);
  while (r.pos < r.end) {
    const { field, wire } = r.tag();
    if (field === 3 && wire === 2) {
      const stop = region(r, r.end);
      addLayer(stats, r, stop, zooms);
      r.pos = stop;
    } else {
      r.skip(wire);
    }
  }
}
