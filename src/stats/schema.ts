import { z } from "zod";
import type { RawInteger } from "../types.ts";
import { HyperLogLog } from "./hll.ts";
import { compareVals, fromKey, type Val } from "./value.ts";

/** Names for the `$defs` of the generated JSON Schema, and extra keywords zod cannot express. */
export const jsonSchemaMetadata = z.registry<{ id: string } & Record<string, unknown>>();

const count = z.int().min(0).register(jsonSchemaMetadata, { id: "count" });

export const CountsSchema = z
  .union([count, z.record(z.string().regex(/^(0|[1-9]\d*)$/), count)])
  .register(jsonSchemaMetadata, { id: "counts" });

const GeometrySchema = z.strictObject({
  Point: count.optional(),
  LineString: count.optional(),
  Polygon: count.optional(),
});

const TypesSchema = z.strictObject({
  string: count.optional(),
  number: count.optional(),
  bigint: count.optional(),
  boolean: count.optional(),
  json: count.optional(),
});

// Output

export const RawIntegerSchema = z.custom<RawInteger>((value) => JSON.isRawJSON(value), {
  error: "Expected an integer written with JSON.rawJSON",
});

const OutputValueSchema = z
  .union([z.string(), z.number(), z.boolean(), RawIntegerSchema])
  .register(jsonSchemaMetadata, { id: "value" });

const bound = z.union([z.number(), RawIntegerSchema]);

const range = {
  min: bound,
  max: bound,
  integer: z.boolean(),
};

const hasNumerics = (types: z.infer<typeof TypesSchema>) =>
  types.number !== undefined || types.bigint !== undefined;

export const ValuesSchema = z
  .discriminatedUnion("exact", [
    z.strictObject({ exact: z.literal(true), distinct: count, top: z.array(z.tuple([OutputValueSchema, z.int().min(1)])) }),
    z.strictObject({ exact: z.literal(false), distinct: count, examples: z.array(OutputValueSchema) }),
  ])
  .register(jsonSchemaMetadata, { id: "values" });

const AttributeBaseSchema = z.strictObject({
  attribute: z.string(),
  present: CountsSchema,
  types: TypesSchema,
  values: ValuesSchema,
});

const StringAttributeSchema = AttributeBaseSchema.extend({ type: z.literal("string") });
const BooleanAttributeSchema = AttributeBaseSchema.extend({ type: z.literal("boolean") });
const JsonAttributeSchema = AttributeBaseSchema.extend({ type: z.literal("json") });
const NumberAttributeSchema = AttributeBaseSchema.extend({ type: z.literal("number"), ...range });

export const MixedAttributeSchema = AttributeBaseSchema.extend({
  type: z.literal("mixed"),
  min: bound.optional(),
  max: bound.optional(),
  integer: z.boolean().optional(),
}).superRefine((attribute, ctx) => {
  const numerics = hasNumerics(attribute.types);
  for (const key of ["min", "max", "integer"] as const) {
    if (numerics && attribute[key] === undefined) {
      ctx.addIssue({ code: "custom", path: [key], message: `A mixed attribute with numbers has ${key}` });
    } else if (!numerics && attribute[key] !== undefined) {
      ctx.addIssue({ code: "custom", path: [key], message: `A mixed attribute without numbers has no ${key}` });
    }
  }
});

export const VectorStatsAttributeSchema = z
  .discriminatedUnion("type", [
    StringAttributeSchema,
    BooleanAttributeSchema,
    JsonAttributeSchema,
    NumberAttributeSchema,
    MixedAttributeSchema,
  ])
  .register(jsonSchemaMetadata, { id: "attribute" });

export const VectorStatsLayerSchema = z
  .strictObject({
    layer: z.string(),
    count: CountsSchema,
    geometry: GeometrySchema,
    attributes: z.array(VectorStatsAttributeSchema),
  })
  .register(jsonSchemaMetadata, { id: "layer" });

export const VectorStatsSchema = z.strictObject({
  version: z.literal(1),
  layers: z.array(VectorStatsLayerSchema),
});

// State

function parseKey(key: string): Val | undefined {
  try {
    return fromKey(key);
  } catch {
    return undefined;
  }
}

const ValueKeySchema = z.string().refine((key) => parseKey(key) !== undefined, {
  error: (issue) => `Malformed value key ${JSON.stringify(issue.input)}`,
});

const registerBytes = 1 << HyperLogLog.precision;

const SketchSchema = z
  .base64()
  .refine((text) => Buffer.from(text, "base64").length === registerBytes, {
    error: `A sketch has ${registerBytes} registers`,
  });

const positive = z.int().min(1);

