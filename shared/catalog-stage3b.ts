import { z } from 'zod';

export const PRODUCT_KINDS = ['simple', 'parent_template', 'variant'] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const ATTRIBUTE_DATA_TYPES = ['string', 'number', 'boolean', 'enum'] as const;
export type AttributeDataType = (typeof ATTRIBUTE_DATA_TYPES)[number];

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ATTRIBUTE_CODE_REGEX = /^[a-z][a-z0-9_]{1,63}$/;

const optionalTrimmedString = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .transform((v) => (v.length === 0 ? null : v))
    .nullable()
    .optional();

const safeHttpUrlSchema = z
  .string()
  .trim()
  .max(300)
  .transform((v) => (v.length === 0 ? null : v))
  .nullable()
  .optional()
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL должен начинаться с http:// или https://' },
  );

const queryBoolSchema = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const lower = v.trim().toLowerCase();
      if (lower === 'true' || lower === '1') return true;
      if (lower === 'false' || lower === '0') return false;
    }
    return false;
  });

export const catalogDictionaryIdParamSchema = z.object({
  id: z.string().regex(UUID_REGEX, 'Некорректный UUID идентификатор'),
});

// ---------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------

export const brandListQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  includeInactive: queryBoolSchema,
});
export type BrandListQuery = z.infer<typeof brandListQuerySchema>;

export const createBrandBodySchema = z.object({
  name: z.string().trim().min(1, 'Укажите название бренда').max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .max(120)
    .refine((v) => v.length === 0 || SLUG_REGEX.test(v), {
      message: 'Slug может содержать только латинские буквы, цифры и дефис',
    })
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
  description: optionalTrimmedString(1000),
  country: optionalTrimmedString(80),
  websiteUrl: safeHttpUrlSchema,
  isActive: z.boolean().optional().default(true),
});
export type CreateBrandBody = z.infer<typeof createBrandBodySchema>;

export const updateBrandBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Название бренда не может быть пустым').max(120).optional(),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .min(1)
      .max(120)
      .refine((v) => SLUG_REGEX.test(v), {
        message: 'Slug может содержать только латинские буквы, цифры и дефис',
      })
      .optional(),
    description: optionalTrimmedString(1000),
    country: optionalTrimmedString(80),
    websiteUrl: safeHttpUrlSchema,
    isActive: z.boolean().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Необходимо передать хотя бы одно поле для обновления',
  });
export type UpdateBrandBody = z.infer<typeof updateBrandBodySchema>;

export interface BrandItem {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  country: string | null;
  websiteUrl: string | null;
  isActive: boolean;
  source: 'cloudshop' | 'erp';
  isPreCutoverTest: boolean;
  productsCount: number;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export const categoryListQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  includeInactive: queryBoolSchema,
});
export type CategoryListQuery = z.infer<typeof categoryListQuerySchema>;

export const createCategoryBodySchema = z.object({
  name: z.string().trim().min(1, 'Укажите название категории').max(120),
  parentId: z.string().regex(UUID_REGEX, 'Некорректный UUID родительской категории').nullable().optional(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .max(120)
    .refine((v) => v.length === 0 || SLUG_REGEX.test(v), {
      message: 'Slug может содержать только латинские буквы, цифры и дефис',
    })
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
  sortOrder: z.coerce.number().int().min(-10000).max(100000).optional().default(0),
  isActive: z.boolean().optional().default(true),
});
export type CreateCategoryBody = z.infer<typeof createCategoryBodySchema>;

export const updateCategoryBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Название категории не может быть пустым').max(120).optional(),
    parentId: z.string().regex(UUID_REGEX, 'Некорректный UUID родительской категории').nullable().optional(),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .max(120)
      .refine((v) => v.length === 0 || SLUG_REGEX.test(v), {
        message: 'Slug может содержать только латинские буквы, цифры и дефис',
      })
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    sortOrder: z.coerce.number().int().min(-10000).max(100000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Необходимо передать хотя бы одно поле для обновления',
  });
export type UpdateCategoryBody = z.infer<typeof updateCategoryBodySchema>;

export interface CatalogCategoryAdminItem {
  id: string;
  parentId: string | null;
  parentName: string | null;
  name: string;
  slug: string | null;
  sortOrder: number;
  isActive: boolean;
  source: 'cloudshop' | 'erp';
  erpManagedFields: string[];
  isPreCutoverTest: boolean;
  productsCount: number;
  childrenCount: number;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Product Attributes
// ---------------------------------------------------------------------------

export const attributeListQuerySchema = z.object({
  categoryId: z
    .string()
    .regex(UUID_REGEX, 'Некорректный UUID категории')
    .optional(),
  includeGlobal: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined) return true;
      if (typeof v === 'boolean') return v;
      const lower = v.trim().toLowerCase();
      return !(lower === 'false' || lower === '0');
    }),
  includeInactive: queryBoolSchema,
  onlyVariantAxes: queryBoolSchema,
});
export type AttributeListQuery = z.infer<typeof attributeListQuerySchema>;

const enumOptionsSchema = z
  .array(z.string().trim().min(1).max(120))
  .max(200)
  .transform((arr) => {
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const item of arr) {
      const key = item.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(item);
      }
    }
    return deduped;
  });

export const createAttributeBodySchema = z
  .object({
    code: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        ATTRIBUTE_CODE_REGEX,
        'Код характеристики должен начинаться с латинской буквы и содержать только a-z, 0-9 и _',
      ),
    name: z.string().trim().min(1, 'Укажите название характеристики').max(120),
    categoryId: z.string().regex(UUID_REGEX, 'Некорректный UUID категории').nullable().optional(),
    dataType: z.enum(ATTRIBUTE_DATA_TYPES),
    unit: optionalTrimmedString(32),
    enumOptions: enumOptionsSchema.nullable().optional(),
    isVariantAxis: z.boolean().optional().default(false),
    isRequired: z.boolean().optional().default(false),
    isFilterable: z.boolean().optional().default(true),
    sortOrder: z.coerce.number().int().min(-10000).max(100000).optional().default(0),
    isActive: z.boolean().optional().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.dataType === 'enum') {
      if (!data.enumOptions || data.enumOptions.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['enumOptions'],
          message: 'Для характеристики типа enum необходимо указать хотя бы один вариант значения',
        });
      }
    } else if (data.enumOptions && data.enumOptions.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['enumOptions'],
        message: 'Список вариантов enumOptions допустим только для типа enum',
      });
    }
  });
export type CreateAttributeBody = z.infer<typeof createAttributeBodySchema>;

export const updateAttributeBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Название характеристики не может быть пустым').max(120).optional(),
    categoryId: z.string().regex(UUID_REGEX, 'Некорректный UUID категории').nullable().optional(),
    unit: optionalTrimmedString(32),
    enumOptions: enumOptionsSchema.nullable().optional(),
    isVariantAxis: z.boolean().optional(),
    isRequired: z.boolean().optional(),
    isFilterable: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(-10000).max(100000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Необходимо передать хотя бы одно поле для обновления',
  });
export type UpdateAttributeBody = z.infer<typeof updateAttributeBodySchema>;

export interface ProductAttributeItem {
  id: string;
  code: string;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  dataType: AttributeDataType;
  unit: string | null;
  enumOptions: string[] | null;
  isVariantAxis: boolean;
  isRequired: boolean;
  isFilterable: boolean;
  sortOrder: number;
  isActive: boolean;
  isPreCutoverTest: boolean;
  valuesCount: number;
  createdAt: string;
  updatedAt: string;
}
