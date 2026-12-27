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

export type CatalogPhotoFilter = 'all' | 'missing' | 'with_photo';

export type CatalogSortBy =
  | 'name'
  | 'retail_price'
  | 'sku'
  | 'external_code'
  | 'updated_at'
  | 'photo_priority';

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

/* -------------------------------------------------------------------------- */
/* Stage 2A.3 — Read-Only Inventory, Movements & Discrepancies DTOs           */
/* -------------------------------------------------------------------------- */

export type InventoryStockStateFilter =
  | 'all'
  | 'in_stock'
  | 'zero'
  | 'negative'
  | 'unknown'
  | 'mismatch';

export type InventoryBalanceSortBy =
  | 'name'
  | 'physical_qty'
  | 'ledger_qty'
  | 'diff_qty'
  | 'updated_at';

export type StockMovementType =
  | 'purchase_receipt'
  | 'sale'
  | 'customer_return'
  | 'supplier_return'
  | 'write_off'
  | 'adjustment'
  | 'inventory_count_diff'
  | 'transfer_out'
  | 'transfer_in';

export type MovementDirectionFilter = 'all' | 'in' | 'out';

export type InventoryMovementSortBy = 'occurred_at' | 'qty_delta' | 'product_name';

export type InventoryDiscrepancyStream =
  | 'reservation_conflict'
  | 'ledger_reconciliation'
  | 'inventory_audit';

export type InventoryDiscrepancySeverity = 'critical' | 'warning' | 'info';

export type InventoryDiscrepancyStatus = 'open' | 'in_review' | 'resolved' | 'ignored';

export type InventoryDiscrepancySortBy = 'detected_at' | 'deficit_abs' | 'product_name' | 'status';

export interface InventoryWarehouseOption {
  id: string;
  code: string;
  name: string;
  address: string | null;
  isDefault: boolean;
  isActive: boolean;
  source: string;
  externalId: string | null;
  balancesCount: number;
  physicalQtyTotal: string | null;
  ledgerQtyTotal: string | null;
  unknownStockCount: number;
  negativeStockCount: number;
  mismatchCount: number;
}

export interface InventorySnapshotSummary {
  id: string;
  snapshotType: 'initial_cloudshop' | 'periodic_checkpoint' | 'transition_cutover';
  status: 'in_progress' | 'completed' | 'completed_with_errors' | 'cancelled';
  source: 'cloudshop' | 'erp';
  startedAt: string;
  completedAt: string | null;
  sourcePaginationCompleted: boolean;
  isComplete: boolean;
  isActiveBaseline: boolean;
  expectedItemsCount: number | null;
  processedItemsCount: number;
  validItemsCount: number;
  unknownStockItemsCount: number;
  missingItemsCount: number;
  errorItemsCount: number;
  note: string | null;
  warehouses: Array<{ id: string; name: string }>;
}

export interface InventorySummaryResponse {
  warehouses: InventoryWarehouseOption[];
  totals: {
    balancesCount: number;
    inStockCount: number;
    zeroStockCount: number;
    negativeStockCount: number;
    unknownStockCount: number;
    mismatchCount: number;
    physicalQtyTotal: string | null;
    ledgerQtyTotal: string | null;
    reservedQtyTotal: string | null;
    pendingExternalOutflowQtyTotal: string | null;
    movementsCount: number;
    openDiscrepanciesCount: number;
    openChainGapsCount: number;
    openBalanceMismatchesCount: number;
  };
  activeBaseline: InventorySnapshotSummary | null;
  snapshots: InventorySnapshotSummary[];
  lastReconciliationAt: string | null;
  movementTypeCounts: Array<{
    movementType: StockMovementType;
    count: number;
  }>;
  discrepancyCauseCounts: Array<{
    probableCause: string;
    openCount: number;
    totalCount: number;
  }>;
}

export interface InventoryBalanceListItem {
  id: string;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  sku: string | null;
  externalCode: string | null;
  primaryBarcode: string | null;
  unit: string;
  productIsActive: boolean;
  productIsDeletedExternally: boolean;
  physicalQty: string | null;
  ledgerQty: string | null;
  diffQty: string | null;
  reservedQty: string;
  pendingExternalOutflowQty: string;
  isStockUnknown: boolean;
  externalSyncStatus: 'ok' | 'missing_in_payload' | 'invalid_payload' | 'stale' | 'unknown';
  externalSyncNote: string | null;
  externalSyncedAt: string | null;
  updatedAt: string;
  openDiscrepanciesCount: number;
  availableQty?: string | null;
  fifoOpenQty?: string | null;
  fifoTotalValue?: string | null;
  openNegativeQueueQty?: string | null;
}

