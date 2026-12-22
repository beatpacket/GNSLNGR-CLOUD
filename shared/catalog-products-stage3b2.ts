import { z } from 'zod';
import {
  ATTRIBUTE_DATA_TYPES,
  PRODUCT_KINDS,
  type AttributeDataType,
  type ProductKind,
} from './catalog-stage3b.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONEY_REGEX = /^\d{1,12}(?:\.\d{1,2})?$/;
const WEIGHT_REGEX = /^\d{1,6}(?:\.\d{1,4})?$/;
const BARCODE_REGEX = /^[A-Za-z0-9\-_.]{3,64}$/;
const SAFE_KEY_REGEX = /^[a-z][a-z0-9_]{0,63}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const MANUAL_PRICE_TYPES = ['retail', 'storefront'] as const;
export type ManualPriceType = (typeof MANUAL_PRICE_TYPES)[number];

export const BARCODE_TYPES = ['EAN13', 'EAN8', 'UPC', 'CODE128', 'QR', 'INTERNAL', 'OTHER'] as const;
export type BarcodeType = (typeof BARCODE_TYPES)[number];

function normalizeDecimalString(raw: string | number, scale: number): string {
  const str = typeof raw === 'number' ? raw.toFixed(scale) : raw.trim().replace(',', '.');
  const [intPart = '0', fracPart = ''] = str.split('.');
  const cleanInt = intPart.replace(/^0+(?=\d)/, '') || '0';
  const paddedFrac = fracPart.padEnd(scale, '0').slice(0, scale);
  return `${cleanInt}.${paddedFrac}`;
}

export function moneyToCents(raw: string): bigint {
  const normalized = normalizeDecimalString(raw, 2);
  const [intPart, fracPart] = normalized.split('.');
  return BigInt(intPart!) * 100n + BigInt(fracPart!);
}

const optionalTrimmedText = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .transform((v) => (v.length === 0 ? null : v))
    .nullable()
    .optional();

const moneyInputSchema = z
  .union([z.string(), z.number()])
  .transform((val) => (typeof val === 'number' ? val.toFixed(2) : val.trim().replace(',', '.')))
  .refine((val) => MONEY_REGEX.test(val), {
    message: 'Сумма должна быть неотрицательным числом с точностью до 2 знаков (например, 1500.00)',
  })
  .transform((val) => normalizeDecimalString(val, 2));

const optionalWeightSchema = z
  .union([z.string(), z.number(), z.null()])
  .transform((val) => {
    if (val === null) return null;
    const str = typeof val === 'number' ? String(val) : val.trim().replace(',', '.');
    return str.length === 0 ? null : str;
  })
  .refine((val) => val === null || WEIGHT_REGEX.test(val), {
    message: 'Вес должен быть неотрицательным числом с точностью до 4 знаков',
  })
  .transform((val) => (typeof val === 'string' ? normalizeDecimalString(val, 4) : val))
  .optional();

export const dimensionsCmSchema = z
  .object({
    length: z.coerce.number().min(0).max(10000).optional(),
    width: z.coerce.number().min(0).max(10000).optional(),
    height: z.coerce.number().min(0).max(10000).optional(),
  })
  .strict()
  .nullable()
  .optional();

export const variantAttributesMapSchema = z
  .record(z.string(), z.string().trim().min(1).max(120))
  .superRefine((obj, ctx) => {
    const keys = Object.keys(obj);
    if (keys.length > 16) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Допустимо не более 16 осей модификации на один вариант',
      });
    }
    for (const key of keys) {
      if (FORBIDDEN_KEYS.has(key) || !SAFE_KEY_REGEX.test(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: 'Ключ оси модификации должен соответствовать формату кода характеристики (a-z, 0-9, _)',
        });
      }
    }
  })
  .nullable()
  .optional();

export const productAttributeValueInputSchema = z.object({
  attributeId: z.string().regex(UUID_REGEX, 'Некорректный UUID характеристики'),
  value: z.union([z.string().max(1000), z.number().finite(), z.boolean(), z.null()]),
});
export type ProductAttributeValueInput = z.infer<typeof productAttributeValueInputSchema>;

export const setProductAttributesBodySchema = z.object({
  values: z
    .array(productAttributeValueInputSchema)
    .max(200)
    .refine(
      (arr) => new Set(arr.map((v) => v.attributeId)).size === arr.length,
      'В одном запросе нельзя передавать дублирующиеся attributeId',
    ),
});
export type SetProductAttributesBody = z.infer<typeof setProductAttributesBodySchema>;

