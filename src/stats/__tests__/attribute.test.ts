import { expect, test } from "vitest";
import { AttributeStats } from "../attribute.ts";
import { ZoomCounts } from "../counts.ts";
import { resolveLimits } from "../limits.ts";
import { normalize, type Val } from "../value.ts";

const L = resolveLimits({ maxDistinct: 3, maxTop: 2, maxExamples: 2 });
const v = (raw: unknown): Val => {
  const val = normalize(raw, 256);
  if (val === undefined) {
    throw new Error("test value is undefined");
  }
  return val;
};
const keys = (pairs: [Val, number][]) => pairs.map(([val, n]) => [val.key, n]);

function build(raws: unknown[], zoomed = false, limits = L): AttributeStats {
  const a = new AttributeStats(limits, zoomed);
  for (const raw of raws) {
    a.add(v(raw), zoomed ? [3] : null);
  }
  return a;
}

test("top is ordered by count, then by value, and capped at maxTop", () => {
  const a = build(["b", "b", "a", "a", "c"]);
  expect(keys(a.top())).toEqual([
    ["sa", 2],
    ["sb", 2],
  ]);
});

test("past maxDistinct the attribute is estimated with the smallest examples", () => {
  const a = build(["d", "c", "b", "a"]);
  expect(a.exact).toBe(false);
  expect(a.examples().map((x) => x.key)).toEqual(["sa", "sb"]);
  expect(a.distinct()).toBeGreaterThanOrEqual(4);
  expect(a.top()).toEqual([]);
});

test("an exact attribute reports its size and no examples", () => {
  const a = build(["a", "b", "a"]);
  expect(a.exact).toBe(true);
  expect(a.distinct()).toBe(2);
  expect(a.examples()).toEqual([]);
});

test("an attribute crossing maxDistinct only in the union is estimated after merge", () => {
  const a = build([1, 2]);
  const b = build([3, 4]);
  const both = build([1, 2, 3, 4]);
  a.merge(b);
  expect(a.exact).toBe(false);
  expect(a.toJSON()).toEqual(both.toJSON());
});

test("merging an estimated side with an exact one equals one pass in either direction", () => {
  const raws1 = ["e", "d", "c", "b"];
  const raws2 = ["a", "b"];
  const both = build([...raws1, ...raws2]);
  const x = build(raws1);
  x.merge(build(raws2));
  const y = build(raws2);
  y.merge(build(raws1));
  expect(x.toJSON()).toEqual(both.toJSON());
  expect(y.toJSON()).toEqual(both.toJSON());
});

test("insertion order and splitting do not change the state", () => {
  const raws = ["q", 5, "a", true, "z", 5n ** 30n, "a", { k: 1 }, -2, "m", "b"];
  const forward = build(raws);
  const backward = build([...raws].reverse());
  const left = build(raws.slice(0, 4));
  left.merge(build(raws.slice(4)));
  expect(backward.toJSON()).toEqual(forward.toJSON());
  expect(left.toJSON()).toEqual(forward.toJSON());
});

test("a tile at two zooms counts once in each", () => {
  const a = new AttributeStats(L, true);
  a.add(v("x"), [10, 11]);
  expect(a.present.toJSON()).toEqual({ 10: 1, 11: 1 });
  expect(Object.fromEntries(a.types)).toEqual({ string: 2 });
  expect(keys(a.top())).toEqual([["sx", 2]]);
});

test("min and max span numbers and bigints exactly", () => {
  const a = build([3, 2n ** 60n, -1.5, "s"], false, resolveLimits());
  expect([a.min?.value, a.max?.value, a.integer]).toEqual([-1.5, 2n ** 60n, false]);
});

test("integer stays true while only whole numbers arrive", () => {
  const a = build([1, 2n ** 60n, 7], false, resolveLimits());
  expect(a.integer).toBe(true);
  expect(build(["s"]).min).toBeUndefined();
});

test("json round trip keeps an estimated attribute", () => {
  const a = build(["d", "c", "b", "a", 1.5, 2n ** 60n]);
  expect(a.exact).toBe(false);
  const back = AttributeStats.fromJSON(JSON.parse(JSON.stringify(a.toJSON())), L, false);
  expect(back.toJSON()).toEqual(a.toJSON());
  expect(back.min?.value).toBe(1.5);
  expect(back.max?.value).toBe(2n ** 60n);
});

test("json round trip keeps an exact zoomed attribute", () => {
  const a = new AttributeStats(L, true);
  a.add(v("x"), [10, 11]);
  a.add(v(2), [11]);
  const back = AttributeStats.fromJSON(JSON.parse(JSON.stringify(a.toJSON())), L, true);
  expect(back.toJSON()).toEqual(a.toJSON());
  expect(back.exact).toBe(true);
});

test("zoom counts add and merge per zoom, or as one number when not zoomed", () => {
  const a = new ZoomCounts(true);
  a.add([12, 3]);
  const b = new ZoomCounts(true);
  b.add([3]);
  a.merge(b);
  expect(a.toJSON()).toEqual({ 3: 2, 12: 1 });
  expect(Object.keys(a.toJSON() as object)).toEqual(["3", "12"]);
  const flat = new ZoomCounts(false);
  flat.add(null);
  flat.add(null);
  expect(flat.toJSON()).toBe(2);
  expect(ZoomCounts.fromJSON({ 3: 2, 12: 1 }, true).toJSON()).toEqual(a.toJSON());
  expect(ZoomCounts.fromJSON(5, false).toJSON()).toBe(5);
});