export interface InventoryBalancesListResponse {
  items: InventoryBalanceListItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    q: string | null;
    warehouseId: string | null;
    productId?: string | null;
    stockState: InventoryStockStateFilter;
    onlyWithDiscrepancies: boolean;
    sortBy: InventoryBalanceSortBy;
    sortDir: SortDirection;
  };
}

export interface InventoryMovementItem {
  id: string;
  occurredAt: string;
  receivedAt: string;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productExternalCode: string | null;
  productUnit: string;
  movementType: StockMovementType;
  direction: 'in' | 'out';
  qtyDelta: string;
  unitPrice: string | null;
  unitCost: string | null;
  costSource: string | null;
  documentType: string;
  documentId: string;
  documentNumber: string | null;
  documentDate: string | null;
  documentStatus: string | null;
  source: string;
  externalId: string | null;
  externalKeyKind: string | null;
  externalQtyBefore: string | null;
  externalQtyAfter: string | null;
}

export interface InventoryMovementsListResponse {
  items: InventoryMovementItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    q: string | null;
    warehouseId: string | null;
    productId: string | null;
    movementType: StockMovementType | null;
    direction: MovementDirectionFilter;
    dateFrom: string | null;
    dateTo: string | null;
    sortBy: InventoryMovementSortBy;
    sortDir: SortDirection;
  };
  costVisible: boolean;
}

export interface InventoryDiscrepancyRelatedMovement {
  id: string;
  occurredAt: string;
  movementType: StockMovementType;
  qtyDelta: string;
  externalQtyBefore: string | null;
  externalQtyAfter: string | null;
  source: string;
  externalId: string | null;
  documentType: string;
  documentId: string;
  documentNumber: string | null;
}

export interface InventoryDiscrepancyItem {
  id: string;
  stream: InventoryDiscrepancyStream;
  severity: InventoryDiscrepancySeverity;
  status: InventoryDiscrepancyStatus;
  probableCause: string | null;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productExternalCode: string | null;
  productUnit: string;
  productIsActive: boolean;
  productIsDeletedExternally: boolean;
  expectedQty: string;
  actualQty: string;
  deficitQty: string;
  detectedAt: string;
  resolvedAt: string | null;
  resolutionNote: string | null;
  relatedMovement: InventoryDiscrepancyRelatedMovement | null;
  relatedOrderId: string | null;
  relatedReservationId: string | null;
}

export interface InventoryDiscrepanciesListResponse {
  items: InventoryDiscrepancyItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    q: string | null;
    warehouseId: string | null;
    productId: string | null;
    status: InventoryDiscrepancyStatus | 'all';
    stream: InventoryDiscrepancyStream | 'all';
    severity: InventoryDiscrepancySeverity | 'all';
    probableCause: string | null;
    sortBy: InventoryDiscrepancySortBy;
    sortDir: SortDirection;
  };
}

export interface InventoryBalanceDetailResponse {
  id: string;
  warehouse: {
    id: string;
    code: string;
    name: string;
    source: string;
    externalId: string | null;
  };
  product: {
    id: string;
    name: string;
    sku: string | null;
    externalCode: string | null;
    pluCode: string | null;
    primaryBarcode: string | null;
    unit: string;
    categoryName: string | null;
    isActive: boolean;
    isDeletedExternally: boolean;
  };
  physicalQty: string | null;
  ledgerQty: string | null;
  diffQty: string | null;
  reservedQty: string;
  pendingExternalOutflowQty: string;
  isStockUnknown: boolean;
  externalSyncStatus: 'ok' | 'missing_in_payload' | 'invalid_payload' | 'stale' | 'unknown';
  externalSyncNote: string | null;
  externalSyncedAt: string | null;
  updatedAt: string;
  baselineItem: {
    snapshotId: string;
    snapshotType: 'initial_cloudshop' | 'periodic_checkpoint' | 'transition_cutover';
    snapshotSource: 'cloudshop' | 'erp';
    snapshotCompletedAt: string | null;
    captureStatus:
      | 'ok'
      | 'stock_unknown'
      | 'missing_warehouse_in_payload'
      | 'missing_product_in_payload'
      | 'invalid_payload';
    qty: string | null;
    unitCost: string | null;
    note: string | null;
  } | null;
  postBaselineSummary: {
    movementsCount: number;
    netQtyDelta: string | null;
    firstOccurredAt: string | null;
    lastOccurredAt: string | null;
  };
  recentMovements: InventoryMovementItem[];
  movementsTotal: number;
  discrepancies: InventoryDiscrepancyItem[];
  discrepanciesTotal: number;
  costVisible: boolean;
}

