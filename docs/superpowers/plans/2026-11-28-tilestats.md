# @mapka/tilestats Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A published ESM library and CLI, `@mapka/tilestats`, that computes vectorstats from PMTiles archives,
MBTiles archives or a stream of features, across worker threads, with a mergeable state for widening.

**Architecture:** A deterministic, mergeable `Stats` core (values, HyperLogLog, attributes, layers) with one output,
vectorstats. Every input feeds the same sink on `Stats` (`layer.addFeature`, `attribute.add`). Feature streams feed
it on the main thread. An archive is a tile source with `list()` (serialisable refs with zooms and sizes) and
`read(refs)` (decompressed bytes); the main thread lists, each worker reopens the source by path, decodes bytes with
the shared `tileDecoder(format)`, fills one `Stats`, and posts its `StatsJSON` for the main thread to merge.

**Tech Stack:** Node ≥ 26, TypeScript (type stripping in dev, `tsc` emit for publish), yarn 4, Biome, Vitest,
fast-check, Ajv (2020-12), esbuild (vendoring `@maplibre/mlt`), `node:sqlite`, `node:zlib`, `worker_threads`.

**Spec:** `docs/superpowers/specs/2026-11-28-tilestats-design.md`

## Global Constraints

- Node `>=26` in `engines`; `.node-version` `26.13.1`; CI on Node 26. ES2025.
- Runtime dependencies: `zod` `^4.6.7` (schemas, types, validation, JSON Schema) and `murmurhash` `2.0.1` (the
  HyperLogLog hash) only. `@maplibre/mlt` `1.3.0` (exact) is a devDependency, bundled by esbuild into `vendor/mlt.js`
  with its license kept; nothing imports `@maplibre/mlt` at runtime. `pbf` and `@mapbox/vector-tile` are
  devDependencies (test encoder, benchmark) only.
- No global side effects: no `module.registerHooks`, no prototype patching, `"sideEffects": false`.
- `src/index.ts`, `src/tilestats.ts` and `src/sources/features.ts` statically import only `stats/*` and `types.ts`.
  Tile sources, decoders, `run/*` and `vendor/mlt.js` are reached through dynamic `import()` only.
- Inputs: `.pmtiles`, `.mbtiles`, feature streams. No single tile files. No tippecanoe `tilestats` in any form. The
  package and entry point are named `tilestats`.
- Output is byte-identical for any `threads` value; `merge` is associative and commutative and equals one pass.
- Default limits: `maxAttributes` 1000, `maxDistinct` 1000, `maxTop` 100, `maxExamples` 10, `maxStringLength` 256.
- Format version `1` for both vectorstats and `StatsJSON`. The HyperLogLog hash and precision are part of version 1
  and never change within it.
- Source imports use `.ts` extensions; `tsc` uses `rewriteRelativeImportExtensions`. The only module URL handed to a
  worker, `run/worker`, takes the extension of `import.meta.url` (`.ts` in dev, `.js` in `dist`).
- One package at the repo root `Mapka/tilestats`, no workspace, `sdk`'s tooling otherwise. Paths are relative to the
  repo root.
- Apache-2.0, `"publishConfig": { "access": "public" }`, conventional commits, lerna-lite release on merge to `master`.
- Comments only for non-obvious edge cases; behaviour is documented by descriptively named tests.

## Review Focus

1. **NaN or ±Infinity in a tile value** (MVT `double`/`float`, MLT `DOUBLE`/`FLOAT`): skipped as absent, never a
   crash and never `null` in the output. In a feature stream it stays a `TypeError` (the caller controls that data).
   Tests in Task 7 and Task 8.
2. **Truncation at `maxStringLength` inside a surrogate pair**: the result never ends in a lone surrogate. Test in
   Task 1.
3. **Empty inputs** (empty feature stream, archive with zero tiles): resolve to `{ version: 1, layers: [] }`, not an
   error. Tests in Task 6 and Task 9.
4. **Merging incompatible states** (different limits, per-zoom with plain counts, unknown version): a clear error,
   never silently mixed counts. Tests in Task 4.
5. **A corrupt tile or a missing archive**: the call rejects with the path in the message, and no worker keeps the
   process alive. Tests in Task 9 (inline) and Task 10 (pool).

---

## File Structure

```
package.json, lerna.json, biome.json, tsconfig.json, vitest.config.ts, runner.config.ts,
.yarnrc.yml, .node-version, .gitignore, LICENSE, README.md, SPEC.md, .github/workflows/{checks,publish}.yaml
schema/vectorstats-1.json
scripts/vendor-mlt.ts            esbuild bundle of @maplibre/mlt → vendor/mlt.js (+ vendor/mlt.d.ts)
bench/archive.bench.ts           vitest bench: threads 1…N vs basemap/osm/tilestats.mjs
bench/mvt.bench.ts               vitest bench: custom MVT reader vs @mapbox/vector-tile
vendor/                          generated, gitignored, published
src/
  index.ts                       public exports
  types.ts                       public types
  tilestats.ts                   tilestats(): dispatch
  cli.ts                         bin
  stats/limits.ts                DEFAULT_LIMITS, resolveLimits
  stats/value.ts                 Val, normalize, compareVals, truncate, canonicalJson, tagged values
  stats/hll.ts                   murmur3, HyperLogLog
  stats/counts.ts                ZoomCounts
  stats/geometry.ts              SimpleGeometry, simpleGeometry()
  stats/attribute.ts             AttributeStats
  stats/layer.ts                 LayerStats
  stats/stats.ts                 Stats
  stats/output.ts                toVectorStats
  sources/source.ts              TileRef, TileSource, SourceKind, openSource
  sources/features.ts            collectFeatures
  sources/pmtiles.ts             PMTiles source
  sources/mbtiles.ts             MBTiles source
  decode/decompress.ts           Compression, decompress, isGzip
  decode/protobuf.ts             Reader
  decode/mvt.ts                  addMvtTile
  decode/mlt.ts                  addMltTile
  decode/tile.ts                 TileDecoder, tileDecoder(format)
  run/sample.ts                  sampleRefs
  run/pool.ts                    collectArchive
  run/worker.ts                  worker entry
  __tests__/helpers/             test helpers, excluded from the build
    mvt-encode.ts, pmtiles-write.ts, mbtiles-write.ts, arbitraries.ts, schema.ts
  <area>/__tests__/*.test.ts     tests
```

Tests live in a `__tests__` folder beside their source: `src/<area>/__tests__/<name>.test.ts`. Shared test helpers
live in `src/__tests__/helpers/`. Both are excluded from the build.

---

### Task 1: Repository scaffold and value normalisation

**Files:**
- Create: the root files listed above (README and SPEC come in later tasks), `scripts/vendor-mlt.ts` as a stub
- Create: `src/types.ts` (value-related types only for now), `src/stats/limits.ts`, `src/stats/value.ts`
- Test: `src/stats/__tests__/value.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export type GeometryType = "Point" | "MultiPoint" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon";
  export type Nested = string | number | bigint | boolean | null | Nested[] | { [key: string]: Nested };
  export type Value = string | number | boolean | bigint | null | undefined | Nested[] | { [key: string]: Nested };
  export type ValueType = "string" | "number" | "bigint" | "boolean" | "json";
  export interface Limits { maxAttributes: number; maxDistinct: number; maxTop: number; maxExamples: number; maxStringLength: number }
  ```
- Produces (`stats/limits.ts`): `DEFAULT_LIMITS: Readonly<Limits>`; `resolveLimits(partial?: Partial<Limits>): Limits`
  (throws `RangeError` unless every limit is a positive integer and `maxTop <= maxDistinct`).
- Produces (`stats/value.ts`):
  ```ts
  export interface Val { readonly type: ValueType; readonly key: string; readonly value: string | number | bigint | boolean }
  export function normalize(raw: unknown, maxStringLength: number): Val | undefined;
  export function compareVals(a: Val, b: Val): number;
  export function truncate(text: string, max: number): string;
  export function canonicalJson(value: object, maxStringLength: number): string;
  export type TaggedValue = string | number | boolean | { bigint: string } | { json: string };
  export function toTagged(val: Val): TaggedValue;
  export function fromTagged(tagged: TaggedValue): Val;
  ```
  Keys: `b0`/`b1`, `n` + `String(number)`, `i` + bigint digits, `s` + text, `j` + canonical text. `json` vals carry
  the canonical text as `value`; `bigint` vals carry the `bigint`.

