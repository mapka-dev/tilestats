import { PbfWriter as Pbf } from "pbf";

export interface MvtFixtureFeature {
  type: 0 | 1 | 2 | 3;
  properties: Record<string, string | number | bigint | boolean | Uint8Array>;
}

export interface MvtFixtureLayer {
  name: string;
  features: MvtFixtureFeature[];
}

export function varint64Bytes(value: bigint): number[] {
  let rest = BigInt.asUintN(64, value);
  const out: number[] = [];
  while (rest >= 0x80n) {
    out.push(Number(rest & 0x7fn) | 0x80);
    rest >>= 7n;
  }
  out.push(Number(rest));
  return out;
}

/** A Value message holding one varint field: 4 int, 5 uint, 6 sint (zigzag is the caller's job). */
export function varintValue(field: 4 | 5 | 6, value: bigint): Uint8Array {
  return Uint8Array.from([(field << 3) | 0, ...varint64Bytes(value)]);
}

export function zigzag(value: bigint): bigint {
  return BigInt.asUintN(64, (value << 1n) ^ (value >> 63n));
}

function valueMessage(value: unknown, doubles: readonly number[]): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  const pbf = new Pbf();
  switch (typeof value) {
    case "string":
      pbf.writeStringField(1, value);
      break;
    case "boolean":
      pbf.writeBooleanField(7, value);
      break;
    case "number":
      if (Number.isInteger(value) && !doubles.some((d) => Object.is(d, value))) {
        return varintValue(4, BigInt(value));
      }
      pbf.writeDoubleField(3, value);
      break;
    case "bigint":
      return varintValue(4, value);
    default:
      throw new TypeError("Unsupported fixture value");
  }
  return pbf.finish();
}

export function encodeMvt(
  layers: { name: string; features: MvtFixtureFeature[] }[],
  options: { doubles?: number[] } = {},
): Uint8Array {
  const doubles = options.doubles ?? [];
  const tile = new Pbf();
  for (const layer of layers) {
    const keys: string[] = [];
    const values: Uint8Array[] = [];
    const valueIndex = new Map<string, number>();
    const features: Uint8Array[] = [];
    for (const feature of layer.features) {
      const tags: number[] = [];
      for (const [key, value] of Object.entries(feature.properties)) {
        let k = keys.indexOf(key);
        if (k < 0) {
          k = keys.push(key) - 1;
        }
        const message = valueMessage(value, doubles);
        const id = `${typeof value}:${Array.from(message).join(",")}`;
        let v = valueIndex.get(id);
        if (v === undefined) {
          v = values.push(message) - 1;
          valueIndex.set(id, v);
        }
        tags.push(k, v);
      }
      const pbf = new Pbf();
      pbf.writeVarintField(1, features.length + 1);
      pbf.writePackedVarint(2, tags);
      pbf.writeVarintField(3, feature.type);
      // a degenerate geometry, skipped by the decoder
      pbf.writePackedVarint(4, [9, 0, 0]);
      features.push(pbf.finish());
    }
    const out = new Pbf();
    out.writeVarintField(15, 2);
    out.writeStringField(1, layer.name);
    for (const feature of features) {
      out.writeBytesField(2, feature);
    }
    for (const key of keys) {
      out.writeStringField(3, key);
    }
    for (const value of values) {
      out.writeBytesField(4, value);
    }
    out.writeVarintField(5, 4096);
    tile.writeBytesField(3, out.finish());
  }
  return tile.finish();
}