/* -------------------------------------------------------------------------- */
/* Stage 2A.4 — Read-Only Documents Registry & Operation Cards                */
/* -------------------------------------------------------------------------- */

export const SUPPORTED_DOCUMENT_TYPES = [
  'sale',
  'purchase_receipt',
  'purchase_order',
  'return',
  'stock_adjustment',
  'stock_transfer',
  'inventory_count',
] as const;

export type DocumentType = (typeof SUPPORTED_DOCUMENT_TYPES)[number];

export type DocumentStatus =
  | 'draft'
  | 'pending_review'
  | 'posted'
  | 'cancelled'
  | 'open'
  | 'partial'
  | 'completed'
  | 'closed_short';

export type DocumentSortBy = 'doc_date' | 'doc_number' | 'total_amount';

export type DocumentScope = 'all' | 'sales' | 'purchases';

export interface DocumentTypeSummaryItem {
  docType: DocumentType;
  count: number;
  totalAmount: string | null;
  minDate: string | null;
  maxDate: string | null;
}

export interface DocumentsSummaryResponse {
  totalCount: number;
  allowedDocTypes: DocumentType[];
  byType: DocumentTypeSummaryItem[];
  statuses: Array<{
    status: DocumentStatus;
    count: number;
  }>;
  warehouses: Array<{
    id: string;
    name: string;
  }>;
  costVisible: boolean;
}

export interface DocumentRegistryListItem {
  docType: DocumentType;
  docId: string;
  docNumber: string;
  docDate: string;
  status: DocumentStatus;
  warehouseId: string | null;
  warehouseName: string | null;
  counterpartyType: 'customer' | 'supplier' | null;
  counterpartyId: string | null;
  counterpartyName: string | null;
  totalAmount: string | null;
  source: 'cloudshop' | 'erp';
  subtype: string | null;
  paymentMethodSummary: string | null;
  costCompleteness: 'full' | 'partial' | 'missing' | null;
  itemsCount: number;
}

export interface DocumentsListResponse {
  items: DocumentRegistryListItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    q: string | null;
    scope: DocumentScope;
    docType: DocumentType | 'all';
    status: DocumentStatus | 'all';
    warehouseId: string | null;
    productId?: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    sortBy: DocumentSortBy;
    sortDir: SortDirection;
  };
  allowedDocTypes: DocumentType[];
  costVisible: boolean;
}

export interface DocumentDetailItemLine {
  id: string;
  productId: string | null;
  productName: string;
  sku: string | null;
  externalCode: string | null;
  unit: string | null;
  productIsActive: boolean | null;
  qty: string;
  unitPrice: string | null;
  discountAmount: string | null;
  allocatedExtraCost: string | null;
  lineTotal: string | null;
  unitCost: string | null;
  costSource: string | null;
  supplierSku: string | null;
  itemCondition: string | null;
  restockDecision: string | null;
  note: string | null;
}

export interface DocumentDetailMovement {
  id: string;
  occurredAt: string;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  productUnit: string;
  balanceId: string | null;
  movementType: StockMovementType;
  direction: 'in' | 'out';
  qtyDelta: string;
  unitPrice: string | null;
  unitCost: string | null;
  costSource: string | null;
  externalQtyBefore: string | null;
  externalQtyAfter: string | null;
}

