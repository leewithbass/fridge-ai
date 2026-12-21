import { z } from 'zod';

export const LocationEnum = z.enum(['fridge', 'freezer', 'pantry']);
export type Location = z.infer<typeof LocationEnum>;

export const SourceTypeEnum = z.enum(['food_photo', 'paper_receipt', 'app_screenshot']);
export type SourceType = z.infer<typeof SourceTypeEnum>;

export const BatchSourceTypeEnum = z.enum([
  'food_photo',
  'paper_receipt',
  'app_screenshot',
  'manual',
]);

export const ItemStatusEnum = z.enum(['active', 'consumed', 'discarded']);
export const EventActionEnum = z.enum([
  'add',
  'edit',
  'consume_all',
  'deduct',
  'discard',
  'restore',
]);

export const IdParamSchema = z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/);
export const ImageMimeEnum = z.enum(['image/jpeg', 'image/png', 'image/webp']);

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((val) => {
    const [y, m, d] = val.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() === m - 1 &&
      dt.getUTCDate() === d
    );
  }, '无效的日历日期');

export const QuantitySchema = z
  .number()
  .finite()
  .min(0.001)
  .max(999999)
  .refine(
    (n) => Math.abs(Math.round(n * 1000) - n * 1000) < 1e-6,
    '最多支持 3 位小数'
  );

export function toQuantityMilli(q: number): number {
  return Math.round(q * 1000);
}

export function fromQuantityMilli(milli: number): number {
  return Number((milli / 1000).toFixed(3));
}

export const LlmItemSchema = z
  .object({
    raw_name: z.string().max(200).nullable(),
    name: z.string().max(120).nullable(),
    quantity: z.number().finite().positive().max(999999).nullable(),
    unit: z.string().max(24).nullable(),
    package_spec: z.string().max(80).nullable(),
    location: LocationEnum.nullable(),
    confidence: z.number().finite().min(0).max(1).nullable(),
    warnings: z.array(z.string().max(200)).max(10).default([]),
  })
  .strict();

export const LlmRecognizeOutputSchema = z
  .object({
    source_type: SourceTypeEnum,
    merchant: z.string().max(120).nullable(),
    purchased_at: IsoDateSchema.nullable(),
    warnings: z.array(z.string().max(200)).max(20).default([]),
    items: z.array(LlmItemSchema).max(200),
  })
  .strict();

export type LlmRecognizeOutput = z.infer<typeof LlmRecognizeOutputSchema>;

export const ManualItemCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  raw_name: z.string().trim().max(200).nullable().optional(),
  quantity: QuantitySchema,
  unit: z.string().trim().min(1).max(24),
  package_spec: z.string().trim().max(80).nullable().optional(),
  location: LocationEnum,
  purchased_at: IsoDateSchema.nullable().optional(),
});

export const ItemPatchSchema = z.object({
  version: z.number().int().min(0),
  name: z.string().trim().min(1).max(120).optional(),
  quantity: QuantitySchema.optional(),
  unit: z.string().trim().min(1).max(24).optional(),
  package_spec: z.string().trim().max(80).nullable().optional(),
  location: LocationEnum.optional(),
});

export const ConsumeSchema = z.object({
  action: z.enum(['consume_all', 'deduct', 'discard', 'restore']),
  quantity: QuantitySchema.optional(),
  version: z.number().int().min(0),
  operation_id: IdParamSchema.optional(),
});

export const BatchItemUpdateSchema = z.object({
  id: IdParamSchema.optional(),
  raw_name: z.string().trim().max(200).nullable().optional(),
  name: z.string().trim().max(120).nullable().optional(),
  quantity: QuantitySchema.nullable().optional(),
  unit: z.string().trim().max(24).nullable().optional(),
  package_spec: z.string().trim().max(80).nullable().optional(),
  location: LocationEnum.nullable().optional(),
  selected: z.boolean(),
  remember_alias: z.boolean().default(false),
});

export const BatchPatchSchema = z.object({
  version: z.number().int().min(0),
  items: z.array(BatchItemUpdateSchema).max(200),
});

export const BatchCommitSchema = z.object({
  batch_id: IdParamSchema,
  version: z.number().int().min(0),
  selected_ids: z.array(IdParamSchema).min(1).max(200),
  allow_duplicate: z.boolean().default(false),
});

export const SettingsPatchSchema = z.object({
  version: z.number().int().min(0),
  custom_api_enabled: z.boolean(),
  api_base_url: z.string().trim().max(300),
  api_key: z.string().trim().max(500).optional(),
  clear_api_key: z.boolean().optional(),
  vision_model: z.string().trim().max(120),
  auto_delete_image: z.boolean(),
  keep_name_aliases: z.boolean(),
});

export const TestConnectionSchema = z.object({
  api_base_url: z.string().trim().min(1).max(300),
  vision_model: z.string().trim().min(1).max(120),
  api_key: z.string().trim().max(500).optional(),
  use_saved_key: z.boolean().default(false),
});

export const AliasQuerySchema = z.object({
  q: z.string().trim().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const AliasIdParamSchema = z.coerce.number().int().positive();

export const LoginSchema = z.object({
  token: z.string().min(1).max(256),
});

export const ImageRouteParamsSchema = z.object({
  id: IdParamSchema,
  imageId: IdParamSchema,
});
