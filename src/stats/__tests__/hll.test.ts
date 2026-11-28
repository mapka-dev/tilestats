import { expect, test } from "vitest";
import { HyperLogLog, murmur3 } from "../hll.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);

function sketch(from: number, to: number): HyperLogLog {
  const hll = new HyperLogLog();
  for (let i = from; i < to; i++) {
    hll.add(`s${i}`);
  }
  return hll;
}

test("murmur3 matches the reference vectors", () => {
  expect(murmur3(utf8(""), 0, 0)).toBe(0);
  expect(murmur3(utf8(""), 0, 1)).toBe(0x514e28b7);
  expect(murmur3(utf8("hello"), 5, 0)).toBe(0x248bfa47);
  const fox = utf8("The quick brown fox jumps over the lazy dog");
  expect(murmur3(fox, fox.length, 0)).toBe(0x2e4ff723);
});

test("estimates 100,000 distinct keys within 3 %", () => {
  const hll = sketch(0, 100_000);
  expect(Math.abs(hll.estimate() - 100_000) / 100_000).toBeLessThan(0.03);
});

test("a small set is estimated closely by linear counting", () => {
  expect(Math.abs(sketch(0, 100).estimate() - 100)).toBeLessThan(3);
  expect(new HyperLogLog().estimate()).toBe(0);
});

test("adding a key twice changes nothing", () => {
  const hll = sketch(0, 1000);
  const before = hll.toBase64();
  for (let i = 0; i < 1000; i++) {
    hll.add(`s${i}`);
  }
  expect(hll.toBase64()).toBe(before);
});

test("merge equals one sketch over both inputs", () => {
  const merged = sketch(0, 5000);
  merged.merge(sketch(2500, 10_000));
  expect(merged.toBase64()).toBe(sketch(0, 10_000).toBase64());
});

test("base64 round trips", () => {
  const hll = sketch(0, 3000);
  expect(HyperLogLog.fromBase64(hll.toBase64()).toBase64()).toBe(hll.toBase64());
});

test("a sketch of the wrong size is rejected", () => {
  expect(() => HyperLogLog.fromBase64("AAAA")).toThrow(/register/);
});
