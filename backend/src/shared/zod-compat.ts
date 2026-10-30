import {z} from 'zod';

export function optionalWithoutDefault<T extends z.core.$ZodType>(schema: T) {
  return z.union([z.undefined(), schema] as const).optional();
}

/** PATCH: undefined means no change, even when the create schema has defaults. */
export function partialWithoutDefaults<T extends z.ZodRawShape, C extends z.core.$ZodObjectConfig>(schema: z.ZodObject<T, C>) {
  const shape = {} as {[K in keyof T]: z.ZodOptional<z.ZodUnion<readonly [z.ZodUndefined, T[K]]>>};
  for (const key of Object.keys(schema.shape) as (keyof T)[]) {
    shape[key] = optionalWithoutDefault(schema.shape[key]!);
  }
  return schema.partial().extend(shape);
}

// The existing ISO contract accepts minute precision and colonless offsets.
// Retained from Zod3's documented datetime validator, with calendar validation.
const dateSource = String.raw`((\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\d|3[01])|(0[469]|11)-(0[1-9]|[12]\d|30)|(02)-(0[1-9]|1\d|2[0-8])))`;
export function dateTimeText(options: {offset?: boolean} = {}) {
  const time = String.raw`([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?`;
  const zone = options.offset ? String.raw`(Z|[+-]\d{2}:?\d{2})` : 'Z';
  return z.string().regex(new RegExp(`^${dateSource}T${time}${zone}$`), 'Invalid datetime');
}
