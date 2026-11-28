# @mapka/tilestats — design

Date: 2026-11-28. Status: approved.

## Intent

Mapka needs statistics about every vector source it serves: per layer how many features, of which geometry, with
which attributes, which values those take and how often, and at which zooms. Two kinds of source need them:

- **Basemap archives.** Planetiler writes `vector_layers` but no stats. Today `basemap/osm/tilestats.mjs` decodes every
  unique tile of the PMTiles archive (MLT or MVT, gzip) in worker threads and `pmtiles edit` writes tippecanoe-style
  `tilestats` back. Poland takes 18 s on 16 threads; the planet is the case that matters.
- **User datasets.** Each dataset's features live in a PostGIS table `acc_<accountId>.d_<datasetId>`. When a user
  uploads data, the API should produce the same stats from those rows, both by widening the stored stats with what
  one import or edit wrote (as `widenDatasetMetadata` does for `propSchema` and `geometryTypes`) and by recomputing
  from scratch over the whole table.

The readers are agents and people: the assistant (`app/packages/api/src/assistants/services/mapSources.ts`), the
tileset metadata page (`app/packages/app/src/routes/app/tileset/Metadata.tsx`) and the style editor's source-layer
highlighting (`app/packages/style-editor/src/utils/highlight.ts`).

The tippecanoe `tilestats` format serves them badly, so this package defines its own format, **vectorstats**, and
supports only that. Tippecanoe `tilestats` are being removed from Mapka's repositories; the app's readers move to
vectorstats (see App follow-ups). Why tilestats fall short:

- The assistant strips every value from `tilestats` to save context, so an agent sees attribute names and types but
  not that `class` takes `motorway` or `primary`, and guesses filter values.
- The values tippecanoe keeps are the alphabetically smallest 100: for `name` they all start with "A", and nothing
  says which values are common.
- Nothing says at which zooms a layer or attribute appears, which is what a style most needs: Planetiler drops
  attributes at low zooms, and a filter on them there silently shows nothing.
- Nothing says how often an attribute is filled in, so a style cannot tell that `name:pl` needs a fallback.

The library replaces `osm/tilestats.mjs` and is published to npm as a public, reusable package.

## Goals

- A documented, versioned vectorstats format with a JSON Schema, useful to agents and people as described above.
- One ESM library, Node ≥ 26 only, with one entry point that takes a file path or a stream of features and
  dispatches internally:
  ```ts
  import { tilestats } from "@mapka/tilestats";
  const stats = await tilestats("planet.pmtiles", { threads: 16 }); // format from the extension
  const rows = await tilestats(rowsFromPostgis());                   // AsyncIterable<Feature>, main thread
  stats.vectorstats(); stats.toJSON();
  ```
- As fast as the hardware allows on tile inputs, across a user-configurable number of threads.
- A mergeable, serialisable stats state, so callers can widen stored stats without rescanning.
- A CLI that `basemap/osm/build.bash` uses instead of `tilestats.mjs`.

## Non-goals

- A public backend or plugin contract. Formats are internal modules behind `tilestats()`; adding one is a change to
  this package.
- Browser, Deno or Bun support. Node 26 APIs (`node:sqlite`, `zlib` zstd, `worker_threads`) are used freely.
- Tippecanoe / mapbox-geostats `tilestats` output, in any form. Only vectorstats is produced.
- Database drivers. The library never talks to PostGIS; the API builds the feature stream.
- Writing stats back into an archive. `pmtiles edit` keeps doing that.
- Raster tiles, geometry statistics (bounds, areas, vertex counts), numeric histograms or quantiles.
- Narrowing on delete. Widening never removes values, attributes or geometry types, exactly like
  `widenDatasetMetadata`; a from-scratch run is how stats shrink and counts become exact again.
- In v1: single tile files (`.mvt`, `.pbf`, `.mlt`), streams of raw tile buffers and directories of tiles
  (`z/x/y.mvt`). Nothing in Mapka produces loose tiles; archives and feature streams are the inputs.
- In v1: Rust, WebAssembly or native decoders. TypeScript first; a Rust decoder for one format (upstream has
  `rust/mlt-core`) is revisited only after profiling shows where the time goes, and would slot in behind the internal
  `tileDecoder` without changing the API.

## Anti-goals

These would make it a failure even if it produced stats:

