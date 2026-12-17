export type CloudShopRawEntityType =
  | 'store'
  | 'category'
  | 'product'
  | 'product_deleted'
  | 'sale'
  | 'purchase'
  | 'return_sale'
  | 'return_purchase'
  | 'stock_change'
  | 'customer';

export type CloudShopSyncType =
  | 'initial_catalog'
  | 'products_incremental'
  | 'products_deleted'
  | 'sales_history'
  | 'sales_incremental'
  | 'purchases'
  | 'returns'
  | 'changes'
  | 'customers'
  | 'reconcile';

export type CloudShopSyncRunStatus = 'running' | 'completed' | 'partial_error' | 'failed';

export type CloudShopStreamName =
  | 'company_meta'
  | 'product_tags'
  | 'stores'
  | 'categories'
  | 'products_full'
  | 'products_updated'
  | 'products_deleted'
  | 'customers'
  | 'documents_sales'
  | 'documents_return_sales'
  | 'documents_return_purchases'
  | 'documents_purchases'
  | 'documents_changes';

export type CloudShopDocumentStreamName =
  | 'documents_sales'
  | 'documents_return_sales'
  | 'documents_return_purchases'
  | 'documents_purchases'
  | 'documents_changes';

export interface CloudShopCompanyServiceMeta {
  companyId: string;
  name?: string | null;
  timezoneOffsetSeconds: number;
  plan?: string | null;
  country?: string | null;
  currencyCode?: string | null;
  currencySymbol?: string | null;
  invitedUnix?: number | null;
  invitedAtIso?: string | null;
  payloadHash: string;
  fetchedAt: string;
}

export interface CloudShopStatisticServiceMeta {
  catalog?: number | null;
  stores?: number | null;
  registers?: number | null;
  clients?: number | null;
  suppliers?: number | null;
  staff?: number | null;
  ecommerce?: boolean | null;
  payloadHash: string;
  fetchedAt: string;
}

export interface CloudShopTagsServiceMeta {
  tagsCount: number;
  tagsHash: string;
  fetchedAt: string;
}

export interface CloudShopPointFetchStats {
  candidates: number;
  fetched: number;
  insertedVersions: number;
  unchanged: number;
  notFound: number;
  failed: number;
}

/**
 * Strictly operational metadata stored in `sync_cursors.cursor_meta`.
 * Must NEVER store full raw entity payloads or customer/owner PII.
 */
export interface CloudShopCursorMeta {
  lastSyncRunId?: string;
  activeSyncRunId?: string;
  paginationCompleted?: boolean;
  pagesFetched?: number;
  lastPageSize?: number;
  inProgressOffset?: number | null;
  inProgressRunStartedAtIso?: string | null;
  httpRequestsCount?: number;
  recordsFetched?: number;
  recordsInserted?: number;
  recordsUnchanged?: number;
  recordsFailed?: number;
  pointFetch?: CloudShopPointFetchStats;
  backfillCompleted?: boolean;
  backfillTargetStartIso?: string | null;
  inProgressDirection?: 'backfill' | 'incremental' | null;
  inProgressWindowStartIso?: string | null;
  inProgressWindowEndIso?: string | null;
  inProgressWindowOffset?: number | null;
  lastCompletedWindowStartIso?: string | null;
  lastCompletedWindowEndIso?: string | null;
  company?: CloudShopCompanyServiceMeta;
  statistic?: CloudShopStatisticServiceMeta;
  tags?: CloudShopTagsServiceMeta;
  [key: string]: unknown;
}

export interface CloudShopRawRecordInsert {
  entityType: CloudShopRawEntityType;
  externalId: string;
  payloadHash: string;
  rawPayload: Record<string, unknown>;
  externalUpdatedAt: Date | null;
  syncRunId: string;
}

export interface RawBatchInsertResult {
  attempted: number;
  inserted: number;
  unchanged: number;
}

export interface CloudShopSyncRunRecord {
  id: string;
  integration: string;
  syncType: CloudShopSyncType;
  status: CloudShopSyncRunStatus;
  periodStart: Date | null;
  periodEnd: Date | null;
  recordsFetched: number;
  recordsUpserted: number;
  recordsFailed: number;
  errorSummary: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export interface CloudShopSyncCursorRecord {
  id: string;
  integration: string;
  streamName: string;
  lastSyncedAt: Date | null;
  historyBackfillUntil: Date | null;
  cursorMeta: CloudShopCursorMeta | null;
  updatedAt: Date;
}

export interface RawIngestionRunResult {
  syncRunId: string;
  streamName: CloudShopStreamName;
  syncType: CloudShopSyncType;
  status: Exclude<CloudShopSyncRunStatus, 'running'>;
  skippedLocked?: boolean;
  recordsFetched: number;
  recordsInserted: number;
  recordsUnchanged: number;
  recordsFailed: number;
  pagesFetched: number;
  httpRequestsCount: number;
  paginationCompleted: boolean;
  pointFetch?: CloudShopPointFetchStats;
  cursorLastSyncedAt: string | null;
  cursorHistoryBackfillUntil: string | null;
  hasMoreBackfill?: boolean;
  windowsCompleted?: number;
  errorSummary?: string | null;
}

export interface InitialCatalogBootstrapResult {
  companyTimezoneOffsetSeconds: number;
  companyId: string;
  stores: RawIngestionRunResult;
  categories: RawIngestionRunResult;
  tagsCount: number;
  products: RawIngestionRunResult;
  deletedProducts: RawIngestionRunResult;
}
