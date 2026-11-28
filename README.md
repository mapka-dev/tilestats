# @mapka/tilestats

Per-layer statistics ("vectorstats") for vector tile archives and feature streams. For every layer it reports exact
feature counts per zoom, geometry types, and for every attribute its types, number range, distinct values and top
values, in a JSON format written for people and for AI agents. The format is defined in [SPEC.md](SPEC.md) and has a
JSON Schema at `@mapka/tilestats/schema/vectorstats-1.json`.

- Reads `.pmtiles` and `.mbtiles` archives with MVT or MLT tiles, and any iterable of features.
- Streams: one tile at a time on one thread, in memory bounded by the limits, not by the size of the archive.
- 64-bit integers from MLT tiles and feature streams stay exact.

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

## Output

The output is one JSON document, the same for both inputs apart from how counts are written:

```json
{
  "version": 1,
  "counts": "zoom",
  "layers": [{
    "layer": "transportation",
    "count": { "4": 812, "14": 1234567 },
    "geometry": { "Point": 0, "LineString": 1200000, "Polygon": 34567 },
    "attributes": [{
      "attribute": "class",
      "present": { "4": 812, "14": 1234000 },
      "type": "string",
      "types": { "string": 1234000, "number": 0, "bigint": 0, "boolean": 0 },
      "values": { "exact": true, "distinct": 23, "top": [["motorway", 50211], ["primary", 40000]] }
    }]
  }]
}
```

| Key | On | Meaning |
|---|---|---|
| `version` | document | Always `1`. |
| `counts` | document | `"zoom"` for an archive, `"total"` for features: the shape of every `count` and `present`. |
| `layers` | document | One entry per layer, sorted by name. |
| `count` | layer | Features in the layer. |
| `geometry` | layer | Features per geometry type, Multi* folded into the single type. |
| `attributes` | layer | One entry per attribute, sorted by name, at most `maxAttributes`. |
| `present` | attribute | Features that carry a value for the attribute. |
| `type` | attribute | The kind of the attribute, see below. |
| `types` | attribute | Values per JSON type: `string`, `number`, `bigint`, `boolean`. |
| `min`, `max` | attribute | The numeric range, on `integer`, `number` and `mixed-numeric`. |
| `integer` | attribute | Whether every numeric value is an integer, on `mixed-numeric`. |
| `values` | attribute | The distinct values: exact counts or an estimate. |

`type` tells what the values are and which keys the attribute has:

| `type` | Values |
|---|---|
| `string` | only strings |
| `boolean` | only booleans |
| `integer` | only numbers and bigints, all integers |
| `number` | only numbers and bigints, at least one not an integer |
| `mixed` | more than one kind, none numeric |
| `mixed-numeric` | more than one kind, numbers among them |

`values` is exact while an attribute has at most `maxDistinct` distinct values: `distinct` is the true count and `top`
holds the `maxTop` most frequent as `[value, count]` pairs. Past the limit `exact` is `false`, `distinct` is a
HyperLogLog estimate, and `examples` holds the `maxExamples` smallest values instead of `top`.

`null`, missing keys, `NaN`, the infinities, objects and arrays are absent: not a value and not counted in `present`.
Every key is always present where its shape names it, and no other keys appear. [SPEC.md](SPEC.md) defines all of it,
and `@mapka/tilestats/schema/vectorstats-1.json` is the JSON Schema (draft 2020-12) every document validates against.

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