export const LimitsSchema = z
  .strictObject({
    maxAttributes: positive,
    maxDistinct: positive,
    maxTop: positive,
    maxExamples: positive,
    maxStringLength: positive,
  })
  .refine((limits) => limits.maxTop <= limits.maxDistinct, {
    path: ["maxTop"],
    error: "maxTop must not exceed maxDistinct",
  });

function isNumericKey(key: string): boolean {
  return key[0] === "n" || key[0] === "i";
}

const NumericKeySchema = ValueKeySchema.refine(isNumericKey, {
  error: "A bound must be a number or a bigint key",
});

const RangeJSONSchema = z.strictObject({
  min: NumericKeySchema,
  max: NumericKeySchema,
  integer: z.boolean(),
});

const AttributeJSONBaseSchema = z.strictObject({
  present: CountsSchema,
  types: TypesSchema,
  range: RangeJSONSchema.optional(),
});

function checkRange(
  attribute: { types: z.infer<typeof TypesSchema>; range?: unknown },
  ctx: z.RefinementCtx,
): void {
  const numerics = hasNumerics(attribute.types);
  if (numerics && attribute.range === undefined) {
    ctx.addIssue({ code: "custom", path: ["range"], message: "An attribute with numbers has a range" });
  } else if (!numerics && attribute.range !== undefined) {
    ctx.addIssue({ code: "custom", path: ["range"], message: "An attribute without numbers has no range" });
  }
}

const ExactAttributeJSONSchema = AttributeJSONBaseSchema.extend({
  exact: z.literal(true),
  values: z.array(z.tuple([ValueKeySchema, z.int().min(1)])),
}).superRefine((attribute, ctx) => {
  checkRange(attribute, ctx);
  const seen = new Set<string>();
  for (const [i, [key]] of attribute.values.entries()) {
    if (seen.has(key)) {
      ctx.addIssue({ code: "custom", path: ["values", i], message: `Duplicate value ${key}` });
    }
    seen.add(key);
  }
});

const SketchedAttributeJSONSchema = AttributeJSONBaseSchema.extend({
  exact: z.literal(false),
  sketch: SketchSchema,
  examples: z.array(ValueKeySchema),
}).superRefine((attribute, ctx) => {
  checkRange(attribute, ctx);
  // A malformed key has its own issue; the refinement still runs over the rest.
  const examples = attribute.examples.map(parseKey);
  for (let i = 1; i < examples.length; i++) {
    const [previous, current] = [examples[i - 1], examples[i]];
    if (previous !== undefined && current !== undefined && compareVals(previous, current) >= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["examples", i],
        message: "Examples are sorted and distinct",
      });
    }
  }
});

export const AttributeJSONSchema = z.discriminatedUnion("exact", [
  ExactAttributeJSONSchema,
  SketchedAttributeJSONSchema,
]);

export const LayerJSONSchema = z.strictObject({
  count: CountsSchema,
  geometry: GeometrySchema,
  attributes: z.record(z.string(), AttributeJSONSchema),
});

export const StatsJSONSchema = z
  .strictObject({
    version: z.literal(1, { error: (issue) => `Unsupported stats version ${String(issue.input)}` }),
    limits: LimitsSchema,
    zoomed: z.boolean(),
    layers: z.record(z.string(), LayerJSONSchema),
  })
  .superRefine((stats, ctx) => {
    const { limits, zoomed } = stats;
    const countShape = (counts: z.infer<typeof CountsSchema>, path: (string | number)[]) => {
      if ((typeof counts === "number") === zoomed) {
        ctx.addIssue({
          code: "custom",
          path,
          message: zoomed
            ? "A zoomed count is a record keyed by zoom"
            : "A count is a number when not zoomed",
        });
      }
    };
    for (const [name, layer] of Object.entries(stats.layers)) {
      const path = ["layers", name];
      countShape(layer.count, [...path, "count"]);
      const attributes = Object.entries(layer.attributes);
      if (attributes.length > limits.maxAttributes) {
        ctx.addIssue({
          code: "custom",
          path: [...path, "attributes"],
          message: `A layer has at most ${limits.maxAttributes} attributes, got ${attributes.length}`,
        });
      }
      for (const [attributeName, attribute] of attributes) {
        const at = [...path, "attributes", attributeName];
        countShape(attribute.present, [...at, "present"]);
        if (attribute.exact && attribute.values.length > limits.maxDistinct) {
          ctx.addIssue({
            code: "custom",
            path: [...at, "values"],
            message: `An attribute has at most ${limits.maxDistinct} values`,
          });
        }
        if (!attribute.exact && attribute.examples.length > limits.maxExamples) {
          ctx.addIssue({
            code: "custom",
            path: [...at, "examples"],
            message: `An attribute has at most ${limits.maxExamples} examples`,
          });
        }
      }
    }
  });
