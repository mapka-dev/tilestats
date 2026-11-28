# vectorstats, version 1

vectorstats is the output format of `@mapka/tilestats`: per-layer statistics of a vector tile archive or a feature
stream, written as JSON for people and for AI agents. This document defines it. The format has its own versioned
definition because the statistics other tools write for tiles carry no exact counts per zoom, no bigints and no
statement of how far a number can be trusted.

The JSON Schema (draft 2020-12) is `schema/vectorstats-1.json`, shipped with the package. Every document in this format
validates against it.

## Example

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

## Document

The document is an object with exactly `version` (the number `1`) and `layers`, an array of layers. No other keys
appear, at any level.

Each layer has `layer` (its name), `count`, `geometry` and `attributes`. Each attribute has `attribute` (its name),
`present`, `type`, `types`, then `min`, `max` and `integer` where `type` allows them, then `values`, in that order.

`type` is the kind of the attribute and the discriminator of its shape: `string`, `number`, `boolean` or `json` when
every value has that kind (numbers and bigints are both `number`), else `mixed`. A `number` attribute always has `min`,
`max` and `integer`. A `mixed` attribute has them exactly when `types` has `number` or `bigint`. `string`, `boolean`
and `json` attributes never have them.

## Layer count and attribute present

`count` (features of the layer) and `present` (features carrying the attribute) are the only per-zoom numbers.

- From tiles, each is an object keyed by zoom, ascending, with the zoom as a decimal string. The value is the number
  of features in the tiles of that zoom. A feature split across tiles counts once per tile, but only within its zoom.
  The keys of `present` are the zooms the attribute appears at.
- From features, each is a plain number of rows.

Which form a reader gets tells it which kind of input it was. There is no separate label. A layer without features
from tiles has `count` `{}`.

## Totals

Every other count is a total over the whole input, summed over zooms for tiles: `geometry`, `types` and the counts in
`top`. Use them for ratios ("97 % LineString"), not for absolute sizes.

## geometry

An object with the number of features per type: `Point`, `LineString`, `Polygon`. Multi geometries are folded into
their single form. Types never seen are absent, and so are features without geometry.

## types

Present on every attribute: it is where a reader tells bigints from numbers. An object with the number of values per type among `string`, `number`, `bigint`, `boolean` and `json`. Types never
seen are absent. `null` and missing values count as absent, not as a type.

## bigint

A `bigint` is an integer outside the safe range, beyond plus or minus 2^53 - 1, that arrived as an exact 64-bit
integer. The type follows the value, not the wire encoding: a 64-bit integer inside the safe range is a `number`, so
the same data encoded in two tile formats gives the same statistics. A JavaScript `number` is always a `number`, even
when it is a large integer.

In the JSON text a bigint is a JSON number with all its digits, for example `9223372036854775807`. The file is exact.
A reader using plain `JSON.parse` gets the nearest double, `9223372036854776000`, which is enough for most uses. A
reader that needs the digits uses the reviver's `context.source`:

```js
const stats = JSON.parse(text, (key, value, context) =>
  typeof value === "number" && !Number.isSafeInteger(value) && /^-?\d+$/.test(context.source)
    ? BigInt(context.source)
    : value,
);
```

This turns every integer written outside the safe range into a `bigint`, in `top`, `examples`, `min` and `max`.
Integers inside the safe range stay numbers. A JavaScript `number` of magnitude 2^53 or more is also written as plain
digits (below 10^21, where JavaScript switches to exponent notation), so the reviver turns it into a `bigint` too, and
`types` is what tells a bigint from a number.

## json

`json` values are objects and arrays, such as map columns of a tile and dataset properties holding JSON. Each is
counted as its canonical JSON text: no whitespace, object keys sorted by code unit at every level, so equal values
count as one whatever their key order. In `top` and `examples` it appears as that text, a string, truncated like any
string. Bigints inside it are written with all their digits. Keys inside nested values get no statistics in version 1.

## values

`values` describes the distinct values and is itself discriminated by `exact`. `distinct` is the number of distinct
values. `exact` is true when `distinct` is at most the distinct limit (`maxDistinct`, default 1000). Then every value
was counted exactly, and `top` holds the `maxTop` (default 100) most frequent values as `[value, count]` pairs, ordered
by count descending, then by value order. `examples` is absent.

Above the limit, `distinct` is a HyperLogLog estimate (see below), `exact` is false, `top` is absent and `examples`
holds the `maxExamples` (default 10) smallest values in value order, without counts.

## Value order

Where order matters, in ties of `top` and in `examples`, values are ordered: booleans (false before true), then numbers
and bigints together numerically, then strings by code unit, then json by its canonical text by code unit. A string and
a json value with the same text are distinct values. Strings are truncated to `maxStringLength` (default 256 code
units, never between the halves of a surrogate pair) before anything else sees them.

## min, max and integer

Present as `type` says: always on `number`, never on `string`, `boolean` and `json`, and on `mixed` when it has numbers
or bigints. `min` and `max` are taken over both exactly;
a bigint bound is written with all its digits. `integer` is true when every number is an integer; bigints always are.

## Limits

At most `maxAttributes` (default 1000) attributes are kept per layer, the smallest names by code unit. Layers and
attributes are arrays sorted by name by code unit, so names that look like integers keep that order and are not
reordered the way object keys would be.

With sampling, every count covers the sampled tiles only.

## HyperLogLog

The estimate in `distinct` is part of version 1 and never changes within it. Parameters:

- Precision 12: m = 4096 registers of one byte each.
- A value is hashed as its key, the UTF-8 bytes of a type letter followed by the value: `s` and the string for
  strings, `n` and the decimal text of the number (JavaScript `String(number)`, with -0 as 0) for numbers, `i` and the
  decimal digits for bigints, `b1` or `b0` for booleans, `j` and the canonical text for json. A bigint inside the safe
  range is a number and uses `n`.
- The hash is MurmurHash3 x86 32-bit (unsigned result). `h1` is the hash with seed 0 and `h2` the hash with seed
  `0x9747b28c`.
- The register index is the top 12 bits of `h1`, that is `h1 >>> 20`.
- The rank is 1 plus the number of leading zeros of the 52-bit word `(h1 & 0xfffff) * 2^32 + h2`, so at most 53. A
  register keeps the largest rank seen.
- The raw estimate is `alpha * m^2 / sum(2^-r)` over the registers, with `alpha = 0.7213 / (1 + 1.079 / m)`. When the
  raw estimate is at most `2.5 * m` and some register is zero, the estimate is the linear count `m * ln(m / zeros)`
  instead.
- `distinct` is the estimate rounded to an integer, and at least `maxDistinct + 1`, so an estimated attribute always
  reports more distinct values than the limit.

The standard error is about 1.6 %.
