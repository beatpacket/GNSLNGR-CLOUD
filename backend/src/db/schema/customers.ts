import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { cloudshopRawRecords } from './sync.ts';

export const customers = pgTable(
  'customers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    fullName: text('full_name').notNull(),
    phoneNormalized: text('phone_normalized'),
    email: text('email'),
    gender: text('gender'),
    birthday: date('birthday'),
    personalDiscountPct: numeric('personal_discount_pct', { precision: 5, scale: 2 }),
    loyaltyBonusBalance: numeric('loyalty_bonus_balance', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),
    customerGroupCode: text('customer_group_code'),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    mergedIntoCustomerId: uuid('merged_into_customer_id').references(
      (): AnyPgColumn => customers.id,
    ),
    source: text('source').notNull(),
    lastRawRecordId: uuid('last_raw_record_id').references(() => cloudshopRawRecords.id),
    isPreCutoverTest: boolean('is_pre_cutover_test').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    erpManagedFields: text('erp_managed_fields').array().notNull().default(sql`ARRAY[]::text[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_customers_gender',
      sql`${table.gender} IS NULL OR ${table.gender} IN ('male', 'female', 'other')`,
    ),
    check('chk_customers_source', sql`${table.source} IN ('cloudshop', 'erp', 'storefront')`),
    check(
      'chk_customers_pre_cutover_erp_only',
      sql`NOT ${table.isPreCutoverTest} OR ${table.source} = 'erp'`,
    ),
    check(
      'chk_customers_personal_discount_pct',
      sql`${table.personalDiscountPct} IS NULL OR (${table.personalDiscountPct} >= 0 AND ${table.personalDiscountPct} <= 100)`,
    ),
    check('chk_customers_version_pos', sql`${table.version} >= 1`),
    index('idx_customers_phone_normalized')
      .on(table.phoneNormalized)
      .where(sql`${table.phoneNormalized} IS NOT NULL`),
    index('idx_customers_email_lower')
      .on(sql`lower(${table.email})`)
      .where(sql`${table.email} IS NOT NULL`),
    index('idx_customers_full_name_trgm').using('gin', sql`${table.fullName} gin_trgm_ops`),
    index('idx_customers_is_active').on(table.isActive),
    index('idx_customers_pre_cutover_test')
      .on(table.id)
      .where(sql`${table.source} = 'erp' AND ${table.isPreCutoverTest} = TRUE`),
  ],
);

export const customerExternalLinks = pgTable(
  'customer_external_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    externalId: text('external_id').notNull(),
    externalUuid: text('external_uuid'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_customer_external_links_source_ext').on(table.source, table.externalId),
    index('idx_customer_external_links_customer_source').on(table.customerId, table.source),
  ],
);