- [ ] **Step 1: Scaffold the repo**

  `git init` in `Mapka/tilestats` on branch `master` (the spec and this plan are already there). Copy from
  `Mapka/sdk`, adapted: `.yarnrc.yml` (same keys, yarn 4.18), `.gitignore` (+ `vendor/`), `biome.json` extending
  `@chyzwar/biome-config/node.json`, `vitest.config.ts` with `test.include: ["src/**/__tests__/**/*.test.ts"]` and
  `test.benchmark.include: ["bench/**/*.bench.ts"]`, `runner.config.ts` with
  `lint`, `check`, `build`, `build:watch` tasks, `lerna.json` (sdk's, with `changelogHeaderMessage: "## @mapka/tilestats"`
  and `packages: ["."]`), `.github/workflows/checks.yaml` and `publish.yaml` (sdk's, Node `26`, no `Styles` step),
  Apache-2.0 `LICENSE`, `.node-version` `26.13.1`.

  `package.json` (one package, not private): name `@mapka/tilestats`, `version` `0.0.0`, `type` `module`, Apache-2.0,
  author `chyzwar`, `engines.node >=26`, `sideEffects: false`, `publishConfig.access public`, repository
  `mapka-dev/tilestats`, `exports`: `"."` → `{ "types": "./dist/index.d.ts", "default": "./dist/index.js" }` and
  `"./schema/vectorstats-1.json": "./schema/vectorstats-1.json"`, `bin: { "tilestats": "./dist/cli.js" }`,
  `files: ["dist", "vendor", "schema", "SPEC.md"]`, scripts `vendor: node scripts/vendor-mlt.ts`,
  `build: node scripts/vendor-mlt.ts && tsc --build`, `test: node scripts/vendor-mlt.ts && vitest run`,
  `bench: node scripts/vendor-mlt.ts && vitest bench --run`, `lint`, `check`.
  No `dependencies`. devDependencies: sdk's (Biome, biome-config, runner, lerna-lite trio, `@typescript/native`, the
  `typescript` alias, conventional-changelog, husky, lint-staged) plus `@chyzwar/tsconfig`, `vitest`, `fast-check`,
  `ajv`, `esbuild`, `pbf`, `@mapbox/vector-tile`, `@maplibre/mlt@1.3.0`, `@types/node@^26`. lerna-lite strips
  `devDependencies` and `scripts` on publish, as in sdk.

  `tsconfig.json`: extends `@chyzwar/tsconfig/lib.json`; `outDir`/`tsBuildInfoFile` under `${configDir}/dist`,
  `target` `ES2025`, `rewriteRelativeImportExtensions: true`, `exclude: ["src/**/__tests__/**"]`.

  `scripts/vendor-mlt.ts` exits 0 until Task 8 writes it.

  Run `yarn install && yarn lerna list` — expected: prints `@mapka/tilestats`. If lerna-lite does not find the root
  package with `packages: ["."]`, stop and report; do not move the package into a workspace.

- [ ] **Step 2: Write the failing tests** in `value.test.ts`:

  ```ts
  test("a safe bigint becomes a number", () => expect(normalize(5n, 256)).toEqual({ type: "number", key: "n5", value: 5 }));
  test("an unsafe bigint stays a bigint", () =>
    expect(normalize(2n ** 63n - 1n, 256)).toEqual({ type: "bigint", key: "i9223372036854775807", value: 2n ** 63n - 1n }));
  test("negative zero is zero", () => expect(normalize(-0, 256)?.key).toBe("n0"));
  test("null and undefined are absent", () => { expect(normalize(null, 256)).toBeUndefined(); expect(normalize(undefined, 256)).toBeUndefined(); });
  test("json sorts keys at every level and keeps bigint digits", () =>
    expect(normalize({ b: 1, a: [2n ** 70n, { d: true, c: null }] }, 256)?.value).toBe('{"a":[1180591620717411303424,{"c":null,"d":true}],"b":1}'));
  test("a prototype-less object is json", () =>
    expect(normalize(Object.assign(Object.create(null), { z: 1, a: 2 }), 256)?.value).toBe('{"a":2,"z":1}'));
  test.each([[new Date(0)], [new Map()], [Buffer.from("x")], [Number.NaN], [Infinity], [{ a: Number.NaN }], [{ a: undefined }], [[new Date(0)]]])(
    "%o is a TypeError", raw => expect(() => normalize(raw, 256)).toThrow(TypeError));
  test("strings are truncated to the limit", () => expect(normalize("x".repeat(300), 256)?.value).toHaveLength(256));
  test("truncation never splits a surrogate pair", () => expect(truncate(`${"a".repeat(255)}😀`, 256)).toBe("a".repeat(255)));
  test("json text is truncated like a string", () => expect((normalize({ a: "x".repeat(300) }, 256)?.value as string).length).toBe(256));
  test("a string and json with the same text are distinct", () => expect(normalize("[1]", 256)?.key).not.toBe(normalize([1], 256)?.key));
  test("values order booleans, numerics, strings, json", () => {
    const raw = [[], "b", 2n ** 60n, true, -1, "a", false, 3];
    const sorted = raw.map(v => normalize(v, 256)!).sort(compareVals).map(v => v.key);
    expect(sorted).toEqual(["b0", "b1", "n-1", "n3", "i1152921504606846976", "sa", "sb", "j[]"]);
  });
  test("tagged values round trip", () => {
    for (const raw of ["s", 1.5, true, 2n ** 63n, { a: 1 }]) {
      const val = normalize(raw, 256)!;
      expect(fromTagged(JSON.parse(JSON.stringify(toTagged(val))))).toEqual(val);
    }
  });
  test("resolveLimits rejects maxTop above maxDistinct", () => expect(() => resolveLimits({ maxDistinct: 5, maxTop: 6 })).toThrow(RangeError));
  ```

- [ ] **Step 3: Run** `yarn vitest run src/stats/__tests__/value.test.ts` — expected: FAIL, modules not found.

- [ ] **Step 4: Implement `types.ts`, `limits.ts`, `value.ts`**

  `truncate` cuts at `max` UTF-16 code units and drops one more unit when the last kept unit is a high surrogate.
  `canonicalJson` writes sorted keys, bigints (any size) as digits, rejects non-finite numbers, `undefined`, and
  anything that is not a plain object (prototype `Object.prototype` or `null`), array, string, finite number, bigint,
  boolean or `null`; the full text is then truncated. Strings compare by code unit (`<`), numerics with `<` across
  `number` and `bigint`.

- [ ] **Step 5: Run the tests** — expected: PASS. Run `yarn lint` — expected: no errors.

- [ ] **Step 6: Commit** `chore: scaffold @mapka/tilestats` and `feat(stats): normalise values` (two commits).

---

### Task 2: HyperLogLog

**Files:**
- Create: `src/stats/hll.ts`
- Test: `src/stats/__tests__/hll.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function murmur3(bytes: Uint8Array, length: number, seed: number): number; // MurmurHash3_x86_32, unsigned
  export class HyperLogLog {
    static readonly precision = 12;                 // 4096 registers
    add(key: string): void;
    merge(other: HyperLogLog): void;
    estimate(): number;
    toBase64(): string;
    static fromBase64(text: string): HyperLogLog;
  }
  ```

The hash, fixed for format version 1: UTF-8 encode the value key (`Val.key`) into a reused buffer; `h1 = murmur3(key, 0)`,
`h2 = murmur3(key, 0x9747b28c)`. Register index `h1 >>> 20`. Rank = 1 + leading zeros of the 52-bit word
`(h1 & 0xfffff) · 2^32 + h2` (so at most 53). Estimate: `α·m²/Σ2^-r` with `α = 0.7213 / (1 + 1.079 / m)`, and linear
counting `m·ln(m/zeros)` when the raw estimate is `≤ 2.5·m` and some register is zero.

- [ ] **Step 1: Write the failing tests**

  ```ts
  const utf8 = (s: string) => new TextEncoder().encode(s);
  test("murmur3 matches the reference vectors", () => {
    expect(murmur3(utf8(""), 0, 0)).toBe(0);
    expect(murmur3(utf8(""), 0, 1)).toBe(0x514e28b7);
    expect(murmur3(utf8("hello"), 5, 0)).toBe(0x248bfa47);
    const fox = utf8("The quick brown fox jumps over the lazy dog");
    expect(murmur3(fox, fox.length, 0)).toBe(0x2e4ff723);
  });
  test("estimates 100,000 distinct keys within 3 %", () => {
    const hll = new HyperLogLog();
    for (let i = 0; i < 100_000; i++) hll.add(`s${i}`);
    expect(Math.abs(hll.estimate() - 100_000) / 100_000).toBeLessThan(0.03);
  });
  test("adding a key twice changes nothing", () => { /* toBase64 equal after re-adding every key */ });
  test("merge equals one sketch over both inputs", () => { /* a: s0..s4999, b: s2500..s9999; merged.toBase64() === both.toBase64() */ });
  test("base64 round trips", () => { /* fromBase64(h.toBase64()).toBase64() === h.toBase64() */ });
  ```

  If a reference vector fails, the implementation is wrong: check it against SMHasher's `MurmurHash3_x86_32`, never
  change the expected value.