- **Global side effects on import.** `tilestats.mjs` calls `module.registerHooks` to work around `@maplibre/mlt`
  publishing extensionless ESM imports. A library must not change module resolution for its host process.
- **Output that depends on thread count or scheduling.** The same input must give byte-identical JSON with 1 thread or
  64, and `merge(stats(A), stats(B))` must equal `stats(A ∪ B)`.
- **Feature-only callers paying for tile decoders.** Passing a feature stream must not load `pmtiles`, `pbf` or
  `@maplibre/mlt`: the format modules are imported lazily by the dispatcher.
- **A format too big for an agent's context.** A layer's vectorstats must stay readable by an agent after the caller
  trims `top` and `examples`; nothing else in it grows with the data.

## Constraints

- Node ≥ 26 (`.node-version` 26.13.1 in basemap). ES2025.
- `@maplibre/mlt` 1.3.0 is the latest release and its `dist/` uses extensionless relative imports, so plain Node cannot
  import it. Upstream issue maplibre/maplibre-tile-spec#1709 is open with no fix.
- Workers cannot receive functions: the code a worker runs is a module it imports by URL.
- The basemap builds Planetiler MLT with gzip; other producers may use MVT, brotli, zstd or no compression.

## Approaches

Considered:

- **A. One entry point that dispatches by input (picked).** `tilestats(input, options)` takes a path or a feature
  stream. A path goes to the tile source for its extension, a stream to the features source. Every input feeds
  the same stats core; the core owns the pool, scheduling and merging.
- **B. Explicit format functions** (`tilestats(pmtiles(path))`). No dispatch, but every caller does what the library
  should do for them.
- **C. Everything as a stream of tile buffers** transferred to workers. Simplest model, but the main thread does all
  I/O and the planet means millions of `postMessage` calls; workers reading their own byte ranges, as today, is
  faster.

The user picked A, and then narrowed it: no public backends or subpath exports, just `tilestats()` dispatching to
internal per-format code. Then simplified it further: the inputs differ only in how features are fed in, so a tile
format is a source that lists and reads tiles, one shared worker decodes them, and single tile files are dropped.

For the output, the user chose to define our own format and to drop tippecanoe's entirely.

## The vectorstats format, version 1

The package ships it as `SPEC.md` and `schema/vectorstats-1.json`.

```json
{
  "version": 1,
  "layers": [{
    "layer": "transportation",
    "count": { "4": 812, "10": 96000, "14": 1234567 },
    "geometry": { "LineString": 1200000, "Polygon": 34567 },
    "attributes": [{
      "attribute": "class",
      "present": { "4": 812, "10": 96000, "14": 1234000 },
      "type": "string",
      "types": { "string": 1234000 },
      "values": { "exact": true, "distinct": 23, "top": [["motorway", 50211], ["primary", 40000]] }
    }, {
      "attribute": "layer",
      "present": { "12": 30000, "14": 52000 },
      "type": "number",
      "types": { "number": 52000 },
      "min": -2,
      "max": 5,
      "integer": true,
      "values": { "exact": true, "distinct": 9, "top": [[0, 40000], [1, 9000]] }
    }, {
      "attribute": "name",
      "present": { "8": 9000, "14": 640000 },
      "type": "string",
      "types": { "string": 640000 },
      "values": { "exact": false, "distinct": 182000, "examples": ["Aleja Jana Pawła II", "Aleje Jerozolimskie"] }
    }]
  }]
}
```

Rules:

- **Layer `count` and attribute `present`** are the only per-zoom numbers. From tiles each is an object keyed by zoom
  (ascending): features of the layer, or features carrying the attribute, in the tiles of that zoom. A feature split
  across tiles counts once per tile, but only within its zoom. From features each is a plain number of rows. Which
  form a reader gets tells it which kind of input it was; there is no separate label. The keys of `present` are the
  zooms an attribute appears at.
- **Every other count is a total over the input**, summed over zooms for tiles: `geometry`, `types` and the counts in
  `top`. They are for ratios ("97 % LineString"), not absolute sizes.
- **`geometry`**: features per type, Multi* folded into its single form. Types never seen are absent.
- **`type`** is the attribute's kind and the discriminator of its shape: `string`, `number`, `boolean` or `json` when
  every value has that kind (numbers and bigints are both `number`), else `mixed`. A `number` attribute always has
  `min`, `max` and `integer`; a `mixed` attribute has them exactly when some of its values are numbers or bigints;
  `string`, `boolean` and `json` attributes never have them.
