import type { PermissionCode, RoleCode } from './rbac.ts';

export type ThemeMode = 'light' | 'dark';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  isActive: boolean;
  roles: Array<{ code: RoleCode; name: string }>;
  permissions: PermissionCode[];
  lastLoginAt: string | null;
}

export interface BootstrapStatusResponse {
  requiresSetup: boolean;
}

export interface AuthSessionResponse {
  user: AuthUser;
  accessToken: string;
  expiresAt: string;
}

export interface HealthLiveResponse {
  status: 'ok';
  service: 'gunslinger-erp-api';
  version: string;
  timestamp: string;
  uptimeSeconds: number;
}

export interface HealthReadyResponse {
  status: 'ready' | 'not_ready';
  database: {
    connected: boolean;
    latencyMs: number | null;
  };
  timestamp: string;
}

export interface WorkerHeartbeatInfo {
  workerId: string;
  hostname: string | null;
  status: 'healthy' | 'draining' | 'stopped';
  activeJobsCount: number;
  startedAt: string;
  lastHeartbeatAt: string;
  isOnline: boolean;
}

export interface WorkerHealthResponse {
  status: 'online' | 'offline';
  activeWorkers: number;
  workers: WorkerHeartbeatInfo[];
  queue: {
    pending: number;
    running: number;
    completed: number;
    failed: number;
    deadLetter: number;
  };
  timestamp: string;
}

export type CloudShopOverviewStatus =
  | 'historical_readonly'
  | 'sync_enabled'
  | 'configured_idle'
  | 'not_configured';

export type WorkerOverviewMode = 'online' | 'external_idle' | 'offline';

export interface SystemOverviewResponse {
  version: string;
  environment: string;
  storeTimezone: string;
  accountingMode: string;
  generatedAt: string;
  database: {
    connected: boolean;
    latencyMs: number | null;
    engine: 'PostgreSQL';
  };
  worker: {
    status: 'online' | 'offline';
    mode: WorkerOverviewMode;
    embeddedWorkerEnabled: boolean;
    activeWorkers: number;
    lastWorkerId: string | null;
    lastWorkerStatus: 'healthy' | 'draining' | 'stopped' | null;
    lastHeartbeatAt: string | null;
    queuePending: number;
    queueRunning: number;
    queueCompleted: number;
    queueFailed: number;
  };
  cloudshop: {
    status: CloudShopOverviewStatus;
    label: string;
    mode: string;
    readOnly: true;
    syncEnabled: boolean;
    mirrorImagesEnabled: boolean;
    tokenConfigured: boolean;
    lastSyncAt: string | null;
    lastImportStatus: string | null;
    rawRecordsCount: number;
    syncRunsTotal: number;
    cursorsTotal: number;
    cursorsPending: number;
    importResultsTotal: number;
    importWarningsCount: number;
    importFailedCount: number;
  };
  storage: {
    driver: 'local' | 's3';
    label: string;
    mediaFilesCount: number;
    productImagesTotal: number;
    productImagesPendingMirror: number;
  };
  catalog: {
    productsTotal: number;
    productsActive: number;
    productsArchived: number;
    categoriesCount: number;
    tagsCount: number;
    customersCount: number | null;
    suppliersCount: number | null;
  } | null;
  inventory: {
    warehousesCount: number;
    balancesCount: number;
    physicalQtyTotal: string | null;
    ledgerQtyTotal: string | null;
    unknownStockCount: number;
    negativeStockCount: number;
    movementsCount: number;
    openDiscrepanciesCount: number;
    openChainGapsCount: number;
    openBalanceMismatchesCount: number;
    activeBaseline: {
      id: string;
      snapshotType: string;
      completedAt: string | null;
      validItemsCount: number;
      unknownStockItemsCount: number;
    } | null;
    lastReconciliationAt: string | null;
  } | null;
  documents: {
    totalCount: number;
    salesCount: number;
    purchaseReceiptsCount: number;
    returnsCount: number;
    stockAdjustmentsCount: number;
    earliestDocumentAt: string | null;
    latestDocumentAt: string | null;
    salesCostFullCount: number;
    salesCostPartialCount: number;
    salesCostMissingCount: number;
  } | null;
  counts: {
    users: number;
    roles: number;
    auditLogs: number;
    settings: number;
  };
}