- [ ] **Step 2: Run** `yarn vitest run src/stats/__tests__/hll.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement `hll.ts`** as specified above (`Math.imul` for the 32-bit multiplies).
- [ ] **Step 4: Run the tests** — expected: PASS.
- [ ] **Step 5: Commit** `feat(stats): HyperLogLog with a fixed hash`.

---

### Task 3: Counts and attribute statistics

**Files:**
- Create: `src/stats/counts.ts`, `src/stats/attribute.ts`
- Test: `src/stats/__tests__/attribute.test.ts`

**Interfaces:**
- Consumes: `Val`, `compareVals`, `toTagged`, `fromTagged` (Task 1); `HyperLogLog` (Task 2); `Limits`.
- Produces:
  ```ts
  export type CountsJSON = number | Record<string, number>;
  export class ZoomCounts {                       // per zoom when zoomed, else one number
    constructor(zoomed: boolean);
    add(zooms: readonly number[] | null): void;   // +1 per zoom, or +1 when null
    merge(other: ZoomCounts): void;
    toJSON(): CountsJSON;
    static fromJSON(json: CountsJSON, zoomed: boolean): ZoomCounts;
  }
  export interface AttributeJSON {
    present: CountsJSON;
    types: Partial<Record<ValueType, number>>;
    integer: boolean;
    min?: TaggedValue; max?: TaggedValue;
    values?: [TaggedValue, number][];   // exact
    sketch?: string; examples?: TaggedValue[];   // estimated
  }
  export class AttributeStats {
    constructor(limits: Limits, zoomed: boolean);
    add(val: Val, zooms: readonly number[] | null): void;
    merge(other: AttributeStats): void;
    get exact(): boolean;
    distinct(): number;                  // exact size, or max(round(estimate), maxDistinct + 1)
    top(): [Val, number][];              // ≤ maxTop, count desc then compareVals; only when exact
    examples(): Val[];                   // ≤ maxExamples smallest; only when not exact
    readonly present: ZoomCounts;
    readonly types: Map<ValueType, number>;
    readonly min: Val | undefined; readonly max: Val | undefined; readonly integer: boolean;
    toJSON(): AttributeJSON;
    static fromJSON(json: AttributeJSON, limits: Limits, zoomed: boolean): AttributeStats;
  }
  ```
  Weight of one `add`: `zooms.length`, or 1 when `zooms` is null. `types`, `values` counts and `present` use it.
  Crossing: when the exact map grows past `maxDistinct`, every key goes into a new `HyperLogLog` and the
  `maxExamples` smallest into the examples, and the map is dropped; from then on each added value feeds both.
  `merge` of exact + exact unions the maps and crosses if the union is past `maxDistinct`; any estimated side merges
  sketches and examples. `min`/`max`/`integer` consider only `number` and `bigint` vals; `integer` starts true and
  goes false on a non-integer number.

- [ ] **Step 1: Write the failing tests**

  ```ts
  const L = resolveLimits({ maxDistinct: 3, maxTop: 2, maxExamples: 2 });
  const v = (raw: unknown) => normalize(raw, 256)!;
  const keys = (pairs: [Val, number][]) => pairs.map(([val, n]) => [val.key, n]);
  test("top is ordered by count, then by value, and capped at maxTop", () => {
    const a = new AttributeStats(L, false);
    for (const raw of ["b", "b", "a", "a", "c"]) a.add(v(raw), null);
    expect(keys(a.top())).toEqual([["sa", 2], ["sb", 2]]);
  });
  test("past maxDistinct the attribute is estimated with the smallest examples", () => {
    const a = new AttributeStats(L, false);
    for (const raw of ["d", "c", "b", "a"]) a.add(v(raw), null);
    expect(a.exact).toBe(false);
    expect(a.examples().map(x => x.key)).toEqual(["sa", "sb"]);
    expect(a.distinct()).toBeGreaterThanOrEqual(4);
  });
  test("an attribute crossing maxDistinct only in the union is estimated after merge", () => {
    const a = new AttributeStats(L, false), b = new AttributeStats(L, false), both = new AttributeStats(L, false);
    for (const raw of [1, 2]) { a.add(v(raw), null); both.add(v(raw), null); }
    for (const raw of [3, 4]) { b.add(v(raw), null); both.add(v(raw), null); }
    a.merge(b);
    expect(a.toJSON()).toEqual(both.toJSON());
  });
  test("a tile at two zooms counts once in each", () => {
    const a = new AttributeStats(L, true);
    a.add(v("x"), [10, 11]);
    expect(a.present.toJSON()).toEqual({ 10: 1, 11: 1 });
    expect(Object.fromEntries(a.types)).toEqual({ string: 2 });
    expect(keys(a.top())).toEqual([["sx", 2]]);
  });
  test("min and max span numbers and bigints exactly", () => {
    const a = new AttributeStats(resolveLimits(), false);
    for (const raw of [3, 2n ** 60n, -1.5, "s"]) a.add(v(raw), null);
    expect([a.min?.value, a.max?.value, a.integer]).toEqual([-1.5, 2n ** 60n, false]);
  });
  test("json round trip keeps an estimated attribute", () => { /* fromJSON(JSON.parse(JSON.stringify(a.toJSON()))).toJSON() deep-equals a.toJSON() */ });
  ```

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement `counts.ts` and `attribute.ts`** to the interface above. The examples set is a sorted array
  of at most `maxExamples` vals; skip a val not below the current last once full.
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** `feat(stats): attribute statistics`.

---

### Task 4: Layers and `Stats`

**Files:**
- Create: `src/stats/geometry.ts`, `src/stats/layer.ts`, `src/stats/stats.ts`
- Test: `src/stats/__tests__/stats.test.ts`

**Interfaces:**
- Consumes: Task 1–3.
- Produces:
  ```ts
  export type SimpleGeometry = "Point" | "LineString" | "Polygon";
  export function simpleGeometry(type: unknown): SimpleGeometry | null; // GeometryType folded; null for null; TypeError otherwise
  export interface LayerJSON { count: CountsJSON; geometry: Partial<Record<SimpleGeometry, number>>; attributes: Record<string, AttributeJSON> }
  export class LayerStats {
    readonly count: ZoomCounts; readonly geometry: Map<SimpleGeometry, number>;
    readonly attributes: Map<string, AttributeStats>;
    addFeature(geometry: SimpleGeometry | null, zooms: readonly number[] | null): void;
    attribute(name: string): AttributeStats | undefined;  // undefined when the name falls outside maxAttributes
    merge(other: LayerStats): void;
  }
  export interface StatsJSON { version: 1; limits: Limits; zoomed: boolean; layers: Record<string, LayerJSON> }
  export class Stats {
    /** @internal */ constructor(limits: Limits, zoomed: boolean);
    readonly limits: Limits; readonly zoomed: boolean;
    /** @internal */ layer(name: string): LayerStats;
    static merge(...stats: Stats[]): Stats;   // Error on zero arguments, different limits or different zoomed
    static fromJSON(json: unknown): Stats;    // validates shape; Error on version !== 1
    toJSON(): StatsJSON;
  }
  ```
  `layer.addFeature` and `attribute(name).add(val, zooms)` are the sink every input uses. `geometry` counts use the
  same weight as attributes. Attribute cap: the kept set is always the `maxAttributes` smallest names seen; a new
  name when full either evicts the current largest or is dropped (with every later occurrence of it). `merge` unions
  then trims the same way. `toJSON` writes layers and attributes in name order.

- [ ] **Step 1: Write the failing tests**

  ```ts
  test("maxAttributes keeps the smallest names whatever the order", () => {
    for (const order of [["c", "a", "b"], ["a", "b", "c"], ["b", "c", "a"]]) {
      const s = new Stats(resolveLimits({ maxAttributes: 2 }), false);
      const layer = s.layer("l");
      for (const name of order) layer.attribute(name)?.add(normalize(1, 256)!, null);
      expect(Object.keys(s.toJSON().layers.l.attributes)).toEqual(["a", "b"]);
    }
  });
  test("multi geometries fold into their single type", () => expect(simpleGeometry("MultiPolygon")).toBe("Polygon"));
  test.each([["MULTIPOLYGON"], ["GeometryCollection"], [3]])("geometry %o is a TypeError", g => expect(() => simpleGeometry(g)).toThrow(TypeError));
  test("merging states with different limits fails", () =>
    expect(() => Stats.merge(new Stats(resolveLimits(), false), new Stats(resolveLimits({ maxTop: 5 }), false))).toThrow(/limits/));
  test("merging per-zoom with plain counts fails", () =>
    expect(() => Stats.merge(new Stats(resolveLimits(), true), new Stats(resolveLimits(), false))).toThrow(/zoom/));
  test("an unknown state version fails", () => expect(() => Stats.fromJSON({ version: 2 })).toThrow(/version/));
  test("the state survives jsonb and keeps bigints exact", () => {
    const s = new Stats(resolveLimits(), false);
    s.layer("l").attribute("id")?.add(normalize(2n ** 63n - 1n, 256)!, null);
    const text = JSON.stringify(s.toJSON());
    expect(text).toContain('{"bigint":"9223372036854775807"}');
    expect(Stats.fromJSON(JSON.parse(text)).toJSON()).toEqual(s.toJSON());
  });
  ```

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement `geometry.ts`, `layer.ts`, `stats.ts`.**
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** `feat(stats): layers, Stats state and merge`.

---

### Task 5: The vectorstats output, schema and spec

**Files:**
- Create: `src/stats/output.ts`, `schema/vectorstats-1.json`, `SPEC.md`, `src/__tests__/helpers/schema.ts`
- Modify: `src/types.ts`, `src/stats/stats.ts` (add `vectorstats()`)
- Test: `src/stats/__tests__/output.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export type RawInteger = { readonly rawJSON: string };            // what JSON.rawJSON returns
  export type OutputValue = string | number | boolean | RawInteger;
  export type Counts = number | Record<string, number>;
  export interface VectorStatsAttribute {
    attribute: string; present: Counts; types: Partial<Record<ValueType, number>>;
    distinct: number; exact: boolean;
    top?: [OutputValue, number][]; examples?: OutputValue[];
    min?: number | RawInteger; max?: number | RawInteger; integer?: boolean;
  }
  export interface VectorStatsLayer { layer: string; count: Counts; geometry: Partial<Record<SimpleGeometry, number>>; attributes: VectorStatsAttribute[] }
  export interface VectorStats { version: 1; layers: VectorStatsLayer[] }
  ```
- Produces: `toVectorStats(stats: Stats): VectorStats` in `output.ts`, exposed as `Stats#vectorstats(): VectorStats`.

  Output values: `bigint` → `JSON.rawJSON(digits)`, `json` → its text, others as is. Attribute keys appear in this
  order: `attribute, present, types, distinct, exact, top | examples, min, max, integer`; `min`/`max`/`integer` only
  when the attribute has numerics. Layers and attributes in name order.

  `SPEC.md` states the format rules from the spec's "The vectorstats format, version 1" section, the HyperLogLog hash
  from Task 2, how counts differ between archive and feature inputs, and how to read bigints exactly (`JSON.parse`
  reviver `context.source`). `schema/vectorstats-1.json` is JSON Schema 2020-12 for `VectorStats`,
  `additionalProperties: false` throughout, `top` required and `examples` forbidden when `exact` is true, the reverse
  when false.