- **`types`**: values per type among `string`, `number`, `bigint`, `boolean`, `json`. `null` and missing values count
  as absent, not as a type. It is present on every attribute: it is where a reader tells bigints from numbers.
- **`bigint`** values are integers outside the safe range (beyond ±(2^53 − 1)) that arrive as exact 64-bit integers:
  MLT `INT_64`/`UINT_64` columns and integers inside `MAP` values, MVT `int`/`uint`/`sint` values read as 64 bits, and
  `bigint`s in a feature stream. The type follows the value, not the wire encoding: a 64-bit integer inside the safe
  range is a `number`, so the same data encoded as MVT or MLT gives the same stats. A JS `number` is always a
  `number`, even when it is a large integer. In the JSON output a bigint is written as a JSON number with all its
  digits (`JSON.rawJSON`), so the file is exact; a reader using plain `JSON.parse` gets the nearest double, and one
  that needs the digits reads them with the reviver's `context.source`.
- **`json`** values are objects and arrays: MLT `MAP` columns, and dataset props of `propSchema` type `json`, which
  come out of `jsonb` as objects. Each is counted as its canonical JSON text, object keys sorted at every level, so
  equal values count as one whatever their key order. In `top` and `examples` it appears as that text, truncated like
  any string. Keys inside nested values get no stats in version 1.
- **`values`** describes the distinct values and is itself discriminated by **`exact`**. `distinct` is the number of
  distinct values. When it is at most `maxDistinct` (1000), `exact` is true, every value was counted exactly, and
  `top` holds the `maxTop` (100) most frequent with their counts, ordered by count descending, then by value. Above
  `maxDistinct`, `exact` is false, `distinct` is a HyperLogLog estimate, and `examples` holds the `maxExamples` (10)
  smallest values instead of `top`.
- **Value order** where order matters (ties in `top`, `examples`): booleans, then numbers and bigints together
  numerically, then strings by code unit, then json by its canonical text by code unit. A string and a json value with
  the same text are distinct values. Strings are truncated to `maxStringLength` (256) before anything else sees them.
- **`min`, `max`, `integer`**: taken over the numbers and bigints exactly (a bigint bound is written with all its
  digits); `integer` is true when every number is an integer (bigints always are). When they appear is set by `type`.
- **json text** holds bigints inside it with all their digits too, so a json value's canonical text is exact.
- **Limits**: at most `maxAttributes` (1000) attributes per layer, the smallest names kept. Layers and attributes are
  sorted by name.
- With `sample`, every count covers the sampled tiles only.

## Design

### Public API

```ts
// @mapka/tilestats
export function tilestats(input: Input, options?: Options): Promise<Stats>;

export class Stats {
  static merge(...stats: Stats[]): Stats;
  static fromJSON(json: StatsJSON): Stats;
  toJSON(): StatsJSON;              // the state, for storing and later widening
  vectorstats(): VectorStats;       // the format above
}

type Input =
  | string | URL                                  // .pmtiles, .mbtiles
  | AsyncIterable<Feature> | Iterable<Feature>;   // decoded features

interface Feature {
  layer: string;
  geometry: GeometryType | null;                  // GeoJSON type name
  properties: Record<string, Value>;
}
type GeometryType = "Point" | "MultiPoint" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon";
type Value = string | number | boolean | bigint | null | undefined | JsonObject | JsonArray;

interface Options {
  threads?: number;               // default availableParallelism(); 1 runs inline, no workers
  sample?: false | { fullMaxZoom: number; perZoom: number };   // archives; CLI --sample = { 10, 20_000 }
  limits?: Partial<Limits>;
  signal?: AbortSignal;           // terminates workers, rejects with the abort reason
  onProgress?: (progress: { done: number; total?: number }) => void;
}

interface Limits {
  maxAttributes: number;          // per layer, 1000
  maxDistinct: number;            // exact counting up to here, 1000
  maxTop: number;                 // 100
  maxExamples: number;            // 10
  maxStringLength: number;        // 256
}
```

The exported types are `Input`, `Feature`, `GeometryType`, `Value`, `Options`, `Limits`, `StatsJSON` and
`VectorStats` (with its layer and attribute types); nothing else is public. Merging states collected with different limits is an error.

### Widening in the API

