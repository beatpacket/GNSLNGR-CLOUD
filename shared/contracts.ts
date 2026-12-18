import { z } from 'zod';

export const bootstrapAdminSchema = z.object({
  email: z.string().trim().email('Укажите корректный email').max(255),
  fullName: z.string().trim().min(2, 'Укажите имя сотрудника').max(150),
  password: z
    .string()
    .min(10, 'Пароль должен содержать минимум 10 символов')
    .max(128, 'Пароль слишком длинный'),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Укажите корректный email').max(255),
  password: z.string().min(1, 'Введите пароль').max(128),
});

export const updateSettingSchema = z.object({
  value: z.unknown(),
  description: z.string().max(500).optional(),
});

export const enqueueTestJobSchema = z.object({
  note: z.string().trim().max(200).optional(),
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const catalogProductsQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .max(200, 'Поисковый запрос слишком длинный')
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  categoryId: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .refine(
      (v) => v === undefined || v === 'uncategorized' || UUID_REGEX.test(v),
      'Некорректный идентификатор категории',
    ),
  tagId: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .refine((v) => v === undefined || UUID_REGEX.test(v), 'Некорректный идентификатор тега'),
  sortBy: z
    .enum(['name', 'retail_price', 'sku', 'external_code', 'updated_at'])
    .default('name'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type BootstrapAdminInput = z.infer<typeof bootstrapAdminSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type UpdateSettingInput = z.infer<typeof updateSettingSchema>;
export type EnqueueTestJobInput = z.infer<typeof enqueueTestJobSchema>;
export type CatalogProductsQueryInput = z.infer<typeof catalogProductsQuerySchema>;