export const productBarcodeIdParamSchema = z.object({
  id: z.string().regex(UUID_REGEX, 'Некорректный UUID товара'),
  barcodeId: z.string().regex(UUID_REGEX, 'Некорректный UUID штрихкода'),
});

export const addProductBarcodeBodySchema = z.object({
  barcode: z
    .string()
    .trim()
    .regex(BARCODE_REGEX, 'Штрихкод должен содержать 3–64 символа (буквы, цифры, -, _, .)'),
  barcodeType: z.enum(BARCODE_TYPES).nullable().optional(),
  isPrimary: z.boolean().optional().default(false),
});
export type AddProductBarcodeBody = z.infer<typeof addProductBarcodeBodySchema>;

export const createOperationalProductBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите название товара').max(255),
    description: optionalTrimmedText(4000),
    categoryId: z.string().regex(UUID_REGEX, 'Некорректный UUID категории').nullable().optional(),
    brandId: z.string().regex(UUID_REGEX, 'Некорректный UUID бренда').nullable().optional(),
    productKind: z.enum(PRODUCT_KINDS).optional().default('simple'),
    parentProductId: z
      .string()
      .regex(UUID_REGEX, 'Некорректный UUID родительского товара')
      .nullable()
      .optional(),
    variantAttributes: variantAttributesMapSchema,
    sku: optionalTrimmedText(100),
    pluCode: optionalTrimmedText(64),
    primaryBarcode: z
      .string()
      .trim()
      .max(64)
      .refine((v) => v.length === 0 || BARCODE_REGEX.test(v), {
        message: 'Штрихкод должен содержать 3–64 символа (буквы, цифры, -, _, .)',
      })
      .transform((v) => (v.length === 0 ? null : v))
      .nullable()
      .optional(),
    barcodeType: z.enum(BARCODE_TYPES).nullable().optional(),
    unit: z.string().trim().min(1).max(32).optional().default('pcs'),
    weightKg: optionalWeightSchema,
    dimensionsCm: dimensionsCmSchema,
    retailPrice: moneyInputSchema.optional().default('0.00'),
    retailDiscount: moneyInputSchema.optional().default('0.00'),
    priceReason: optionalTrimmedText(300),
    isActive: z.boolean().optional().default(true),
    attributeValues: z.array(productAttributeValueInputSchema).max(200).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.productKind === 'variant' && !data.parentProductId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['parentProductId'],
        message: 'Для модификации (variant) обязательно укажите parentProductId',
      });
    }
    if (data.productKind !== 'variant' && data.parentProductId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['parentProductId'],
        message: 'parentProductId допустим только для товаров с типом variant',
      });
    }
    if (moneyToCents(data.retailDiscount) > moneyToCents(data.retailPrice)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['retailDiscount'],
        message: 'Скидка не может превышать розничную цену',
      });
    }
  });
export type CreateOperationalProductBody = z.infer<typeof createOperationalProductBodySchema>;

export const updateOperationalProductBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Название товара не может быть пустым').max(255).optional(),
    description: optionalTrimmedText(4000),
    categoryId: z.string().regex(UUID_REGEX, 'Некорректный UUID категории').nullable().optional(),
    brandId: z.string().regex(UUID_REGEX, 'Некорректный UUID бренда').nullable().optional(),
    productKind: z.enum(PRODUCT_KINDS).optional(),
    parentProductId: z
      .string()
      .regex(UUID_REGEX, 'Некорректный UUID родительского товара')
      .nullable()
      .optional(),
    variantAttributes: variantAttributesMapSchema,
    sku: optionalTrimmedText(100),
    pluCode: optionalTrimmedText(64),
    unit: z.string().trim().min(1).max(32).optional(),
    weightKg: optionalWeightSchema,
    dimensionsCm: dimensionsCmSchema,
    isActive: z.boolean().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Необходимо передать хотя бы одно поле для обновления',
  });
export type UpdateOperationalProductBody = z.infer<typeof updateOperationalProductBodySchema>;