export interface DocumentDetailDiscrepancy {
  id: string;
  productId: string;
  productName: string;
  balanceId: string | null;
  stream: InventoryDiscrepancyStream;
  severity: InventoryDiscrepancySeverity;
  status: InventoryDiscrepancyStatus;
  probableCause: string | null;
  expectedQty: string;
  actualQty: string;
  deficitQty: string;
  detectedAt: string;
}

export interface DocumentDetailResponse {
  docType: DocumentType;
  docId: string;
  docNumber: string;
  docDate: string;
  postedAt: string | null;
  status: DocumentStatus;
  source: 'cloudshop' | 'erp';
  warehouse: {
    id: string;
    code: string;
    name: string;
  } | null;
  counterparty: {
    type: 'customer' | 'supplier';
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    inn: string | null;
  } | null;
  amounts: {
    subtotalAmount: string | null;
    discountAmount: string | null;
    extraCostsAmount: string | null;
    totalAmount: string | null;
    totalCost: string | null;
    grossMargin: string | null;
  };
  details: {
    channel: 'retail_pos' | 'online_store' | null;
    paymentMethodSummary: string | null;
    costCompleteness: 'full' | 'partial' | 'missing' | null;
    externalFinancialStatus: string | null;
    externalReflectionStatus: string | null;
    returnType: 'customer_return' | 'supplier_return' | null;
    reasonCode: string | null;
    reasonNote: string | null;
    adjustmentKind: string | null;
    note: string | null;
    linkedDocument: {
      docType: DocumentType;
      docId: string;
      docNumber: string | null;
    } | null;
  };
  items: DocumentDetailItemLine[];
  movements: DocumentDetailMovement[];
  discrepancies: DocumentDetailDiscrepancy[];
  limitations: string[];
  costVisible: boolean;
  movementsVisible: boolean;
  customerContactsVisible: boolean;
}

/* -------------------------------------------------------------------------- */
/* Stage 2A.5 — Read-Only Counterparties (Customers & Suppliers) DTOs         */
/* -------------------------------------------------------------------------- */

export type CustomerStatusFilter = 'all' | 'active' | 'archived' | 'merged' | 'inactive';
export type CustomerActivityFilter = 'all' | 'with_sales' | 'without_sales';
export type CustomerContactFilter = 'all' | 'with_contacts' | 'missing_contacts';
export type CustomerSortBy = 'full_name' | 'sales_count' | 'sales_total' | 'last_sale_at' | 'updated_at';

export interface CustomersSummaryResponse {
  totalCustomers: number;
  activeCustomers: number;
  archivedCustomers: number;
  mergedCustomers: number;
  inactiveCustomers: number;
  withPhoneCount: number;
  withEmailCount: number;
  withSalesCount: number;
  withoutSalesCount: number;
  linkedSalesCount: number;
  anonymousSalesCount: number;
  totalSalesCount: number;
  contactsVisible: boolean;
}

export interface CustomerListItem {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  discountPercent: string | null;
  bonusBalance: string;
  isActive: boolean;
  archivedAt: string | null;
  mergedIntoCustomerId: string | null;
  version: number;
  source: string;
  externalIds: string[];
  salesCount: number;
  returnsCount: number;
  salesTotal: string | null;
  lastSaleAt: string | null;
  updatedAt: string;
}

export interface CustomersListResponse {
  items: CustomerListItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    q: string | null;
    status: CustomerStatusFilter;
    activity: CustomerActivityFilter;
    contacts: CustomerContactFilter;
    sortBy: CustomerSortBy;
    sortDir: SortDirection;
  };
  contactsVisible: boolean;
}

export interface CustomerExternalLinkItem {
  source: string;
  externalId: string;
  externalUuid: string | null;
}

export interface CustomerOperationHistoryItem {
  docType: 'sale' | 'return';
  docId: string;
  docNumber: string;
  docDate: string;
  status: DocumentStatus;
  warehouseName: string | null;
  totalAmount: string;
  paymentMethodSummary: string | null;
  itemsCount: number;
}

export interface CustomerPurchasedProductItem {
  productId: string;
  productName: string;
  sku: string | null;
  unit: string;
  productIsActive: boolean;
  purchasesCount: number;
  totalQty: string;
  totalAmount: string;
  lastPurchasedAt: string;
}

