# @mapka/tilestats

Per-layer statistics ("vectorstats") for vector tile archives and feature streams. For every layer it reports exact
feature counts per zoom, geometry types, and for every attribute its types, number range, distinct values and top
values, in a JSON format written for people and for AI agents. The format is defined in [SPEC.md](SPEC.md) and has a
JSON Schema at `@mapka/tilestats/schema/vectorstats-1.json`.

- Reads `.pmtiles` and `.mbtiles` archives with MVT or MLT tiles, and any iterable of features.
- Decodes tiles in worker threads. The result is identical for any thread count.
- Statistics merge: compute them in parts, in several processes or over several days, and combine them.
- 64-bit integers stay exact.

Requires Node 26 or newer.

## Install

```sh
npm install @mapka/tilestats
```

## Usage

From an archive:

```ts
import { tilestats } from "@mapka/tilestats";

const stats = await tilestats("poland.pmtiles", { threads: 8 });
const { layers } = stats.vectorstats();

for (const layer of layers) {
  console.log(layer.layer, layer.count, layer.attributes.length);
}
```

From features, any `Iterable` or `AsyncIterable` of `{ layer, geometry, properties }`:

```ts
import { tilestats } from "@mapka/tilestats";

const features = [
  { layer: "poi", geometry: "Point", properties: { class: "cafe", rank: 3 } },
  { layer: "poi", geometry: "Point", properties: { class: "bar" } },
];

const stats = await tilestats(features);
console.log(JSON.stringify(stats.vectorstats(), null, 2));
```

`tilestats` resolves to a `Stats`. `stats.vectorstats()` is the public document of [SPEC.md](SPEC.md).

### Options

```ts
await tilestats("poland.pmtiles", {
  threads: 8,                                // default: os.availableParallelism(); archives only
  sample: { fullMaxZoom: 10, perZoom: 20_000 }, // or false (default)
  limits: { maxDistinct: 5000 },             // see below
  signal: AbortSignal.timeout(60_000),
  onProgress: ({ done, total }) => console.error(done, total),
});
```

- `sample` decodes every tile up to `fullMaxZoom` and an even selection of `perZoom` tiles for each higher zoom. It
  finds nearly every attribute in a fraction of the time, and counts then cover the sampled tiles only.
- `limits` and their defaults: `maxAttributes` 1000 per layer, `maxDistinct` 1000 values kept per attribute,
  `maxTop` 100 top values, `maxExamples` 10, `maxStringLength` 256. Past a limit the output says so: `values.exact`
  is `false` and the distinct count is an estimate (HyperLogLog).

### What `count` means

From an archive, `count` and each attribute's `present` are objects keyed by zoom: the number of features in the tiles
of that zoom. A feature that is split across tiles counts once per tile, so a count is not a number of map objects.
From features, `count` and `present` are plain numbers of rows. See [SPEC.md](SPEC.md).

### Widening and merging

Statistics from separate runs combine without re-reading the data:

```ts
import { Stats, tilestats } from "@mapka/tilestats";

const a = await tilestats("part-1.pmtiles");
const b = await tilestats("part-2.pmtiles");

const merged = Stats.merge(a, b); // same as one pass over both

const saved = JSON.stringify(merged);               // toJSON(): the lossless working state
const restored = Stats.fromJSON(JSON.parse(saved)); // continue later, merge more
```

`Stats.merge` is associative and commutative, and both inputs need the same limits. `toJSON()` is the state to store;
`vectorstats()` is the report to publish.

### Reading bigints exactly

A 64-bit integer outside the safe range is written with all its digits, which plain `JSON.parse` rounds to a double.
To get a `bigint` back, use the reviver's `context.source`:

```ts
const document = JSON.parse(text, (key, value, context) =>
  typeof value === "number" && !Number.isSafeInteger(value) && /^-?\d+$/.test(context.source)
    ? BigInt(context.source)
    : value,
);
```

## CLI

```sh
npx tilestats poland.pmtiles > vectorstats.json
npx tilestats poland.mbtiles --threads 4 --sample
npx tilestats poland.pmtiles --metadata > metadata.json
```

- `--threads N` worker threads, default all cores.
- `--sample` decode a sample of the tiles, see `sample` above.
- `--metadata` print the archive's own metadata with a `vectorstats` key added, instead of the bare document. Any
  existing `tilestats` key is dropped.

Progress goes to stderr, JSON to stdout.

## Benchmarks

The benchmarks run on your archives and are skipped without them:

```sh
# MVT decoder against @mapbox/vector-tile on the first 5,000 tiles
TILESTATS_BENCH_MVT=poland.pmtiles yarn bench bench/mvt.bench.ts

# whole-archive runs at 1, 4, 8, 16 and all threads
TILESTATS_BENCH_ARCHIVES=poland.pmtiles,poland-mlt.pmtiles yarn bench bench/archive.bench.ts
```

Measured on 2026-11-28, AMD Ryzen 7 5800X (8 cores, 16 threads), whole Poland archives from Planetiler, one run per
case:

| Archive | 1 thread | 4 threads | 8 threads | 16 threads | previous script |
| --- | --- | --- | --- | --- | --- |
| `poland.pmtiles` (MVT) | 64.3 s | 11.5 s | 7.5 s | 7.5 s | 13.4 s |
| `poland-mlt.pmtiles` (MLT) | 111.4 s | 24.7 s | 18.2 s | 17.5 s | 20.8 s |

The MVT reader decodes the first 5,000 tiles of `poland.pmtiles` in 8.3 s against 12.2 s for `@mapbox/vector-tile`
with a per-feature property loop.

## License

Apache-2.0
