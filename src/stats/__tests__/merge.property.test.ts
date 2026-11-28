import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { featuresArbitrary } from "../../__tests__/helpers/arbitraries.ts";
import { tilestats } from "../../tilestats.ts";
import { Stats } from "../stats.ts";

const limits = { maxAttributes: 3, maxDistinct: 5, maxTop: 3, maxExamples: 2 };

describe("merge", () => {
  test("is commutative", () =>
    fc.assert(
      fc.asyncProperty(featuresArbitrary, featuresArbitrary, async (a, b) => {
        const [sa, sb] = [await tilestats(a, { limits }), await tilestats(b, { limits })];
        expect(Stats.merge(sa, sb).toJSON()).toEqual(Stats.merge(sb, sa).toJSON());
      }),
    ));

  test("is associative", () =>
    fc.assert(
      fc.asyncProperty(featuresArbitrary, featuresArbitrary, featuresArbitrary, async (a, b, c) => {
        const [sa, sb, sc] = [
          await tilestats(a, { limits }),
          await tilestats(b, { limits }),
          await tilestats(c, { limits }),
        ];
        expect(Stats.merge(Stats.merge(sa, sb), sc).toJSON()).toEqual(Stats.merge(sa, Stats.merge(sb, sc)).toJSON());
      }),
    ));

  test("of two runs equals one run over both", () =>
    fc.assert(
      fc.asyncProperty(featuresArbitrary, featuresArbitrary, async (a, b) => {
        const merged = Stats.merge(await tilestats(a, { limits }), await tilestats(b, { limits }));
        expect(merged.toJSON()).toEqual((await tilestats([...a, ...b], { limits })).toJSON());
      }),
    ));
});
