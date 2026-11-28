import fc from "fast-check";
import type { Feature, GeometryType, Value } from "../../types.ts";

const geometries: (GeometryType | null)[] = [
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  null,
];

const valueArbitrary: fc.Arbitrary<Value> = fc.oneof(
  fc.constantFrom("a", "b", "c", "dd", "x".repeat(40)),
  fc.constantFrom(0, 1, -1, 2.5, 100, 1e21, -0),
  fc.constantFrom(2n ** 60n, -(2n ** 70n), 2n ** 53n, 7n),
  fc.boolean(),
  fc.constantFrom<Value>([1, 2], { a: 1 }, { b: [true, null], a: "z" }, []),
  fc.constant(null),
);

const featureArbitrary: fc.Arbitrary<Feature> = fc.record({
  layer: fc.constantFrom("roads", "water", "poi"),
  geometry: fc.constantFrom(...geometries),
  properties: fc.dictionary(fc.constantFrom("p1", "p2", "p3", "p4", "p5"), valueArbitrary, {
    minKeys: 0,
    maxKeys: 5,
  }),
});

export const featuresArbitrary = fc.array(featureArbitrary, { maxLength: 25 });