export interface CustomerDetailResponse {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  gender: 'male' | 'female' | 'other' | null;
  birthday: string | null;
  discountPercent: string | null;
  bonusBalance: string;
  customerGroupCode: string | null;
  notes: string | null;
  isActive: boolean;
  archivedAt: string | null;
  mergedIntoCustomerId: string | null;
  mergedIntoCustomerName: string | null;
  mergedFromCount: number;
  version: number;
  erpManagedFields: string[];
  source: string;
  createdAt: string;
  updatedAt: string;
  externalLinks: CustomerExternalLinkItem[];
  stats: {
    salesCount: number;
    returnsCount: number;
    salesTotal: string | null;
    averageCheck: string | null;
    firstSaleAt: string | null;
    lastSaleAt: string | null;
  };
  operations: CustomerOperationHistoryItem[];
  operationsTotal: number;
  purchasedProducts: CustomerPurchasedProductItem[];
  limitations: string[];
  contactsVisible: boolean;
  salesHistoryVisible: boolean;
}

export type SupplierStatusFilter = 'all' | 'active' | 'inactive';
export type SupplierOriginFilter = 'all' | 'identified' | 'generic_source';
export type SupplierSortBy = 'name' | 'receipts_count' | 'receipts_total' | 'last_receipt_at' | 'updated_at';

export interface SuppliersSummaryResponse {
  totalSuppliers: number;
  activeSuppliers: number;
  inactiveSuppliers: number;
  genericSourceSuppliersCount: number;
  withReceiptsCount: number;
  totalReceiptsCount: number;
  genericSupplierReceiptsCount: number;
  identifiedSupplierReceiptsCount: number;
  totalSupplierReturnsCount: number;
  costVisible: boolean;
}

export interface SupplierListItem {
  id: string;
  name: string;
  inn: string | null;
  kpp: string | null;
  phone: string | null;
  email: string | null;
  isActive: boolean;
  source: string;
  externalId: string | null;
  isGenericSourceSupplier: boolean;
  receiptsCount: number;
  returnsCount: number;
  receiptsTotal: string | null;
  lastReceiptAt: string | null;
  updatedAt: string;
}

export interface SuppliersListResponse {
  items: SupplierListItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    q: string | null;
    status: SupplierStatusFilter;
    origin: SupplierOriginFilter;
    sortBy: SupplierSortBy;
    sortDir: SortDirection;
  };
  costVisible: boolean;
}

export interface SupplierOperationHistoryItem {
  docType: 'purchase_receipt' | 'return';
  docId: string;
  docNumber: string;
  docDate: string;
  status: DocumentStatus;
  warehouseName: string | null;
  totalAmount: string | null;
  itemsCount: number;
}

export interface SupplierDetailResponse {
  id: string;
  name: string;
  inn: string | null;
  kpp: string | null;
  phone: string | null;
  email: string | null;
  contacts: Record<string, unknown> | null;
  notes: string | null;
  isActive: boolean;
  source: string;
  externalId: string | null;
  isGenericSourceSupplier: boolean;
  createdAt: string;
  updatedAt: string;
  stats: {
    receiptsCount: number;
    returnsCount: number;
    receiptsTotal: string | null;
    firstReceiptAt: string | null;
    lastReceiptAt: string | null;
  };
  operations: SupplierOperationHistoryItem[];
  operationsTotal: number;
  limitations: string[];
  costVisible: boolean;
}

/* -------------------------------------------------------------------------- */
/* Stage 2A.5 — Read-Only Integrations & Data Quality Monitoring DTOs         */
/* -------------------------------------------------------------------------- */

export type SyncRunStatus = 'running' | 'completed' | 'partial_error' | 'failed';
export type ImportProcessingStatus = 'processed' | 'warning' | 'failed' | 'skipped_unchanged';
export type BackgroundJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'dead_letter';

export interface IntegrationCursorItem {
  streamName: string;
  category: 'ingest' | 'normalize';
  lastSyncedAt: string | null;
  historyBackfillUntil: string | null;
  paginationCompleted: boolean | null;
  normalizerVersion: string | null;
  recordsFetched: number | null;
  recordsInserted: number | null;
  recordsUnchanged: number | null;
  recordsFailed: number | null;
  totalProcessed: number | null;
  totalWarnings: number | null;
  totalFailed: number | null;
  totalSkipped: number | null;
  updatedAt: string;
}

