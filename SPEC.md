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
  "counts": "zoom",
  "layers": [{
    "layer": "transportation",
    "count": { "4": 812, "10": 96000, "14": 1234567 },
    "geometry": { "Point": 0, "LineString": 1200000, "Polygon": 34567 },
    "attributes": [{
      "attribute": "class",
      "present": { "4": 812, "10": 96000, "14": 1234000 },
      "type": "string",
      "types": { "string": 1234000, "number": 0, "bigint": 0, "boolean": 0 },
      "values": { "exact": true, "distinct": 23, "top": [["motorway", 50211], ["primary", 40000]] }
    }, {
      "attribute": "layer",
      "present": { "12": 30000, "14": 52000 },
      "type": "integer",
      "types": { "string": 0, "number": 52000, "bigint": 0, "boolean": 0 },
      "min": -2,
      "max": 5,
      "values": { "exact": true, "distinct": 9, "top": [[0, 40000], [1, 9000]] }
    }, {
      "attribute": "maxspeed",
      "present": { "14": 49200 },
      "type": "mixed-numeric",
      "types": { "string": 1200, "number": 48000, "bigint": 0, "boolean": 0 },
      "min": 5,
      "max": 140,
      "integer": true,
      "values": { "exact": true, "distinct": 31, "top": [[50, 20000], [30, 9000], ["signals", 800]] }
    }, {
      "attribute": "name",
      "present": { "8": 9000, "14": 640000 },
      "type": "string",
      "types": { "string": 649000, "number": 0, "bigint": 0, "boolean": 0 },
      "values": { "exact": false, "distinct": 182000, "examples": ["Aleja Jana Pawła II", "Aleje Jerozolimskie"] }
    }]
  }]
}
```

## Document

The document is an object with exactly `version` (the number `1`), `counts` and `layers`, an array of layers. No other
keys appear, at any level, and every key a shape names is always present: nothing is optional.

`counts` is `"zoom"` for an archive of tiles and `"total"` for a stream of features. It fixes the shape of every
`count` and `present` in the document, see below.

Each layer has `layer` (its name), `count`, `geometry` and `attributes`. Each attribute has `attribute` (its name),
`present`, `type`, `types`, then `min` and `max` and `integer` where `type` has them, then `values`, in that order.

`type` is the kind of the attribute and the discriminator of its shape. Numbers and bigints are both numeric.

| `type`          | values                                            | range keys               |
|-----------------|---------------------------------------------------|--------------------------|
| `string`        | only strings                                      | none                     |
| `boolean`       | only booleans                                     | none                     |
| `integer`       | only numerics, every one an integer               | `min`, `max`             |
| `number`        | only numerics, at least one not an integer        | `min`, `max`             |
| `mixed`         | more than one kind, none numeric                  | none                     |
| `mixed-numeric` | more than one kind, numerics among them           | `min`, `max`, `integer`  |

## Layer count and attribute present

`count` (features of the layer) and `present` (features carrying the attribute) are the only per-zoom numbers.

- With `counts` `"zoom"` (tiles), each is an object keyed by zoom, ascending, with the zoom as a decimal string. The
  value is the number of features in all tiles of that zoom. A feature split across tiles counts once per tile. Every
  tile counts: an archive that stores one tile and uses it at many addresses (ocean, land fill) counts its features
  once per address, as a map shows them. The keys of `present` are the zooms the attribute appears at. A layer
  without features has `count` `{}`.
- With `counts` `"total"` (features), each is a plain number of rows.

## Totals

Every other count is a total over the whole input, summed over zooms for tiles: `geometry`, `types` and the counts in
`top`. Use them for ratios ("97 % LineString"), not for absolute sizes.

## geometry

An object with the number of features per type, always all three of `Point`, `LineString` and `Polygon`, `0` for a
type never seen. Multi geometries are folded into their single form. Features without geometry are not counted here.

## types

Present on every attribute: it is where a reader tells bigints from numbers. An object with the number of values per
type, always all four of `string`, `number`, `bigint` and `boolean`, `0` for a type never seen.

## Absent values

`null`, a missing key, `NaN` and the infinities are absent: not a value, not a type, not counted in `present`. Tiles
cannot tell `null` from missing, so a feature stream does not either. Objects and arrays in a feature stream are absent
too: version 1 has statistics for scalar values only. Per zoom, `count` minus `present` is the number of
features without the attribute.

## bigint

A `bigint` is an integer outside the safe range, beyond plus or minus 2^53 - 1, that arrived as an exact 64-bit
integer. The type follows the value, not the wire encoding: a 64-bit integer inside the safe range counts as `number`
in `types`, so the same data encoded in two tile formats gives the same statistics. A JavaScript `number` always
counts as `number`, even when it is a large integer. An attribute of bigints alone has `type` `integer`.

Exact 64-bit integers come from MLT tiles and from feature streams. MVT tiles are read with `@mapbox/vector-tile`, which
reads every integer as a JavaScript `number`: an MVT integer outside the safe range is the nearest double and counts as
`number`.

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

## values

`values` describes the distinct values and is itself discriminated by `exact`. `distinct` is the number of distinct
values. `exact` is true when `distinct` is at most the distinct limit (`maxDistinct`, default 1000). Then every value
was counted exactly, and `top` holds the `maxTop` (default 100) most frequent values as `[value, count]` pairs, ordered
by count descending, then by value order. `examples` is absent.

Above the limit, `distinct` is a HyperLogLog estimate (see below), `exact` is false, `top` is absent and `examples`
holds the `maxExamples` (default 10) smallest values in value order, without counts.

## Value order

Where order matters, in ties of `top` and in `examples`, values are ordered: booleans (false before true), then numbers
and bigints together numerically (a number before a bigint of equal value), then strings by code unit. Strings are
truncated to `maxStringLength` (default 256 code
units, never between the halves of a surrogate pair) before anything else sees them.

## min, max and integer

Present as `type` says: `min` and `max` on `integer`, `number` and `mixed-numeric`, `integer` on `mixed-numeric` only.
`min` and `max` are taken over numbers and bigints together, exactly; a bigint bound is written with all its digits.
`integer` is true when every number is an integer; bigints always are. On a purely numeric attribute that flag is the
choice between `integer` and `number`.

## Limits

At most `maxAttributes` (default 1000) attributes are kept per layer, the smallest names by code unit. Layers and
attributes are arrays sorted by name by code unit, so names that look like integers keep that order and are not
reordered the way object keys would be.

## HyperLogLog

The estimate in `distinct` is part of version 1 and never changes within it. It is the HyperLogLog of
[distillate](https://github.com/akshay-xp/distillate) 0.19.3, hash variant 0:

- Precision 12: m = 4096 registers.
- A value is hashed as its key, the UTF-8 bytes of a type letter followed by the value: `s` and the string for
  strings, `n` and the decimal text of the number (JavaScript `String(number)`, with -0 as 0) for numbers, `i` and the
  decimal digits for bigints, `b1` or `b0` for booleans. A bigint inside the safe
  range is a number and uses `n`.
- The hash is MurmurHash3 x86 128-bit with seed 0. Of its first output word `w0`, the top 12 bits are the register
  index; the rank is 1 plus the number of leading zeros of the remaining bits followed by the second word `w1`.
- The estimate is Ertl's improved raw estimator (Ertl, "New cardinality estimation algorithms for HyperLogLog
  sketches", 2017), which needs no switch to linear counting and has no bias bump at small cardinalities.
- `distinct` is the estimate rounded to an integer, and at least `maxDistinct + 1`, so an estimated attribute always
  reports more distinct values than the limit.

The standard error is about 1.6 %.
