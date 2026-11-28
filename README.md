# @mapka/tilestats

Per-layer statistics ("vectorstats") for vector tile archives and feature streams. For every layer it reports exact
feature counts per zoom, geometry types, and for every attribute its types, number range, distinct values and top
values, in a JSON format written for people and for AI agents. The format is defined in [SPEC.md](SPEC.md) and has a
JSON Schema at `@mapka/tilestats/schema/vectorstats-1.json`.

- Reads `.pmtiles` and `.mbtiles` archives with MVT or MLT tiles, and any iterable of features.
- Streams: one tile at a time on one thread, in memory bounded by the limits, not by the size of the archive.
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

const { layers } = await tilestats("poland.pmtiles");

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

console.log(JSON.stringify(await tilestats(features), null, 2));
```

`tilestats` resolves to the document of [SPEC.md](SPEC.md): a `VectorStats<"zoom">` for an archive and a
`VectorStats<"total">` for features. Every attribute is a discriminated union on `type`, so narrowing it tells
TypeScript which of `min`, `max` and `integer` exist.

```ts
for (const attribute of layer.attributes) {
  switch (attribute.type) {
    case "integer":
    case "number":
      console.log(attribute.attribute, attribute.min, attribute.max);
      break;
    case "mixed-numeric":
      console.log(attribute.attribute, attribute.min, attribute.max, attribute.integer);
      break;
  }
}
```

### Options

```ts
await tilestats("poland.pmtiles", {
  limits: { maxDistinct: 5000 },                       // see below
});
```

- `limits` and their defaults: `maxAttributes` 1000 per layer, `maxDistinct` 1000 values kept per attribute,
  `maxTop` 100 top values, `maxExamples` 10, `maxStringLength` 256. Past a limit the output says so: `values.exact`
  is `false` and the distinct count is an estimate (HyperLogLog).

Invalid options reject with a `TypeError` naming each bad option.

### What `count` means

The document says which kind of input it came from in `counts`. With `"zoom"` (an archive), `count` and each
attribute's `present` are objects keyed by zoom: the number of features in all tiles of that zoom. A feature that is
split across tiles counts once per tile, so a count is not a number of map objects, and a tile stored once but used at
many addresses (ocean, land fill) counts at every address. With `"total"` (features), they
are plain numbers of rows. See [SPEC.md](SPEC.md).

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
```

- `-h, --help` and `-V, --version`.

JSON goes to stdout. A bad argument or option exits with code 1 and says which one.

## Benchmarks

To be measured again for the single-threaded streaming reader.

## License

Apache-2.0