export interface SystemSettingItem {
  key: string;
  value: unknown;
  description: string | null;
  updatedAt: string;
}

export interface EmployeeSummary {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  isActive: boolean;
  roles: Array<{ code: RoleCode; name: string }>;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  actorEmail: string | null;
  actorName: string | null;
  source: string;
  action: string;
  entityType: string;
  entityId: string | null;
  result: string;
  requestId: string | null;
  createdAt: string;
}

export interface BackgroundJobItem {
  id: string;
  jobType: string;
  dedupKey: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'dead_letter';
  priority: number;
  attempts: number;
  maxAttempts: number;
  runAfter: string;
  lockedBy: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  result: unknown;
  createdAt: string;
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export type CatalogStatusFilter = 'active' | 'archived' | 'all';

export type CatalogSortBy =
  | 'name'
  | 'retail_price'
  | 'sku'
  | 'external_code'
  | 'updated_at';

export type SortDirection = 'asc' | 'desc';

export interface CatalogCategoryOption {
  id: string;
  parentId: string | null;
  name: string;
  isActive: boolean;
  sortOrder: number;
  productsTotal: number;
  productsActive: number;
  productsArchived: number;
}

export interface CatalogTagOption {
  id: string;
  name: string;
  source: string;
  productsTotal: number;
}

export interface CatalogFiltersResponse {
  counts: {
    total: number;
    active: number;
    archived: number;
    uncategorized: number;
  };
  categories: CatalogCategoryOption[];
  tags: CatalogTagOption[];
}

export interface CatalogProductListItem {
  id: string;
  name: string;
  sku: string | null;
  externalCode: string | null;
  pluCode: string | null;
  primaryBarcode: string | null;
  categoryId: string | null;
  categoryName: string | null;
  tags: Array<{ id: string; name: string }>;
  unit: string;
  retailPrice: string;
  retailDiscount: string;
  lastPurchasePrice: string | null;
  lastCost: string | null;
  isActive: boolean;
  isDeletedExternally: boolean;
  archivedAt: string | null;
  updatedAt: string;
  primaryImageUrl: string | null;
  imagesCount: number;
}

export interface CatalogProductsListResponse {
  items: CatalogProductListItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    q: string | null;
    status: CatalogStatusFilter;
    categoryId: string | null;
    tagId: string | null;
    sortBy: CatalogSortBy;
    sortDir: SortDirection;
  };
  costVisible: boolean;
}

export interface CatalogProductBarcodeItem {
  id: string;
  barcode: string;
  barcodeType: string | null;
  isPrimary: boolean;
  source: string;
}

export interface CatalogProductExternalLinkItem {
  source: string;
  externalId: string;
  externalUuid: string | null;
}

export interface CatalogProductImageItem {
  id: string;
  source: string;
  sourceUrl: string | null;
  publicUrl: string | null;
  mirrorStatus: 'pending' | 'synced' | 'failed' | 'local_only';
  mirrorError: string | null;
  isPrimary: boolean;
  sortOrder: number;
}

export interface CatalogProductPriceHistoryItem {
  id: string;
  priceType: 'retail' | 'storefront' | 'purchase' | 'cost';
  price: string;
  currency: string;
  effectiveFrom: string;
  source: string;
  sourceDocumentType: string | null;
}

export interface CatalogProductDetailResponse {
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
  isActive: boolean;
  isDeletedExternally: boolean;
  archivedAt: string | null;
  externalUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  source: string;
  externalMeta: Record<string, unknown> | null;
  category: {
    id: string;
    name: string;
    path: string[];
  } | null;
  tags: Array<{ id: string; name: string; source: string }>;
  barcodes: CatalogProductBarcodeItem[];
  externalLinks: CatalogProductExternalLinkItem[];
  images: CatalogProductImageItem[];
  priceHistory: CatalogProductPriceHistoryItem[];
  priceHistoryTotal: number;
  costVisible: boolean;
}
