import { z } from "zod";

/** `zoom`: an archive, counted per zoom of its tiles. `total`: a feature stream, counted in rows. */
export type CountMode = "zoom" | "total";

export interface CountsJSON {
  /** Keyed by zoom, ascending. */
  zoom: Record<string, number>;
  total: number;
}

/** An integer outside the safe range, as text that `JSON.stringify` writes unquoted. */
export type RawInteger = ReturnType<typeof JSON.rawJSON>;

/** Names for the `$defs` of the generated JSON Schema, and extra keywords zod cannot express. */
export const jsonSchemaMetadata = z.registry<{ id: string } & Record<string, unknown>>();

const count = z.int().min(0).register(jsonSchemaMetadata, { id: "count" });

const positive = z.int().min(1);

const ZoomCountsSchema = z
  .record(z.string().regex(/^(0|[1-9]\d*)$/), count)
  .register(jsonSchemaMetadata, { id: "zoomCounts" });

const GeometrySchema = z
  .strictObject({ Point: count, LineString: count, Polygon: count })
  .register(jsonSchemaMetadata, { id: "geometry" });

const TypesSchema = z
  .strictObject({ string: count, number: count, bigint: count, boolean: count })
  .register(jsonSchemaMetadata, { id: "types" });

export type GeometryCounts = z.infer<typeof GeometrySchema>;
export type TypeCounts = z.infer<typeof TypesSchema>;

// Output values

export const RawIntegerSchema = z.custom<RawInteger>(value => JSON.isRawJSON(value), {
  error: "Expected an integer written with JSON.rawJSON",
});

export type OutputValue = string | number | boolean | RawInteger;

const OutputValueSchema = z
  .union([z.string(), z.number(), z.boolean(), RawIntegerSchema])
  .register(jsonSchemaMetadata, { id: "value" });

const BoundSchema = z.union([z.number(), RawIntegerSchema]).register(jsonSchemaMetadata, { id: "bound" });

const ValuesSchema = z
  .discriminatedUnion("exact", [
    z.strictObject({
      exact: z.literal(true),
      distinct: count,
      top: z.array(z.tuple([OutputValueSchema, positive])),
    }),
    z.strictObject({ exact: z.literal(false), distinct: count, examples: z.array(OutputValueSchema) }),
  ])
  .register(jsonSchemaMetadata, { id: "values" });

const PlainBodySchema = z.strictObject({
  type: z.enum(["string", "boolean", "mixed"]),
  types: TypesSchema,
  values: ValuesSchema,
});

const NumericBodySchema = z.strictObject({
  type: z.enum(["integer", "number"]),
  types: TypesSchema,
  min: BoundSchema,
  max: BoundSchema,
  values: ValuesSchema,
});

const MixedNumericBodySchema = z.strictObject({
  type: z.literal("mixed-numeric"),
  types: TypesSchema,
  min: BoundSchema,
  max: BoundSchema,
  integer: z.boolean(),
  values: ValuesSchema,
});

export type AttributeBody =
  | z.infer<typeof PlainBodySchema>
  | z.infer<typeof NumericBodySchema>
  | z.infer<typeof MixedNumericBodySchema>;

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the zod type is the inferred one
function vectorStatsSchema<M extends CountMode, C extends z.ZodType<CountsJSON[M]>>(mode: M, counts: C) {
  const named = { attribute: z.string(), present: counts };
  const attribute = z
    .discriminatedUnion("type", [
      z.strictObject({ ...named, ...PlainBodySchema.shape }),
      z.strictObject({ ...named, ...NumericBodySchema.shape }),
      z.strictObject({ ...named, ...MixedNumericBodySchema.shape }),
    ])
    .register(jsonSchemaMetadata, { id: `${mode}Attribute` });
  const layer = z
    .strictObject({
      layer: z.string(),
      count: counts,
      geometry: GeometrySchema,
      attributes: z.array(attribute),
    })
    .register(jsonSchemaMetadata, { id: `${mode}Layer` });
  return z.strictObject({ version: z.literal(1), counts: z.literal(mode), layers: z.array(layer) });
}

const ZoomVectorStatsSchema = vectorStatsSchema("zoom", ZoomCountsSchema);
const TotalVectorStatsSchema = vectorStatsSchema("total", count);

export const VectorStatsSchema = z.discriminatedUnion("counts", [ZoomVectorStatsSchema, TotalVectorStatsSchema]);

interface VectorStatsByMode {
  zoom: z.infer<typeof ZoomVectorStatsSchema>;
  total: z.infer<typeof TotalVectorStatsSchema>;
}

export type VectorStats<M extends CountMode = CountMode> = VectorStatsByMode[M];

export type VectorStatsAttribute<M extends CountMode = CountMode> = {
  attribute: string;
  present: CountsJSON[M];
} & AttributeBody;

export interface VectorStatsLayer<M extends CountMode = CountMode> {
  layer: string;
  count: CountsJSON[M];
  geometry: GeometryCounts;
  attributes: VectorStatsAttribute<M>[];
}

// Options

const LimitsSchema = z
  .strictObject({
    maxAttributes: positive.default(1000),
    maxDistinct: positive.default(1000),
    maxTop: positive.default(100),
    maxExamples: positive.default(10),
    maxStringLength: positive.default(256),
  })
  .refine(limits => limits.maxTop <= limits.maxDistinct, {
    path: ["maxTop"],
    error: "maxTop must not exceed maxDistinct",
  });

/** Any subset of the limits; the rest take their defaults. */
export const OptionsSchema = z.strictObject({ limits: LimitsSchema.prefault({}) });

export type Options = z.input<typeof OptionsSchema>;
export type Limits = z.output<typeof LimitsSchema>;
