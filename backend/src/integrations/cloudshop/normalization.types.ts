import type { CloudShopRawEntityType } from './raw-ingestion.types.ts';

export const CLOUDSHOP_NORMALIZER_VERSION = '1.4.0';

export type CloudShopImportProcessingStatus =
  | 'processed'
  | 'skipped_unchanged'
  | 'warning'
  | 'failed';

export type CloudShopNormalizationStreamName =
  | 'normalize_stores'
  | 'normalize_categories'
  | 'normalize_products'
  | 'normalize_products_deleted'
  | 'normalize_customers'
  | 'normalize_stocks'
  | 'normalize_purchases'
  | 'normalize_sales'
  | 'normalize_return_sales'
  | 'normalize_return_purchases'
  | 'normalize_stock_changes';

export type PaymentMethodSummary = 'cash' | 'card' | 'sbp' | 'mixed' | 'unknown';
export type MappedPaymentMethod = 'cash' | 'card' | 'sbp';

export interface NormalizationWarning {
  code: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface RawRecordRow {
  id: string;
  source: string;
  entityType: CloudShopRawEntityType;
  externalId: string;
  payloadHash: string;
  rawPayload: Record<string, unknown>;
  externalUpdatedAt: Date | null;
  syncRunId: string;
  receivedAt: Date;
  receivedAtIso?: string;
}

export interface NormalizationKeysetCursor {
  receivedAtIso: string;
  rawRecordId: string;
}

export interface NormalizationCursorMeta {
  normalizerVersion: string;
  lastProcessedReceivedAtIso?: string | null;
  lastProcessedRawId?: string | null;
  lastRunAtIso?: string | null;
  lastReconcileSyncRunId?: string | null;
  totalProcessed?: number;
  totalSkipped?: number;
  totalWarnings?: number;
  totalFailed?: number;
  [key: string]: unknown;
}

export interface CloudShopNormalizationSettings {
  warehouseAllowlist: string[];
  systemCustomerIds: string[];
  paymentAccountMap: Record<string, MappedPaymentMethod>;
  defaultCurrency: string;
  accountTimezoneOffsetSeconds: number;
}

export interface ImportResultWriteInput {
  rawRecordId: string;
  syncRunId: string;
  targetEntityType?: string | null;
  targetEntityId?: string | null;
  processingStatus: CloudShopImportProcessingStatus;
  errorCode?: string | null;
  errorMessage?: string | null;
  warnings?: NormalizationWarning[] | null;
}

export interface NormalizationBatchCounters {
  scanned: number;
  processed: number;
  skippedUnchanged: number;
  warnings: number;
  failed: number;
}

export interface NormalizationStreamRunResult extends NormalizationBatchCounters {
  streamName: CloudShopNormalizationStreamName;
  entityType: CloudShopRawEntityType;
  skippedLocked?: boolean;
  hasMore: boolean;
  reconcileSyncRunId?: string | null;
  cursor: NormalizationKeysetCursor | null;
}

export interface MasterDataNormalizationResult {
  stores: NormalizationStreamRunResult;
  categories: NormalizationStreamRunResult;
  products: NormalizationStreamRunResult;
  productsDeleted: NormalizationStreamRunResult;
  customers: NormalizationStreamRunResult;
  hasMore: boolean;
}

export interface StockSnapshotBuildResult {
  snapshotId: string;
  snapshotType: 'initial_cloudshop' | 'periodic_checkpoint' | 'transition_cutover';
  status: 'completed' | 'completed_with_errors' | 'cancelled';
  isComplete: boolean;
  isActiveBaseline: boolean;
  sourcePaginationCompleted: boolean;
  warehousesCount: number;
  processedItemsCount: number;
  validItemsCount: number;
  unknownStockItemsCount: number;
  missingItemsCount: number;
  errorItemsCount: number;
  skippedLocked?: boolean;
}

export interface DocumentsNormalizationResult {
  purchases: NormalizationStreamRunResult;
  sales: NormalizationStreamRunResult;
  returnSales: NormalizationStreamRunResult;
  returnPurchases: NormalizationStreamRunResult;
  stockChanges: NormalizationStreamRunResult;
  hasMore: boolean;
}

export interface LedgerReconciliationResult {
  checkedPairs: number;
  ledgerBalancesUpdated: number;
  chainDiscrepanciesCreated: number;
  balanceDiscrepanciesCreated: number;
  discrepanciesResolved: number;
  skippedLocked?: boolean;
}

export interface ReprocessFailedResult extends NormalizationBatchCounters {
  reconcileSyncRunId: string;
  entityType?: CloudShopRawEntityType | null;
  errorCode?: string | null;
  hasMore: boolean;
  skippedLocked?: boolean;
}
