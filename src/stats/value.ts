import type { ValueType } from "../types.ts";

export interface Val {
  readonly type: ValueType;
  readonly key: string;
  readonly value: string | number | bigint | boolean;
}

export type TaggedValue = string | number | boolean | { bigint: string } | { json: string };

export function truncate(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const last = text.charCodeAt(max - 1);
  // A cut between the halves of a surrogate pair would leave a lone high surrogate.
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

function writeJson(value: unknown): string {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) {
        throw new TypeError(`Non-finite number ${value} is not a valid attribute value`);
      }
      return JSON.stringify(Object.is(value, -0) ? 0 : value);
    case "bigint":
      return value.toString();
    case "boolean":
      return value ? "true" : "false";
    case "object": {
      if (value === null) {
        return "null";
      }
      if (Array.isArray(value)) {
        return `[${value.map(writeJson).join(",")}]`;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError(`${value.constructor?.name ?? "object"} is not a valid attribute value`);
      }
      const record = value as Record<string, unknown>;
      const members = Object.keys(record)
        .sort()
        .map((name) => `${JSON.stringify(name)}:${writeJson(record[name])}`);
      return `{${members.join(",")}}`;
    }
    default:
      throw new TypeError(`${typeof value} is not a valid attribute value`);
  }
}

export function canonicalJson(value: object, maxStringLength: number): string {
  return truncate(writeJson(value), maxStringLength);
}

export function normalize(raw: unknown, maxStringLength: number): Val | undefined {
  switch (typeof raw) {
    case "undefined":
      return undefined;
    case "string": {
      const value = truncate(raw, maxStringLength);
      return { type: "string", key: `s${value}`, value };
    }
    case "boolean":
      return { type: "boolean", key: raw ? "b1" : "b0", value: raw };
    case "number": {
      if (!Number.isFinite(raw)) {
        throw new TypeError(`Non-finite number ${raw} is not a valid attribute value`);
      }
      const value = raw === 0 ? 0 : raw;
      return { type: "number", key: `n${String(value)}`, value };
    }
    case "bigint":
      if (raw >= BigInt(Number.MIN_SAFE_INTEGER) && raw <= BigInt(Number.MAX_SAFE_INTEGER)) {
        const value = Number(raw);
        return { type: "number", key: `n${String(value)}`, value };
      }
      return { type: "bigint", key: `i${raw.toString()}`, value: raw };
    case "object": {
      if (raw === null) {
        return undefined;
      }
      const value = canonicalJson(raw, maxStringLength);
      return { type: "json", key: `j${value}`, value };
    }
    default:
      throw new TypeError(`${typeof raw} is not a valid attribute value`);
  }
}

function rank(type: ValueType): number {
  switch (type) {
    case "boolean":
      return 0;
    case "number":
    case "bigint":
      return 1;
    case "string":
      return 2;
    case "json":
      return 3;
  }
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareVals(a: Val, b: Val): number {
  const byRank = rank(a.type) - rank(b.type);
  if (byRank !== 0) {
    return byRank;
  }
  if (a.type === "string" || a.type === "json") {
    return compareText(a.value as string, b.value as string);
  }
  const x = a.value as number | bigint | boolean;
  const y = b.value as number | bigint | boolean;
  if (x < y) {
    return -1;
  }
  if (x > y) {
    return 1;
  }
  // number and bigint can compare equal (2^60 as a float); the key keeps the order total
  return compareText(a.key, b.key);
}

export function toTagged(val: Val): TaggedValue {
  switch (val.type) {
    case "bigint":
      return { bigint: (val.value as bigint).toString() };
    case "json":
      return { json: val.value as string };
    default:
      return val.value as string | number | boolean;
  }
}

export function fromTagged(tagged: TaggedValue): Val {
  if (typeof tagged === "string") {
    return { type: "string", key: `s${tagged}`, value: tagged };
  }
  if (typeof tagged === "number") {
    return { type: "number", key: `n${String(tagged)}`, value: tagged };
  }
  if (typeof tagged === "boolean") {
    return { type: "boolean", key: tagged ? "b1" : "b0", value: tagged };
  }
  if ("bigint" in tagged) {
    return { type: "bigint", key: `i${tagged.bigint}`, value: BigInt(tagged.bigint) };
  }
  return { type: "json", key: `j${tagged.json}`, value: tagged.json };
}