- [ ] **Step 1: Write the failing tests**

  ```ts
  test("vectorstats of a small layer", () => {
    const s = new Stats(resolveLimits(), true);
    const layer = s.layer("roads");
    layer.addFeature("LineString", [14]);
    layer.attribute("class")!.add(normalize("primary", 256)!, [14]);
    layer.attribute("id")!.add(normalize(2n ** 63n - 1n, 256)!, [14]);
    expect(JSON.parse(JSON.stringify(s.vectorstats()))).toEqual({ version: 1, layers: [{
      layer: "roads", count: { 14: 1 }, geometry: { LineString: 1 }, attributes: [
        { attribute: "class", present: { 14: 1 }, types: { string: 1 }, distinct: 1, exact: true, top: [["primary", 1]] },
        { attribute: "id", present: { 14: 1 }, types: { bigint: 1 }, distinct: 1, exact: true, top: [[9223372036854776000, 1]],
          min: 9223372036854776000, max: 9223372036854776000, integer: true },
      ] }] });
  });
  test("bigints are written with all their digits", () => {
    /* same stats: JSON.stringify(s.vectorstats()) contains '"top":[[9223372036854775807,1]]' and '"min":9223372036854775807' */
  });
  test("an estimated attribute has examples and no top", () => { /* maxDistinct 3, 4 distinct values → exact false, examples, no top key */ });
  test("json values appear as their canonical text", () => { /* { b: 1, a: 2 } → top [['{"a":2,"b":1}', 1]], types { json: 1 } */ });
  test("output validates against the schema", () => {
    /* a Stats with exact, estimated, json, bigint, per-zoom and plain-count layers; validateVectorStats returns true,
       errors printed on failure */
  });
  test("the schema rejects examples on an exact attribute", () => { /* hand-written object → false */ });
  ```

  `src/__tests__/helpers/schema.ts` exports `validateVectorStats` (Ajv 2020 over `schema/vectorstats-1.json`), validating
  `JSON.parse(JSON.stringify(x))`.

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement `output.ts`, wire `vectorstats()`, write `SPEC.md` and the schema.**
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** `feat: vectorstats format, schema and spec`.

---

### Task 2b: The HyperLogLog hash from `murmurhash`

Runs after Task 5. Replaces the hand-written MurmurHash3 with the npm package; the output is identical, so format
version 1 is unchanged.

**Files:**
- Modify: `package.json` (`dependencies: { "murmurhash": "2.0.1" }`), `src/stats/hll.ts`
- Test: `src/stats/__tests__/hll.test.ts`

**Interfaces:**
- `murmur3` is no longer exported from `hll.ts`. `HyperLogLog.add(key)` UTF-8 encodes the key into the reused buffer
  and hashes `buffer.subarray(0, written)` with `murmurhash.v3(bytes, 0)` and `murmurhash.v3(bytes, 0x9747b28c)`.
  Everything after the two hashes (index, rank, estimate, base64) is unchanged.

- [ ] **Step 1: Change the reference-vector test** to call `murmurhash.v3` on UTF-8 bytes with the same four
  expected values, and add a golden test: the `toBase64()` of a sketch fed `s0` … `s999` equals the value the current
  (pre-change) implementation produces — record it from the current code before changing anything.
- [ ] **Step 2: Run** `yarn vitest run src/stats/__tests__/hll.test.ts` — expected: PASS on the old code (the golden
  value comes from it).
- [ ] **Step 3: Swap the hash in `hll.ts`** and delete the local `murmur3`.
- [ ] **Step 4: Run** `yarn test` — expected: PASS, golden value unchanged.
- [ ] **Step 5: Commit** `refactor(stats): HyperLogLog hash from murmurhash`.

---

### Task 5b: Zod as the single source, key-string state values

Runs after Task 2b. Zod schemas become the source of the state and output types, of `Stats.fromJSON` validation and
of `schema/vectorstats-1.json`. Stored values become their `Val.key` strings.

**Files:**
- Create: `src/stats/schema.ts`, `scripts/schema.ts`
- Modify: `package.json` (`dependencies` add `"zod": "^4.6.7"`; devDependencies drop `ajv`; script
  `schema: node scripts/schema.ts`), `src/types.ts`, `src/stats/{value,counts,attribute,layer,stats,output}.ts`,
  `schema/vectorstats-1.json` (now generated), `SPEC.md` (state section, if it describes tagged values)
- Delete: `src/__tests__/helpers/schema.ts` (Ajv)
- Test: `src/stats/__tests__/*.test.ts` as affected, plus `src/stats/__tests__/schema.test.ts`

**Interfaces:**
- `src/stats/schema.ts` exports zod schemas `VectorStatsSchema` (and its layer/attribute parts) and `StatsJSONSchema`.
  `src/types.ts` and the stats modules take `VectorStats`, `VectorStatsLayer`, `VectorStatsAttribute`, `Counts`,
  `StatsJSON`, `LayerJSON`, `AttributeJSON`, `CountsJSON` from `z.infer` of these schemas (types only; the names stay).
- State values: `AttributeJSON.values` is `[string, number][]` and `examples` is `string[]`, each string a `Val.key`;
  `min`/`max` are keys too. `TaggedValue`, `toTagged`, `fromTagged` are replaced by `fromKey(key: string): Val`
  (rejects malformed keys; `i` keys must be outside the safe range, `n` keys must be finite, `j` keys must start with
  `{` or `[`).