```ts
const added = await tilestats(rowsOfImport(importId));
const widened = Stats.merge(Stats.fromJSON(dataset.statsState), added);
// store widened.toJSON() as the state and widened.vectorstats() as the metadata
```

Widening applies to both callers of `widenDatasetMetadata`: imports (`store/import/run.ts`) and edits
(`store/edits/service.ts`). The library is not affected by which one calls it.

`merge` adds counts, so after an import or edit that updated, restated or deleted rows, every count of a widened
state (`count`, `present`, `geometry`, `types`, `top`) is an upper bound, not the table's. The API writes `count(*)`
of the table into the layer `count`; the other counts stay upper bounds until a from-scratch run, which the API can
schedule (after N widenings, or nightly). The library adds no API for this.

From scratch is `tilestats(rowsOfTable(datasetId))`.

### Stats state

Per layer: the count (per zoom for tiles), the count per geometry type, and up to `maxAttributes` attributes. Per
attribute: `present` (per zoom for tiles), counts per type, number min, max and an all-integer flag, and either an
exact value-to-count map (while distinct values ≤ `maxDistinct`) or, past that, a HyperLogLog sketch plus the
`maxExamples` smallest values. On the crossing, the exact map's values feed the sketch and the examples, and the map is
dropped.

Every rule is order-independent: exact maps add, sketches merge by register maximum, smallest-k sets merge to the
smallest k of the union, and whether an attribute crosses `maxDistinct` depends only on the union's distinct values.
So `merge` is associative and commutative and equals one pass over both inputs. Property tests cover this.

A `bigint` inside the safe range becomes a `number` on entry, at the top level and inside json values; outside it,
it stays a `bigint` (MLT decodes every `INT_64` column and every integer inside `MAP` values as `bigint`, whatever its
size). `null` and `undefined` are skipped. Plain objects
(including the prototype-less ones `@maplibre/mlt` builds with `Object.create(null)`) and arrays are `json` values,
canonicalised once on entry. Any other value (a `Date`, a `Map`, a `Buffer`, a class instance, a non-finite number) is
a `TypeError` naming the layer and attribute. None of the inputs produce one: MVT values are scalars, MLT builds plain
objects and arrays, and dataset props are one `jsonb` column, so `postgres` hands back only JSON values, with dates as
the ISO strings they are stored as. A `TypeError` therefore means the caller selected something other than `props`
(a `timestamptz` column such as `updated_at` arrives as a `Date`) and should convert it at its edge.

`toJSON` is versioned (`{ version: 1, limits, layers: … }`, sketches as base64), and `fromJSON` rejects unknown
versions. Unlike the output, the state writes bigints as tagged strings, not raw JSON numbers: the API stores it in
`jsonb` and `postgres` reads it back with `JSON.parse`, which would round them to doubles.

### Dispatch and sources

Every input ends up calling the same internal sink on `Stats`: a layer's `addFeature(geometry, zooms)` and an
attribute's `add(value, zooms)`. Inputs differ only in how they get there.

`tilestats()` looks at the input:

| Input | Source | Notes |
|---|---|---|
| path ending `.pmtiles` | `sources/pmtiles.ts` | PMTiles v3. Walks root and leaf directories, lists each stored tile once per zoom it appears at (repeated tiles share an offset; a tile repeated across zooms counts in each), honours `sample`. Tile compression from the header: none, gzip, brotli, zstd. Tile type MVT or MLT; anything else throws. |
| path ending `.mbtiles` | `sources/mbtiles.ts` | `node:sqlite`, no dependency. Tile format from the `metadata` table (`pbf` or `mlt`), gzip sniffed per tile. Deduplicated through the `images` table when the file uses the `map`/`images` layout. Honours `sample`. |
| iterable or async iterable | `sources/features.ts` | Main thread only. |

Any other input is an error naming the extension or the input's type. A file whose content does not match its
extension fails in its source with the path in the message.

A **tile source** (an internal convention, not an exported type) opens an archive by path and has two operations:
`list()`, which returns serialisable refs to every stored tile with its zooms and size, and `read(refs)`, which yields
each tile's decompressed bytes. The main thread lists; each worker opens the same source by path and reads the refs
it is handed. One shared worker turns bytes into stats with the decoder `tileDecoder(format)` loads once (MVT, or the
vendored MLT). Sources and decoders are imported with dynamic `import()`, so a features-only caller never
loads them.

