import { expect, test } from "vitest";
import { DEFAULT_LIMITS, resolveLimits } from "../limits.ts";

test("default limits match the spec", () =>
  expect(DEFAULT_LIMITS).toEqual({
    maxAttributes: 1000,
    maxDistinct: 1000,
    maxTop: 100,
    maxExamples: 10,
    maxStringLength: 256,
  }));

test("resolveLimits with no argument returns the defaults", () => expect(resolveLimits()).toEqual(DEFAULT_LIMITS));