- `Stats.fromJSON(json: unknown)` is `StatsJSONSchema.parse` (throwing a `ZodError`, which is an `Error`) followed by
  construction; the cross-field rules (values ≤ `maxDistinct`, examples ≤ `maxExamples` sorted by `compareVals` and
  unique, ≤ `maxAttributes` per layer, count shape matching `zoomed`, exactly one of `values` / `sketch`+`examples`)
  live in the schema's `superRefine`, not in the classes. The `fromJSON` methods on `ZoomCounts`, `AttributeStats` and
  `LayerStats` only construct from already-validated data.
- Output: `RawInteger` stays `{ readonly rawJSON: string }`; in the schema it is a `z.custom` checked with
  `JSON.isRawJSON`, and the generated JSON Schema represents it as `{ "type": "integer" }` (override in
  `z.toJSONSchema`). Validation of output in tests uses `VectorStatsSchema.parse` on the object itself, not a JSON
  round trip.
- Attribute shape (output, and changed from Task 5): `{ attribute, present, type, types, values }` plus a numeric
  range. Zod: one base object, variants built with `.extend`, two discriminated unions:
  - `values`: `z.discriminatedUnion("exact", [{ exact: true, distinct, top }, { exact: false, distinct, examples }])`.
  - attribute: `z.discriminatedUnion("type", …)` over `"string" | "boolean" | "json"` (no range), `"number"` (`min`,
    `max`, `integer` required) and `"mixed"` (range optional, required exactly when `types` has `number` or
    `bigint`, enforced with a refinement). `type` is the single kind when all values share one (number and bigint
    both count as `number`), else `mixed`.
  The state's attribute (`AttributeJSON`) is also a discriminated union on `exact` (`values` vs `sketch` +
  `examples`), base + `.extend`, and keeps its range as an optional nested `range: { min, max, integer }` present
  exactly when it has numerics. TypeScript narrows on `type` and `exact`; no casts.
- `scripts/schema.ts` writes `z.toJSONSchema(VectorStatsSchema, { target: "draft-2020-12" })` plus `$id`
  (`https://mapka.dev/schema/vectorstats-1.json`) and `title` to `schema/vectorstats-1.json`, formatted with two-space
  indentation.

- [ ] **Step 1: Write the failing tests**: `schema.test.ts` — the committed `schema/vectorstats-1.json` equals what
  `scripts/schema.ts` would generate (import the generator function, do not shell out); the schema rejects `examples`
  on an exact attribute and unknown keys; every existing `fromJSON` rejection case in `stats.test.ts` still throws
  (now from zod), and each row asserts the error mentions the offending path. In `value.test.ts`, the tagged
  round-trip test becomes a key round-trip test (`fromKey(normalize(raw).key)` equals `normalize(raw)` for the same
  inputs) plus `fromKey` rejections (`"x1"`, `"i5"`, `"nNaN"`, `"jabc"`). State JSON in `stats.test.ts` contains
  `"i9223372036854775807"` instead of the tagged object.
- [ ] **Step 2: Run** `yarn test` — expected: the new and changed tests FAIL.
- [ ] **Step 3: Implement** `schema.ts`, `scripts/schema.ts`, the key-string state and the move of validation into the
  schema; remove what the schema replaces. Run `yarn schema` to regenerate `schema/vectorstats-1.json`.
- [ ] **Step 4: Run** `yarn test`, `yarn lint`, `yarn tsc --build` — expected: PASS, no Ajv left
  (`grep -r ajv src package.json` prints nothing).
- [ ] **Step 5: Commit** `refactor(stats): zod schemas as the single source, key-string state`.

---

### Task 6: Feature streams, dispatch and the public entry point

**Files:**
- Create: `src/sources/features.ts`, `src/tilestats.ts`, `src/index.ts`, `src/__tests__/helpers/arbitraries.ts`
- Modify: `src/types.ts` (`Feature`, `Input`, `Options`, `Sample`)
- Test: `src/sources/__tests__/features.test.ts`, `src/__tests__/tilestats.test.ts`, `src/stats/__tests__/merge.property.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export interface Feature { layer: string; geometry: GeometryType | null; properties: Record<string, Value> }
  export type Input = string | URL | Iterable<Feature> | AsyncIterable<Feature>;
  export interface Sample { fullMaxZoom: number; perZoom: number }
  export interface Options {
    threads?: number; sample?: false | Sample; limits?: Partial<Limits>;
    signal?: AbortSignal; onProgress?: (progress: { done: number; total?: number }) => void;
  }
  ```
- Produces: `collectFeatures(input: Iterable<Feature> | AsyncIterable<Feature>, limits: Limits, signal?: AbortSignal): Promise<Stats>`
  (zoomed false; validates each feature; a `TypeError` names the layer and the attribute as
  `layer "<layer>", attribute "<name>": <reason>`; checks `signal` between features).
- Produces: `tilestats(input: Input, options?: Options): Promise<Stats>` in `tilestats.ts`. Paths (`string` or
  `file:` `URL`) dispatch by lower-cased extension: `.pmtiles` → kind `"pmtiles"`, `.mbtiles` → kind `"mbtiles"`,
  both to `(await import("./run/pool.ts")).collectArchive(kind, path, …)` (Task 9 provides it; until then that
  branch throws "not implemented"). Iterables go to `collectFeatures`. Unknown extension:
  `Error('Unsupported input "<path>": expected .pmtiles or .mbtiles')`. Anything that is neither a path nor iterable:
  `TypeError` with the same prefix. `threads` defaults to `os.availableParallelism()` and must be a positive integer
  (`RangeError`).
- Produces (`index.ts`): `export { tilestats } from "./tilestats.ts"; export { Stats } from "./stats/stats.ts";` and
  `export type` for `Input, Feature, GeometryType, Value, Nested, ValueType, Options, Sample, Limits, StatsJSON,
  VectorStats, VectorStatsLayer, VectorStatsAttribute, Counts, OutputValue, RawInteger`.
- Produces (`test/arbitraries.ts`): `featuresArbitrary` (fast-check) over 1–3 layer names, all geometry types and
  null, and property values drawn from small pools of strings, numbers, unsafe bigints, booleans, small json values
  and null, with 1–5 property names, so small limits are crossed often.

- [ ] **Step 1: Write the failing tests**

  ```ts
  // features.test.ts
  test("sync iterables and async generators give the same stats", async () => { /* same 3 features both ways; toJSON equal */ });
  test("counts are plain numbers for features", async () => {
    const s = await tilestats([{ layer: "a", geometry: "Point", properties: { x: 1 } }]);
    expect(s.vectorstats().layers[0].count).toBe(1);
  });
  test("a Date names the layer and the attribute", async () =>
    expect(tilestats([{ layer: "roads", geometry: null, properties: { when: new Date() } }])).rejects.toThrow(/layer "roads", attribute "when"/));
  test("a NaN in a feature is a TypeError", async () =>
    expect(tilestats([{ layer: "a", geometry: null, properties: { x: Number.NaN } }])).rejects.toThrow(TypeError));
  test("a feature without a layer is a TypeError", async () =>
    expect(tilestats([{ geometry: null, properties: {} } as unknown as Feature])).rejects.toThrow(TypeError));
  test("an empty stream gives an empty output", async () =>
    expect((await tilestats([])).vectorstats()).toEqual({ version: 1, layers: [] }));
  test("an aborted signal rejects with its reason", async () => { /* AbortSignal.abort(new Error("stop")) → rejects "stop" */ });

  // tilestats.test.ts
  test.each(["data.geojson", "tile.mvt"])("%s is rejected", async path => expect(tilestats(path)).rejects.toThrow(/Unsupported input/));
  test("non-iterables are rejected", async () => expect(tilestats(42 as unknown as Input)).rejects.toThrow(TypeError));
  test("threads must be a positive integer", async () => expect(tilestats([], { threads: 0 })).rejects.toThrow(RangeError));
  test("a feature stream loads no source, decoder or pool module", async () => {
    // child: node --import <hook.mjs> -e "await (await import('<src/index.ts>')).tilestats([...])"
    // hook.mjs uses module.registerHooks to print every resolved URL (test-only; the library never does this)
    // expect no printed URL to match /\/(decode|run)\/|sources\/(pmtiles|mbtiles|source)|vendor\/mlt/
  });

  // merge.property.test.ts — limits { maxAttributes: 3, maxDistinct: 5, maxTop: 3, maxExamples: 2 }
  test("merge is commutative", () => fc.assert(fc.asyncProperty(featuresArbitrary, featuresArbitrary, async (a, b) => {
    const [sa, sb] = [await tilestats(a, { limits }), await tilestats(b, { limits })];
    expect(Stats.merge(sa, sb).toJSON()).toEqual(Stats.merge(sb, sa).toJSON());
  })));
  test("merge is associative", () => { /* three arbitraries, (a·b)·c equals a·(b·c) */ });
  test("merging two runs equals one run over both", () => { /* merge(stats(a), stats(b)) equals stats([...a, ...b]) */ });
  ```

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement `sources/features.ts`, `tilestats.ts`, `index.ts`, `test/arbitraries.ts`.**
- [ ] **Step 4: Run** `yarn test` — expected: PASS, property tests included.
- [ ] **Step 5: Commit** `feat: feature streams and the tilestats entry point`.