The features source adds features on the main thread through the same sink, because cloning rows into workers would
cost more than counting them. `threads` does not apply to it. Tile decoders do not build `Feature` objects: they
normalise each value once per layer and tile, then count per feature, which is where their speed comes from.

### Pool and scheduling

- Workers start once per `tilestats` call and pull chunks from a queue on demand, instead of today's static split by
  tile count, which leaves threads idle because z14 tiles vary widely in size.
- A chunk is a run of tiles adjacent in file order, about a fixed number of compressed bytes, so reads stay sequential.
- Each worker keeps one `Stats` for all its chunks and posts its state once at the end. The main thread merges.
  Because merging is order-independent, order of completion does not matter.
- Workers keep their file handle (or SQLite connection) open across chunks.
- `threads: 1` runs the decoder inline, which tests and small inputs use.
- A worker error rejects the call and terminates the rest. `signal` does the same with its reason.

### Decoders

- **MVT:** a custom reader on `pbf` that reads each layer's keys and values once, then per feature only the geometry
  type and the tag index pairs, never geometry. It replaces `@mapbox/vector-tile`, which builds a properties object
  per feature. The reader must be shown faster than `@mapbox/vector-tile` on the Poland archive before it replaces it.
  It reads `int_value`, `uint_value` and `sint_value` as exact 64-bit integers (pbf's varint reader rounds past 2^53),
  as a number when safe and a bigint otherwise. Values are read once per layer, so this costs nothing per feature.
- **MLT:** `decodeTile` from `@maplibre/mlt`, read column by column as `tilestats.mjs` does. `MAP` columns decode to
  objects and arrays and are counted as `json` (`tilestats.mjs` records them as `"[object Object]"`). It decodes
  geometry too.
  Skipping that is upstream work (maplibre/maplibre-tile-spec#312) and out of scope.
- **`@maplibre/mlt` packaging:** bundle it into `dist/vendor/mlt.js` at build time (esbuild, ESM, its MIT/Apache-2.0
  license notice kept), and import that file. Also open an upstream PR implementing option (a) of #1709 (`.js`
  extensions in source plus a lint rule). Drop the vendored copy once a release fixes it.

### CLI

`tilestats <file> [--threads N] [--sample] [--metadata]` writes vectorstats JSON to stdout. With `--metadata`
(PMTiles and MBTiles) it writes the archive's JSON metadata with the `vectorstats` key set and any `tilestats` key
removed, which is what `pmtiles edit` takes. Progress goes to stderr.

`basemap/osm/build.bash` then runs `npx @mapka/tilestats@<pinned> --metadata "$AREA.pmtiles" > "$AREA.metadata.json"`,
and `osm/tilestats.mjs`, `osm/package.json` and `osm/package-lock.json` are deleted, with the README updated.

### App follow-ups (outside this package)

Listed so the plan for the app can pick them up; none blocks this package:

- `@project/common` replaces the `TileStats` types with `VectorStats` (or imports them from the package), and
  PMTiles metadata and tileset version metadata carry `vectorstats` instead of `tilestats`.
- The assistant reads `vectorstats`, trimming `top` and `examples` to what fits, instead of stripping `tilestats`
  values.
- The metadata page shows zoom ranges, `present` and `top`.
- The style editor's highlighting and `tileset/utils/example.ts` read `vectorstats.geometry`.
- Tilesets built by tippecanoe in Dagster get vectorstats from this package instead of tippecanoe's `tilestats`.
- The dataset row stores the stats state for widening, and the API corrects the layer count from `count(*)`.

### Repository and tooling

A standalone repo at `Mapka/tilestats` (GitHub `mapka-dev/tilestats`), one package at the repo root (no workspace),
on the same tooling as `sdk`: yarn 4, TypeScript (`typescript6` and `@typescript/native`), `@chyzwar/tsconfig`, Biome
with `@chyzwar/biome-config`, Vitest, `@chyzwar/runner`, conventional commits, lerna-lite `version` and `publish` from
GitHub Actions on merge to `master` (`packages: ["."]`). Published as `@mapka/tilestats` under Apache-2.0 (the license
of `@mapka/maplibre-gl-sdk`).

```
src/
  index.ts  tilestats.ts  types.ts  cli.ts
  stats/     limits  value  hll  counts  geometry  attribute  layer  stats  output
  sources/   source  features  pmtiles  mbtiles      ← list() + read()
  decode/    decompress  protobuf  mvt  mlt  tile     ← tileDecoder()
  run/       sample  pool  worker
  <area>/__tests__/   tests; __tests__/helpers/ test helpers
schema/  scripts/  vendor/  SPEC.md
```

`package.json`: `"type": "module"`, `"engines": { "node": ">=26" }`, `"sideEffects": false`, a single `.` export,
`./schema/vectorstats-1.json`, plus `bin`. `tsc` emits JS and `.d.ts` into `dist/`, because Node does not strip types
inside `node_modules`.

### Testing

- Unit tests for `Stats`: limits, the exact-to-estimate crossing, `top` ordering and ties, `examples`, type mixing,
  json canonicalisation (key order, nesting, truncation, a string and a json value with the same text), bigints
  (safe ones becoming numbers, ordering and min/max across numbers and bigints, exact digits in the output and in a
  state round trip, the same data as MVT and as MLT giving the same stats),
  per-zoom counts, the `TypeError` cases, `toJSON`/`fromJSON` round trip, merging states with different limits.
- Property tests: `merge` associative and commutative, and `merge(stats(A), stats(B))` equals `stats(A ∪ B)` over
  random feature sets, including ones that cross `maxDistinct` only in the union.
- Every vectorstats output validates against `schema/vectorstats-1.json`.
- Small PMTiles and MBTiles fixtures (MVT and MLT, each compression, more than one zoom, an MLT `MAP` column) built by
  test helpers with `encodeTile` and a minimal MVT encoder, so no binary fixtures are checked in beyond what helpers
  cannot produce.
- Output with `threads: 1` equals output with several threads on every fixture.
- Dispatch: each extension reaches its source, unknown extensions and non-iterables are rejected, a features-only
  call does not load the tile sources or decoders.
- `vitest bench` suites, not run in CI, over `basemap/osm/poland.pmtiles` and `poland-mlt.pmtiles`, reporting time per
  thread count against `tilestats.mjs`. The attribute names must match `tilestats.mjs` exactly.

## Left to the builder

- Chunk byte target, and when to run inline even with `threads > 1` because an input is tiny.
- How the pool hands chunks to workers (message per chunk or batched, `SharedArrayBuffer` or not).
- How the PMTiles directory is parsed: the `pmtiles` package's helpers or a small reader of our own.
- HyperLogLog precision (a few KB per estimated attribute in the state) and its hash; the hash must be fixed for the
  format version, because stored sketches merge with new ones.
- The data structures for exact counts and smallest-k sets.
- How often `onProgress` fires.
- The internal shape of a tile source and of the tile decoders, tuned for speed.
- Error message wording.

## Calls made without asking

Marked here so they can be checked:

- The format's name, `vectorstats`, and its key in archive metadata.
- Only layer `count` and attribute `present` are per zoom; `geometry`, `types` and `top` counts are totals, to keep a
  layer small enough for an agent.
- Exact counts up to 1000 distinct values, then a HyperLogLog estimate with 10 examples; `top` holds 100.
- `json` values counted as canonical JSON text with sorted keys; no stats on nested keys in v1; `Date`, `Map` and
  other non-JSON values stay a `TypeError`.
- `bigint` is a type by value (outside the safe range only), so MVT and MLT of the same data agree; written as exact
  JSON numbers in the output and as tagged strings in the state.
- Widened counts are upper bounds until a from-scratch run; the API fixes the layer count from `count(*)`.
- Dispatch by file extension, not magic bytes.
- Streams of raw tile buffers dropped from v1; the only stream input is features.
- Feature input uses GeoJSON geometry type names; the API maps PostGIS `GeometryType()` (`'MULTIPOLYGON'`) itself.
- `threads: 1` means inline; feature streams ignore `threads`.
- `@maplibre/mlt` vendored into `dist` until upstream fixes #1709, plus an upstream PR.
- A custom MVT reader instead of `@mapbox/vector-tile`, conditional on the benchmark.
- MBTiles is in v1; single tile files and directories of tiles are not.
- The package and its entry point keep the name `tilestats`.
- Apache-2.0, `@mapka/tilestats`, standalone repo with `sdk`'s tooling and release flow.
- The CLI's `--metadata` mode, and `build.bash` running a pinned version through `npx`.