export const createProductVariantBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите название модификации').max(255),
    variantAttributes: variantAttributesMapSchema,
    sku: optionalTrimmedText(100),
    pluCode: optionalTrimmedText(64),
    primaryBarcode: z
      .string()
      .trim()
      .max(64)
      .refine((v) => v.length === 0 || BARCODE_REGEX.test(v), {
        message: 'Штрихкод должен содержать 3–64 символа (буквы, цифры, -, _, .)',
      })
      .transform((v) => (v.length === 0 ? null : v))
      .nullable()
      .optional(),
    barcodeType: z.enum(BARCODE_TYPES).nullable().optional(),
    unit: z.string().trim().min(1).max(32).optional(),
    weightKg: optionalWeightSchema,
    dimensionsCm: dimensionsCmSchema,
    retailPrice: moneyInputSchema.optional(),
    retailDiscount: moneyInputSchema.optional().default('0.00'),
    priceReason: optionalTrimmedText(300),
    isActive: z.boolean().optional().default(true),
    attributeValues: z.array(productAttributeValueInputSchema).max(200).optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.retailPrice !== undefined &&
      moneyToCents(data.retailDiscount) > moneyToCents(data.retailPrice)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['retailDiscount'],
        message: 'Скидка не может превышать розничную цену',
      });
    }
  });
export type CreateProductVariantBody = z.infer<typeof createProductVariantBodySchema>;

export const updateProductPriceBodySchema = z
  .object({
    priceType: z.enum(MANUAL_PRICE_TYPES).optional().default('retail'),
    price: moneyInputSchema,
    retailDiscount: moneyInputSchema.optional(),
    reason: z.string().trim().min(1, 'Укажите причину изменения цены').max(300),
    effectiveFrom: z
      .string()
      .datetime({ offset: true, message: 'Некорректная дата effectiveFrom (ожидается ISO 8601)' })
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.retailDiscount !== undefined &&
      moneyToCents(data.retailDiscount) > moneyToCents(data.price)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['retailDiscount'],
        message: 'Скидка не может превышать цену',
      });
    }
  });
export type UpdateProductPriceBody = z.infer<typeof updateProductPriceBodySchema>;

// ---------------------------------------------------------------------------
// Response DTOs
// ---------------------------------------------------------------------------

export interface ProductAttributeValueDetail {
  id: string;
  attributeId: string;
  code: string;
  name: string;
  dataType: AttributeDataType;
  unit: string | null;
  isVariantAxis: boolean;
  valueText: string | null;
  valueNumber: string | null;
  valueBoolean: boolean | null;
  updatedAt: string;
}

export interface ProductVariantSummary {
  id: string;
  name: string;
  sku: string | null;
  primaryBarcode: string | null;
  retailPrice: string;
  retailDiscount: string;
  variantAttributes: Record<string, string> | null;
  isActive: boolean;
  updatedAt: string;
}

export interface ProductOperationalPriceHistoryItem {
  id: string;
  priceType: 'retail' | 'storefront' | 'purchase' | 'cost';
  price: string;
  currency: string;
  effectiveFrom: string;
  source: string;
  sourceDocumentType: string | null;
  changedByUserId: string | null;
  changedByName: string | null;
  reason: string | null;
  createdAt: string;
}

export interface ProductOperationalProfile {
  id: string;
  name: string;
  description: string | null;
  sku: string | null;
  externalCode: string | null;
  pluCode: string | null;
  primaryBarcode: string | null;
  unit: string;
  weightKg: string | null;
  dimensionsCm: Record<string, unknown> | null;
  retailPrice: string;
  retailDiscount: string;
  lastPurchasePrice: string | null;
  lastCost: string | null;
  productKind: ProductKind;
  parentProduct: { id: string; name: string; sku: string | null } | null;
  variantAttributes: Record<string, string> | null;
  brand: { id: string; name: string; slug: string } | null;
  category: { id: string; name: string } | null;
  isActive: boolean;
  isDeletedExternally: boolean;
  source: 'cloudshop' | 'erp';
  erpManagedFields: string[];
  isPreCutoverTest: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  variants: ProductVariantSummary[];
  attributeValues: ProductAttributeValueDetail[];
  barcodes: Array<{
    id: string;
    barcode: string;
    barcodeType: string | null;
    isPrimary: boolean;
    source: string;
  }>;
  priceHistory: ProductOperationalPriceHistoryItem[];
  costVisible: boolean;
}

export interface UpdateProductPriceResponse {
  productId: string;
  priceType: ManualPriceType;
  previousRetailPrice: string;
  retailPrice: string;
  retailDiscount: string;
  historyEntry: ProductOperationalPriceHistoryItem;
}

export { ATTRIBUTE_DATA_TYPES, PRODUCT_KINDS };
