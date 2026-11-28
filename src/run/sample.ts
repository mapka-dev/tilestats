import type { TileRef } from "../sources/source.ts";
import type { Sample } from "../types.ts";

export function sampleRefs<Ref extends TileRef>(refs: readonly Ref[], sample: Sample): Ref[] {
  const pairs = new Map<number, number[]>();
  refs.forEach((ref, index) => {
    for (const zoom of ref.zooms) {
      let indices = pairs.get(zoom);
      if (indices === undefined) {
        indices = [];
        pairs.set(zoom, indices);
      }
      indices.push(index);
    }
  });

  const kept = new Map<number, number[]>();
  for (const [zoom, indices] of pairs) {
    let chosen = indices;
    if (zoom > sample.fullMaxZoom && indices.length > sample.perZoom) {
      chosen = Array.from(
        { length: sample.perZoom },
        (_, i) => indices[Math.floor((i * indices.length) / sample.perZoom)],
      );
    }
    for (const index of chosen) {
      const zooms = kept.get(index);
      if (zooms === undefined) {
        kept.set(index, [zoom]);
      } else {
        zooms.push(zoom);
      }
    }
  }

  return [...kept.keys()]
    .sort((a, b) => a - b)
    .map((index) => ({ ...refs[index], zooms: kept.get(index)?.sort((a, b) => a - b) }));
}
