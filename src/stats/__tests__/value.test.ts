import { expect, test } from "vitest";
import { resolveLimits } from "../limits.ts";
import { compareVals, fromKey, normalize, truncate } from "../value.ts";

test("a safe bigint becomes a number", () =>
  expect(normalize(5n, 256)).toEqual({ type: "number", key: "n5", value: 5 }));

test("an unsafe bigint stays a bigint", () =>
  expect(normalize(2n ** 63n - 1n, 256)).toEqual({
    type: "bigint",
    key: "i9223372036854775807",
    value: 2n ** 63n - 1n,
  }));

test("negative zero is zero", () => expect(normalize(-0, 256)?.key).toBe("n0"));

test("null and undefined are absent", () => {
  expect(normalize(null, 256)).toBeUndefined();
  expect(normalize(undefined, 256)).toBeUndefined();
});

test("json sorts keys at every level and keeps bigint digits", () =>
  expect(normalize({ b: 1, a: [2n ** 70n, { d: true, c: null }] }, 256)?.value).toBe(
    '{"a":[1180591620717411303424,{"c":null,"d":true}],"b":1}',
  ));

test("a prototype-less object is json", () =>
  expect(normalize(Object.assign(Object.create(null), { z: 1, a: 2 }), 256)?.value).toBe('{"a":2,"z":1}'));

test.each([
  [new Date(0)],
  [new Map()],
  [Buffer.from("x")],
  [Number.NaN],
  [Number.POSITIVE_INFINITY],
  [{ a: Number.NaN }],
  [{ a: undefined }],
  [[new Date(0)]],
])("%o is a TypeError", (raw) => expect(() => normalize(raw, 256)).toThrow(TypeError));

test("strings are truncated to the limit", () => expect(normalize("x".repeat(300), 256)?.value).toHaveLength(256));

test("truncation never splits a surrogate pair", () =>
  expect(truncate(`${"a".repeat(255)}😀`, 256)).toBe("a".repeat(255)));

test("json text is truncated like a string", () =>
  expect(normalize({ a: "x".repeat(300) }, 256)?.value).toHaveLength(256));

test("a string and json with the same text are distinct", () =>
  expect(normalize("[1]", 256)?.key).not.toBe(normalize([1], 256)?.key));

test("values order booleans, numerics, strings, json", () => {
  const raw = [[], "b", 2n ** 60n, true, -1, "a", false, 3];
  const sorted = raw
    .map((v) => normalize(v, 256) as NonNullable<ReturnType<typeof normalize>>)
    .sort(compareVals)
    .map((v) => v.key);
  expect(sorted).toEqual(["b0", "b1", "n-1", "n3", "i1152921504606846976", "sa", "sb", "j[]"]);
});

const everyType = ["s", "", 1.5, -3, 0, 1e21, true, false, 2n ** 63n, -(2n ** 63n), { a: 1 }, [1]];

test("values round trip through their keys", () => {
  for (const raw of everyType) {
    const val = normalize(raw, 256) as NonNullable<ReturnType<typeof normalize>>;
    expect(fromKey(val.key)).toEqual(val);
  }
});

test.each([
  [""],
  ["x1"],
  ["b2"],
  ["i5"],
  ["i9007199254740991"],
  ["i09223372036854775807"],
  ["i-0"],
  ["ix"],
  ["nNaN"],
  ["nInfinity"],
  ["n"],
  ["n1.0"],
  ["n-0"],
  ["jabc"],
  ["j"],
])("%o is a malformed key", (key) => expect(() => fromKey(key)).toThrow(TypeError));

test("resolveLimits rejects maxTop above maxDistinct", () =>
  expect(() => resolveLimits({ maxDistinct: 5, maxTop: 6 })).toThrow(RangeError));
