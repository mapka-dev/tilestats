import type { Limits } from "../types.ts";

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxAttributes: 1000,
  maxDistinct: 1000,
  maxTop: 100,
  maxExamples: 10,
  maxStringLength: 256,
});

export function resolveLimits(partial: Partial<Limits> = {}): Limits {
  const limits: Limits = { ...DEFAULT_LIMITS, ...partial };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new RangeError(`${name} must be a positive integer, got ${String(value)}`);
    }
  }
  if (limits.maxTop > limits.maxDistinct) {
    throw new RangeError(`maxTop (${limits.maxTop}) must not exceed maxDistinct (${limits.maxDistinct})`);
  }
  return limits;
}