export interface IntegrationImportStatusBreakdown {
  status: ImportProcessingStatus;
  count: number;
}

export interface IntegrationImportWarningGroup {
  entityType: string;
  errorCode: string | null;
  count: number;
}

export interface IntegrationFailedImportSummary {
  id: string;
  entityType: string;
  externalId: string;
  errorCode: string | null;
  errorMessage: string | null;
  processedAt: string;
}

export interface IntegrationOverviewResponse {
  generatedAt: string;
  connection: {
    integration: 'cloudshop';
    status: CloudShopOverviewStatus;
    label: string;
    accountingMode: string;
    readOnly: true;
    tokenConfigured: boolean;
    syncEnabled: boolean;
    mirrorImagesEnabled: boolean;
    warehouseAllowlistCount: number;
    systemCustomerIdsCount: number;
    stockFreshnessThresholdMinutes: number | null;
  };
  historicalLoad: {
    rawRecordsTotal: number;
    rawByEntityType: Array<{ entityType: string; count: number }>;
    syncRunsTotal: number;
    syncRunsCompleted: number;
    syncRunsPartialError: number;
    syncRunsFailed: number;
    syncRunsRunning: number;
    lastSyncRunAt: string | null;
    ingestCursorsCompleted: number;
    ingestCursorsTotal: number;
  };
  normalization: {
    importResultsTotal: number;
    byStatus: IntegrationImportStatusBreakdown[];
    processedCount: number;
    warningCount: number;
    skippedUnchangedCount: number;
    failedCount: number;
    normalizeCursorsTotal: number;
    lastNormalizedAt: string | null;
    warningGroups: IntegrationImportWarningGroup[];
    failedItems: IntegrationFailedImportSummary[];
  };
  cursors: IntegrationCursorItem[];
  workerAndJobs: {
    mode: WorkerOverviewMode;
    embeddedWorkerEnabled: boolean;
    activeWorkers: number;
    workers: WorkerHeartbeatInfo[];
    queue: {
      pending: number;
      running: number;
      completed: number;
      failed: number;
      deadLetter: number;
      total: number;
    };
    byJobType: Array<{
      jobType: string;
      status: BackgroundJobStatus;
      count: number;
      lastFinishedAt: string | null;
    }>;
  };
  mediaAndImages: {
    storageDriver: 'local' | 's3';
    mirrorImagesEnabled: boolean;
    mediaFilesCount: number;
    productImagesTotal: number;
    byMirrorStatus: Array<{
      status: 'pending' | 'synced' | 'failed' | 'local_only';
      count: number;
    }>;
  };
  inventoryDiscrepanciesSeparation: {
    openTotal: number;
    openChainGaps: number;
    openBalanceMismatches: number;
    lastReconciliationAt: string | null;
  };
  dataQualityLimitations: Array<{
    code: string;
    title: string;
    severity: 'info' | 'warning';
    description: string;
    countLabel: string | null;
  }>;
}

export interface IntegrationSyncRunItem {
  id: string;
  integration: string;
  syncType: string;
  status: SyncRunStatus;
  periodStart: string | null;
  periodEnd: string | null;
  recordsFetched: number;
  recordsUpserted: number;
  recordsFailed: number;
  errorSummary: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface IntegrationSyncRunsListResponse {
  items: IntegrationSyncRunItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    status: SyncRunStatus | 'all';
    syncType: string | null;
  };
  availableSyncTypes: string[];
}

export interface IntegrationImportResultItem {
  id: string;
  rawRecordId: string;
  syncRunId: string | null;
  entityType: string;
  externalId: string;
  targetEntityType: string | null;
  targetEntityId: string | null;
  processingStatus: ImportProcessingStatus;
  errorCode: string | null;
  errorMessage: string | null;
  warnings: unknown;
  processedAt: string;
}

export interface IntegrationImportResultsListResponse {
  items: IntegrationImportResultItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    q: string | null;
    status: ImportProcessingStatus | 'all';
    entityType: string | null;
  };
  availableEntityTypes: string[];
}

export interface IntegrationJobsListResponse {
  items: BackgroundJobItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  applied: {
    status: BackgroundJobStatus | 'all';
    jobType: string | null;
  };
  availableJobTypes: string[];
}



