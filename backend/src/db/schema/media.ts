import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.ts';
import { products } from './catalog.ts';

export const mediaFiles = pgTable(
  'media_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sha256: char('sha256', { length: 64 }).notNull().unique(),
    storageDriver: text('storage_driver').notNull(),
    bucket: text('bucket'),
    objectKey: text('object_key').notNull().unique(),
    publicUrl: text('public_url'),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    originalFilename: text('original_filename'),
    uploadedByUserId: uuid('uploaded_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_media_files_driver', sql`${table.storageDriver} IN ('local', 's3')`),
    check('chk_media_files_size_positive', sql`${table.sizeBytes} > 0`),
  ],
);

export const productImages = pgTable(
  'product_images',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    mediaFileId: uuid('media_file_id').references(() => mediaFiles.id, {
      onDelete: 'restrict',
    }),
    source: text('source').notNull(),
    sourceUrl: text('source_url'),
    mirrorStatus: text('mirror_status').notNull().default('pending'),
    mirrorAttempts: smallint('mirror_attempts').notNull().default(0),
    mirrorError: text('mirror_error'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull().default(0),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_product_images_source', sql`${table.source} IN ('cloudshop', 'erp')`),
    check(
      'chk_product_images_mirror_status',
      sql`${table.mirrorStatus} IN ('pending', 'synced', 'failed', 'local_only')`,
    ),
    uniqueIndex('uq_product_images_product_source_url')
      .on(table.productId, table.sourceUrl)
      .where(sql`${table.sourceUrl} IS NOT NULL`),
    index('idx_product_images_product_sort').on(table.productId, table.sortOrder),
    index('idx_product_images_mirror_queue')
      .on(table.mirrorStatus, table.lastCheckedAt)
      .where(sql`${table.mirrorStatus} IN ('pending', 'failed')`),
  ],
);

export const documentAttachments = pgTable(
  'document_attachments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    mediaFileId: uuid('media_file_id')
      .notNull()
      .references(() => mediaFiles.id, { onDelete: 'restrict' }),
    attachmentKind: text('attachment_kind'),
    uploadedByUserId: uuid('uploaded_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_document_attachments_entity_type',
      sql`${table.entityType} IN ('purchase_receipt', 'purchase_order', 'sale', 'return', 'stock_adjustment', 'payment', 'supplier', 'online_order')`,
    ),
    check(
      'chk_document_attachments_kind',
      sql`${table.attachmentKind} IS NULL OR ${table.attachmentKind} IN ('invoice_scan', 'contract', 'photo', 'other')`,
    ),
    index('idx_document_attachments_entity').on(table.entityType, table.entityId),
    index('idx_document_attachments_media').on(table.mediaFileId),
  ],
);
