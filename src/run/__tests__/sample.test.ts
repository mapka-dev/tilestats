import { expect, test } from "vitest";
import { sampleRefs } from "../sample.ts";

const ref = (offset: number, zooms: number[]) => ({ offset, size: 1, zooms });

test("sampleRefs keeps strided refs per zoom", () => {
  const refs = Array.from({ length: 40 }, (_, i) => ref(i, [12]));
  expect(sampleRefs(refs, { fullMaxZoom: 10, perZoom: 4 }).map((r) => r.offset)).toEqual([
    0, 10, 20, 30,
  ]);
});

test("sampleRefs keeps only the sampled zooms of a shared ref", () => {
  const refs = [ref(0, [5, 12]), ...Array.from({ length: 5 }, (_, i) => ref(i + 1, [12]))];
  const kept = sampleRefs(refs, { fullMaxZoom: 10, perZoom: 2 });
  expect(kept).toEqual([ref(0, [5, 12]), ref(3, [12])]);
});

test("sampleRefs drops a shared ref's zoom that the stride skips", () => {
  const refs = [ref(0, [12]), ref(1, [5, 12]), ref(2, [12]), ref(3, [12])];
  const kept = sampleRefs(refs, { fullMaxZoom: 10, perZoom: 2 });
  expect(kept.map((r) => [r.offset, r.zooms])).toEqual([
    [0, [12]],
    [1, [5]],
    [2, [12]],
  ]);
});

test("sampleRefs keeps everything at or below fullMaxZoom and when a zoom has few tiles", () => {
  const refs = [ref(0, [10]), ref(1, [10]), ref(2, [11]), ref(3, [11])];
  expect(sampleRefs(refs, { fullMaxZoom: 10, perZoom: 5 })).toEqual(refs);
});