---

### Task 7: Decompression, protobuf reader and MVT decoding

**Files:**
- Create: `src/decode/decompress.ts`, `src/decode/protobuf.ts`, `src/decode/mvt.ts`, `src/decode/tile.ts`,
  `src/__tests__/helpers/mvt-encode.ts`
- Test: `src/decode/__tests__/decompress.test.ts`, `src/decode/__tests__/mvt.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Compression = "none" | "gzip" | "brotli" | "zstd";
  export function decompress(bytes: Uint8Array, compression: Compression): Uint8Array;  // node:zlib sync APIs
  export function isGzip(bytes: Uint8Array): boolean;                                   // 0x1f 0x8b
  export class Reader {                                                                 // protobuf wire format
    constructor(bytes: Uint8Array);
    readonly end: number; pos: number;
    tag(): { field: number; wire: number };
    varint(): number;                   // ≤ 2^53, for lengths, keys, tags
    varint64(signed: boolean): number | bigint;   // exact; two's complement when signed; number when safe
    svarint64(): number | bigint;       // zigzag, exact
    float(): number; double(): number; string(): string; bytes(): Uint8Array;
    skip(wire: number): void;
  }
  export function addMvtTile(stats: Stats, bytes: Uint8Array, zooms: readonly number[] | null): void;
  export type TileFormat = "mvt" | "mlt";
  export type TileDecoder = (stats: Stats, bytes: Uint8Array, zooms: readonly number[] | null) => void;
  export function tileDecoder(format: TileFormat): Promise<TileDecoder>;  // dynamic import of decode/mvt.ts or decode/mlt.ts
  export interface MvtFixtureFeature { type: 0 | 1 | 2 | 3; properties: Record<string, string | number | bigint | boolean> }
  export function encodeMvt(layers: { name: string; features: MvtFixtureFeature[] }[], options?: { doubles?: number[] }): Uint8Array; // test helper
  ```
  `tileDecoder("mlt")` throws "not implemented" until Task 8. MVT field numbers: Tile.layers 3; Layer name 1,
  features 2, keys 3, values 4, extent 5, version 15; Feature id 1, tags 2 (packed), type 3, geometry 4; Value
  string 1, float 2, double 3, int 4, uint 5, sint 6, bool 7. Each layer's values are normalised once into
  `(Val | undefined)[]` (non-finite floats → `undefined`), keys resolved once to `AttributeStats | undefined` per
  tile; per feature only `type` and `tags` are read; `geometry` is skipped. Type 0 is `null` geometry. The test
  encoder writes integers as `int` (64-bit two's complement for negatives) and can write raw `double` values for NaN
  cases; it uses `pbf` for everything but the 64-bit varints, which it writes itself.

- [ ] **Step 1: Write the failing tests**

  ```ts
  test.each(["none", "gzip", "brotli", "zstd"] as const)("%s round trips", c => { /* compress with node:zlib, decompress → equal bytes */ });
  test("varint64 reads 2^63 - 1 and -5 exactly", () => { /* encode with helper; expect 2n**63n-1n and -5 */ });
  test("an MVT tile becomes per-zoom stats", () => {
    const tile = encodeMvt([{ name: "roads", features: [
      { type: 2, properties: { class: "primary", id: 2n ** 63n - 1n, layer: -5, oneway: true } },
      { type: 2, properties: { class: "primary", width: 1.5 } },
      { type: 3, properties: { class: "service" } },
    ] }]);
    const s = new Stats(resolveLimits(), true);
    addMvtTile(s, tile, [14]);
    const [roads] = JSON.parse(JSON.stringify(s.vectorstats())).layers;
    const attribute = (name: string) => roads.attributes.find((a: { attribute: string }) => a.attribute === name);
    expect(roads.count).toEqual({ 14: 3 });
    expect(roads.geometry).toEqual({ LineString: 2, Polygon: 1 });
    expect(attribute("class").top).toEqual([["primary", 2], ["service", 1]]);
    expect(attribute("id").types).toEqual({ bigint: 1 });
    expect(attribute("layer").min).toBe(-5);
  });
  test("NaN and Infinity in a tile are skipped, not fatal", () => {
    /* doubles [NaN, Infinity, 2]: the attribute's types are { number: 1 }, top [[2, 1]], no null anywhere in the JSON */
  });
  test("tileDecoder('mvt') decodes like addMvtTile", async () => { /* same toJSON */ });
  ```

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement the five files.**
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** `feat(decode): MVT without geometry`.

---

### Task 8: Vendored MLT and MLT decoding

**Files:**
- Create: `scripts/vendor-mlt.ts` (replacing the stub), `src/decode/mlt.ts`
- Modify: `src/decode/tile.ts` (`"mlt"` branch)
- Test: `src/decode/__tests__/mlt.test.ts`

**Interfaces:**
- Consumes: `addMvtTile`, `encodeMvt` (Task 7).
- Produces: `addMltTile(stats: Stats, bytes: Uint8Array, zooms: readonly number[] | null): void`; `tileDecoder("mlt")`.
- `vendor-mlt.ts`: esbuild `bundle`, `format: "esm"`, `platform: "node"`, `target: "node26"`, entry `@maplibre/mlt`,
  out `vendor/mlt.js`, banner with the package's license text from its `LICENSE-MIT`; also writes `vendor/mlt.d.ts`
  containing `export * from "@maplibre/mlt";`. `src/decode/mlt.ts` imports `../../vendor/mlt.js`, which resolves the
  same from `src/decode/` and `dist/decode/`.
- MLT geometry type `i` maps through `["Point", "LineString", "Polygon", "Point", "LineString", "Polygon"]`. Values
  pass through `normalize`; non-finite numbers are skipped as in MVT. `MAP` columns arrive as several vectors whose
  values are objects or arrays and become `json`.

- [ ] **Step 1: Write the failing tests**

  ```ts
  test("the same data as MVT and as MLT gives the same stats", () => {
    const features = [
      { properties: { class: "primary", id: 2n ** 63n - 1n, small: 7n, width: 1.5, oneway: true } },
      { properties: { class: "service", small: 8n } },
    ];
    const mvt = encodeMvt([{ name: "roads", features: features.map(f => ({ type: 2 as const, ...f })) }]);
    const mlt = encodeTile([{ name: "roads", features: features.map(f => ({ geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] }, ...f })) }],
      { propertyTypes: { small: "int64", width: "double", id: "int64" } });
    const [a, b] = [new Stats(resolveLimits(), true), new Stats(resolveLimits(), true)];
    addMvtTile(a, mvt, [14]); addMltTile(b, mlt, [14]);
    expect(b.toJSON()).toEqual(a.toJSON());
  });
  test("an MLT MAP column is json", () => { /* property tags: { a: 1, b: [1n, "x"] } → types { json: 1 }, top text '{"a":1,"b":[1,"x"]}' */ });
  test("NaN in an MLT double column is skipped", () => { /* width: [NaN, 2] → types { number: 1 } */ });
  test("tileDecoder('mlt') decodes like addMltTile", async () => { /* same toJSON */ });
  ```

  `encodeTile` comes from the `@maplibre/mlt` devDependency through `vendor/mlt.js`.

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement the vendor script and `mlt.ts`, wire `tileDecoder("mlt")`.** Run `yarn vendor` and confirm
  `vendor/mlt.js` imports nothing outside Node built-ins.
- [ ] **Step 4: Run** `yarn test` — expected: PASS.
- [ ] **Step 5: Commit** `feat(decode): vendored MLT decoder`.

---

### Task 9: Tile sources, PMTiles and inline runs

**Files:**
- Create: `src/sources/source.ts`, `src/sources/pmtiles.ts`, `src/run/sample.ts`, `src/run/pool.ts` (inline path
  only), `src/__tests__/helpers/pmtiles-write.ts`
- Modify: `src/tilestats.ts` (wire `.pmtiles`)
- Test: `src/sources/__tests__/pmtiles.test.ts`, `src/run/__tests__/sample.test.ts`

**Interfaces:**
- Produces (`sources/source.ts`):
  ```ts
  export interface TileRef { readonly zooms: number[]; readonly size: number }   // serialisable; sources extend it
  export interface TileSource<Ref extends TileRef = TileRef> {
    readonly path: string;
    readonly format: TileFormat;
    list(): Promise<Ref[]>;                          // every stored tile once, its zooms grouped, in read order
    read(refs: readonly Ref[]): AsyncIterable<Uint8Array>;  // decompressed bytes, in refs order
    metadata(): Promise<Record<string, unknown>>;    // the archive's JSON metadata
    close(): Promise<void>;
  }
  export type SourceKind = "pmtiles" | "mbtiles";
  export function openSource(kind: SourceKind, path: string): Promise<TileSource>;  // dynamic import, then open(path)
  ```
  Each source module exports `open(path: string): Promise<TileSource<…>>`. Errors raised while opening, listing or
  reading are `Error("<path>: <message>", { cause })`.
- Produces (`sources/pmtiles.ts`): `open(path)`, plus for tests `readHeader(bytes: Uint8Array): PmtilesHeader`
  (127 bytes; magic `PMTiles`, version 3; `Error` otherwise), `readDirectory(bytes: Uint8Array): DirectoryEntry[]`
  and `tileZoom(tileId: number): number`, with `DirectoryEntry = { tileId: number; offset: number; length: number; runLength: number }`
  and `PmtilesRef = TileRef & { offset: number }`. Header compression codes 1 none, 2 gzip, 3 brotli, 4 zstd (0
  unknown → `Error`); tile types 1 MVT, 6 MLT (others → `Error` naming the type). `list()` walks root and leaf
  directories, expands runs into their tile ids' zooms, and groups zooms by tile data offset, so a stored tile appears
  once with each zoom it is used at, once per zoom; refs sorted by offset. `read()` coalesces adjacent refs into one
  file read and decompresses each tile with the header's tile compression.
- Produces (`run/sample.ts`): `sampleRefs<Ref extends TileRef>(refs: readonly Ref[], sample: Sample): Ref[]` — per
  zoom over `(ref, zoom)` pairs in ref order: all pairs when `zoom <= fullMaxZoom` or there are at most `perZoom`,
  else `perZoom` pairs at indices `Math.floor(i * length / perZoom)`; returns refs (same order) with `zooms` reduced to
  the kept ones, dropping refs with none.
- Produces (`run/pool.ts`):
  ```ts
  export interface RunOptions {
    threads: number; limits: Limits; sample: false | Sample;
    chunkBytes?: number;             // default CHUNK_BYTES; tests set it small
    signal?: AbortSignal; onProgress?: Options["onProgress"];
  }
  export const CHUNK_BYTES: number;  // compressed bytes per chunk; value is the builder's call
  export function collectArchive(kind: SourceKind, path: string, options: RunOptions): Promise<Stats>;
  ```
  Opens the source, lists, samples, cuts consecutive refs into chunks of about `chunkBytes`, and builds a zoomed
  `Stats`. This task implements `threads === 1`: read every chunk with the main thread's source and decode with
  `tileDecoder(source.format)`; the source closes in `finally`. Task 10 adds workers.
- Produces (`test/pmtiles-write.ts`): `writePmtiles(path: string, tiles: { z: number; x: number; y: number; data: Uint8Array }[], options: { tileType: "mvt" | "mlt"; compression: Compression; leafSize?: number; metadata?: Record<string, unknown> }): Promise<void>`
  — dedupes identical tile bytes to one offset, run-length encodes consecutive identical tiles, gzips directories,
  splits into leaf directories of `leafSize` entries when given, writes `metadata` (default
  `{ name: "fixture", vector_layers: [] }`).

- [ ] **Step 1: Write the failing tests**

  ```ts
  test.each(["none", "gzip", "brotli", "zstd"] as const)("reads %s tiles", async compression => { /* 3 tiles z0–z2 → count { 0: n, 1: n, 2: n } */ });
  test("walks leaf directories", async () => { /* 50 tiles, leafSize 8 → all 50 tiles counted */ });
  test("a tile stored once and used twice at one zoom counts once", async () => { /* same bytes at z3 (0,0) and (1,0) → count { 3: features } */ });
  test("a tile used at two zooms counts in each", async () => { /* same bytes at z2 and z3 → count { 2: f, 3: f } */ });
  test("an MLT archive is read", async () => { /* tileType mlt fixture from encodeTile → layer present */ });
  test("sampling decodes every tile up to fullMaxZoom and perZoom above", async () => {
    /* 10 tiles at z5, 40 at z12; sample { fullMaxZoom: 10, perZoom: 4 } → count { 5: 10 tiles' features, 12: 4 tiles' features } */
  });
  test("an archive with no tiles gives an empty output", async () => { /* vectorstats { version: 1, layers: [] } */ });
  test("raster archives are rejected", async () => { /* tileType 2 → rejects naming the path and the tile type */ });
  test("a missing archive rejects with its path", async () => expect(tilestats("/nonexistent/x.pmtiles", { threads: 1 })).rejects.toThrow(/\/nonexistent\/x\.pmtiles/));
  test("a corrupt tile rejects with the archive path", async () => { /* garbage bytes as a gzip tile → rejects with path in message */ });
  test("metadata returns the archive's JSON metadata", async () => { /* (await openSource("pmtiles", path)).metadata() → { name: "fixture", vector_layers: [] } */ });
  // sample.test.ts
  test("sampleRefs keeps strided refs per zoom", () => { /* 40 refs at z12, perZoom 4 → refs 0, 10, 20, 30 */ });
  test("sampleRefs keeps only the sampled zooms of a shared ref", () => { /* ref at z5 and z12 dropped from z12 → zooms [5] */ });
  ```

  Archive tests go through `tilestats(path, { threads: 1 })`.

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement the files above and wire `.pmtiles` in `tilestats.ts`.**
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** `feat(sources): PMTiles`.

---

### Task 10: Worker pool

**Files:**
- Create: `src/run/worker.ts`
- Modify: `src/run/pool.ts`
- Test: `src/run/__tests__/pool.test.ts`

**Interfaces:**
- Consumes: `openSource`, `TileRef` (Task 9), `tileDecoder` (Task 7), `Stats.merge`, `Stats.fromJSON` (Task 4).
- Produces: `collectArchive` for `threads > 1`: starts `min(threads, chunks)` workers of
  `new URL(\`./worker\${extname(import.meta.url)}\`, import.meta.url)` with
  `workerData = { kind, path, limits }`. Each worker opens the source by path, loads `tileDecoder(source.format)`,
  keeps one zoomed `Stats`, decodes each chunk of refs it is handed (pairing `read(refs)` bytes with `ref.zooms`), and
  on the end message posts `stats.toJSON()`; the main thread merges with `Stats.merge`. Chunks are handed out on
  demand; message protocol and batching are the builder's call. On a worker error, a decode error or a `signal`
  abort, every worker is terminated and the call rejects (abort with `signal.reason`). `onProgress({ done, total })`
  counts decoded tiles; its last call has `done === total`.

- [ ] **Step 1: Write the failing tests**

  ```ts
  // fixture: writePmtiles with 300 MVT tiles over z0–z14 and varied properties
  test("output is identical with 1 and 4 threads", async () => {
    const one = await collectArchive("pmtiles", path, { threads: 1, limits: resolveLimits(), sample: false, chunkBytes: 1024 });
    const four = await collectArchive("pmtiles", path, { threads: 4, limits: resolveLimits(), sample: false, chunkBytes: 1024 });
    expect(JSON.stringify(four.vectorstats())).toBe(JSON.stringify(one.vectorstats()));
    expect(four.toJSON()).toEqual(one.toJSON());
  });
  test("progress ends at the total", async () => { /* last onProgress call has done === total */ });
  test("abort terminates the workers and rejects with the reason", async () => {
    /* abort on the first progress call; rejects with the reason; every started Worker emits 'exit' */
  });
  test("a corrupt tile in a worker rejects with the path and stops the pool", async () => { /* one garbage tile among 300 */ });
  ```

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement `worker.ts` and the pool path in `pool.ts`.**
- [ ] **Step 4: Run** `yarn test` — expected: PASS; the run exits on its own (no open handles).
- [ ] **Step 5: Commit** `feat(run): worker threads with chunks on demand`.

---

### Task 11: MBTiles source

**Files:**
- Create: `src/sources/mbtiles.ts`, `src/__tests__/helpers/mbtiles-write.ts`
- Modify: `src/sources/source.ts` (`"mbtiles"` in `openSource`), `src/tilestats.ts` (wire `.mbtiles`)
- Test: `src/sources/__tests__/mbtiles.test.ts`

**Interfaces:**
- Consumes: `TileSource`, `TileRef`, `collectArchive`, `isGzip`, `decompress`.
- Produces: `open(path: string): Promise<TileSource<MbtilesRef>>` with `MbtilesRef = TileRef & { rowid: number }`.
  `DatabaseSync(path, { readOnly: true })`. `format` from the `metadata` row `format`: `pbf` → `mvt`, `mlt` → `mlt`,
  else `Error` naming it. With `map` and `images` tables, refs come from `map JOIN images USING (tile_id)`, one per
  `images.rowid` with its distinct zooms; else one per `tiles` row. `size` is `length(tile_data)`. `read()` selects
  `tile_data` by `rowid` with one prepared statement and gunzips when `isGzip`. `metadata()` is the `metadata` table
  as an object with the `json` row parsed and spread in.
- Produces (`test/mbtiles-write.ts`): `writeMbtiles(path: string, tiles: { z: number; x: number; y: number; data: Uint8Array }[], options: { format: "pbf" | "mlt"; layout: "tiles" | "map-images"; gzip: boolean }): void`.

- [ ] **Step 1: Write the failing tests**

  ```ts
  test.each(["tiles", "map-images"] as const)("reads the %s layout", async layout => { /* per-zoom counts equal the PMTiles fixture of the same tiles */ });
  test("a gzipped tile is sniffed", async () => { /* gzip: true and false give equal stats */ });
  test("an MLT MBTiles is read", async () => { /* format "mlt" */ });
  test("map-images dedupes a tile shared at one zoom", async () => { /* same tile_id twice at z3 → counted once at z3 */ });
  test("output is identical with 1 and 4 threads", async () => { /* as in Task 10 */ });
  test("an unknown format is rejected", async () => { /* format "png" → rejects naming png and the path */ });
  test("metadata spreads the json row", async () => { /* json row {"vector_layers":[]} → metadata().vector_layers equals [] */ });
  ```

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** `feat(sources): MBTiles`.

---

### Task 12: CLI

**Files:**
- Create: `src/cli.ts`
- Test: `src/__tests__/cli.test.ts`

**Interfaces:**
- Consumes: `tilestats`, `openSource` (for `metadata()`).
- Produces: `tilestats <archive> [--threads N] [--sample] [--metadata]` (`node:util` `parseArgs`, shebang
  `#!/usr/bin/env node`). Stdout: `JSON.stringify(stats.vectorstats())`; with `--metadata` the archive metadata with
  `vectorstats` set and any existing `tilestats` key removed. `--sample` means `{ fullMaxZoom: 10, perZoom: 20_000 }`.
  Progress on stderr, at most once a second. Errors: message on stderr, exit code 1.

- [ ] **Step 1: Write the failing tests** (spawn `node src/cli.ts` with `execFile` on a PMTiles fixture):

  ```ts
  test("prints vectorstats", async () => { /* JSON.parse(stdout).version === 1 */ });
  test("--metadata sets vectorstats in the archive metadata and drops tilestats", async () => {
    /* fixture metadata { name, vector_layers, tilestats: {} } → keys name, vector_layers, vectorstats; no tilestats */
  });
  test("--threads must be a positive integer", async () => { /* --threads x → exit 1 */ });
  test("a missing archive fails with its path", async () => { /* exit 1, stderr contains the path */ });
  test("an unsupported extension fails", async () => { /* x.mvt → exit 1, stderr mentions .pmtiles or .mbtiles */ });
  ```

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement `cli.ts`.**
- [ ] **Step 4: Run** — expected: PASS. Then `yarn build` and run `node dist/cli.js <fixture>` — expected: the same
  stdout as the source run (proves the worker URL and the vendor path in `dist`).
- [ ] **Step 5: Commit** `feat: CLI`.

---

### Task 13: README, benchmarks and the MVT reader check

**Files:**
- Create: `README.md`, `bench/archive.bench.ts`, `bench/mvt.bench.ts`

**Interfaces:**
- Both files use `bench` and `describe` from `vitest` and run with `yarn bench`. Archives come from the environment:
  `TILESTATS_BENCH_MVT` (an MVT archive) and `TILESTATS_BENCH_ARCHIVES` (comma-separated). A file whose variable is
  unset skips its suite with `describe.skip`, so `yarn bench` without data is a no-op, not a failure.
- `archive.bench.ts`: per archive, one `bench` per `threads` in `[1, 4, 8, 16, availableParallelism()]` running
  `tilestats(path, { threads })`, plus one running `node ../basemap/osm/tilestats.mjs <archive>` (via `execFile`)
  when that script exists. Options `{ iterations: 1, warmupIterations: 0, time: 0 }`: one run per case is enough at
  these durations. A `beforeAll` checks that the attribute names per layer equal those of the old script's output
  and throws if they differ.
- `mvt.bench.ts`: in `beforeAll`, read and decompress the first 5,000 tiles of `TILESTATS_BENCH_MVT` through
  `openSource`; then two benches over that set: `addMvtTile` into a fresh `Stats`, and `@mapbox/vector-tile` plus the
  old script's property loop (`Object.entries(feature.properties)` per feature into the same `Stats` sink).

- [ ] **Step 1: Write `README.md`**: install, the two usage forms, widening (`Stats.merge`/`fromJSON`), options, CLI,
  what `count` means for archives versus features, reading bigints exactly, a link to `SPEC.md`, Node ≥ 26, and how
  to run the benchmarks.
- [ ] **Step 2: Write both bench files.** Run `yarn bench` with no variables set — expected: both suites skipped,
  exit 0.
- [ ] **Step 3: Run** `TILESTATS_BENCH_MVT=../basemap/osm/poland.pmtiles yarn bench bench/mvt.bench.ts` (use
  whichever Poland archive is MVT; check with `pmtiles show`). Expected: `addMvtTile` faster in the summary. **If it
  is not faster, stop and report** to the user: the spec makes the custom reader conditional on this.
- [ ] **Step 4: Run** `TILESTATS_BENCH_ARCHIVES=../basemap/osm/poland.pmtiles,../basemap/osm/poland-mlt.pmtiles yarn bench bench/archive.bench.ts`.
  Expected: the attribute check passes; record the summary table in the PR description. If any thread count is
  slower than the old script's 18 s on 16 threads, report it with the numbers instead of tuning blindly.
- [ ] **Step 5: Commit** `docs: README and benchmarks`.

---

### Task 14: Basemap migration (after the first publish)

Runs in `Mapka/basemap`, only once `@mapka/tilestats` is on npm. Ask the user before publishing or pushing.

**Files:**
- Modify: `basemap/osm/build.bash`, `basemap/README.md`, `basemap/.gitignore`
- Delete: `basemap/osm/tilestats.mjs`, `basemap/osm/package.json`, `basemap/osm/package-lock.json`

- [ ] **Step 1:** In `build.bash`, replace `node tilestats.mjs "$AREA.pmtiles" > "$AREA.metadata.json"` with
  `npx --yes @mapka/tilestats@<published version> --metadata "$AREA.pmtiles" > "$AREA.metadata.json"`.
- [ ] **Step 2:** Delete the three files; drop `node_modules/` from `.gitignore` if nothing else needs it; in the
  README replace the `tilestats.mjs` paragraph with one describing `@mapka/tilestats` and `vectorstats`, keep Node 26
  and drop `npm ci` from the requirements and the local commands.
- [ ] **Step 3:** Run `(cd osm && ./build.bash poland)` — expected: `build.log` ends with `pmtiles show`, and
  `pmtiles show --metadata poland.pmtiles` contains `vectorstats` and no `tilestats`.
- [ ] **Step 4: Commit** `feat(osm): vectorstats from @mapka/tilestats`.

---

### Task 15: Upstream fix for `@maplibre/mlt` (ask first)

Opening a PR on `maplibre/maplibre-tile-spec` is outward-facing: confirm with the user before doing it.

- [ ] **Step 1:** Prepare a branch implementing option (a) of maplibre/maplibre-tile-spec#1709: `.js` extensions on
  every relative import in `ts/src`, Biome `useImportExtensions` enabled, `moduleResolution: "nodenext"`; check
  `node -e "import('@maplibre/mlt')"` against the packed build.
- [ ] **Step 2:** With the user's go-ahead, open the PR referencing #1709. When a release ships the fix, replace the
  vendored copy with a normal dependency in a follow-up.
