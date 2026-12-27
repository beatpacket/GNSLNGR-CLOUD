import type {
  AbcClass,
  AnalyticsAssortmentResponse,
  AnalyticsBasketPairsResponse,
  AnalyticsBasketSummaryResponse,
  AnalyticsCalcRunDto,
  AnalyticsExcludedDocumentDto,
  AnalyticsExclusionEntityType,
  AnalyticsExclusionLevel,
  AnalyticsExclusionScope,
  AnalyticsForecastsResponse,
  AnalyticsInventoryEconomicsResponse,
  AnalyticsInventoryHealthResponse,
  AnalyticsMarginResponse,
  AnalyticsMethodologyStatusResponse,
  AnalyticsMetricFamily,
  AnalyticsProductBreakdownResponse,
  AnalyticsRecalculateBody,
  AnalyticsRecalculateResponse,
  AnalyticsRecommendationsResponse,
  AnalyticsReconciliationResponse,
  AnalyticsRfmCustomersResponse,
  AnalyticsRfmSummaryResponse,
  AnalyticsRunStatus,
  AnalyticsSalesSummaryResponse,
  AnalyticsSalesTimeseriesResponse,
  AnalyticsStage2b42RecalculateBody,
  AnalyticsStage2b42RecalculateResponse,
  ApiErrorEnvelope,
  AttributeDataType,
  AuditLogItem,
  AuthSessionResponse,
  AuthUser,
  BackgroundJobItem,
  BackgroundJobStatus,
  BarcodeType,
  BootstrapAdminInput,
  BootstrapStatusResponse,
  BrandItem,
  CatalogCategoryAdminItem,
  CatalogFiltersResponse,
  CatalogProductDetailResponse,
  CatalogProductsListResponse,
  CatalogSortBy,
  CatalogStatusFilter,
  CreateAnalyticsExclusionBody,
  CreateUnmetDemandBody,
  CustomerActivityFilter,
  CustomerContactFilter,
  CustomerDetailResponse,
  CustomerDuplicateCheckResponse,
  CustomerMergePreviewResponse,
  CustomerMergeResultResponse,
  CustomerSortBy,
  CustomersListResponse,
  CustomersSummaryResponse,
  CustomerStatusFilter,
  DemandPattern,
  DemandSegment,
  DocumentDetailResponse,
  DocumentScope,
  DocumentSortBy,
  DocumentsListResponse,
  DocumentsSummaryResponse,
  DocumentStatus,
  DocumentType,
  EmployeeSummary,
  ForecastEntityLevel,
  ForecastModel,
  ForecastModelOverrideBody,
  ForecastModelOverrideResponse,
  ImportProcessingStatus,
  IntegrationImportResultsListResponse,
  IntegrationJobsListResponse,
  IntegrationOverviewResponse,
  IntegrationSyncRunsListResponse,
  InventoryBalanceDetailResponse,
  InventoryBalanceSortBy,
  InventoryBalancesListResponse,
  InventoryDiscrepanciesListResponse,
  InventoryDiscrepancySeverity,
  InventoryDiscrepancySortBy,
  InventoryDiscrepancyStatus,
  InventoryDiscrepancyStream,
  InventoryMovementSortBy,
  InventoryMovementsListResponse,
  InventoryStockStateFilter,
  InventorySummaryResponse,
  LeadTimeScenarioDays,
  LoginInput,
  ManualPriceType,
  MovementDirectionFilter,
  ProductAttributeItem,
  ProductAttributeValueInput,
  ProductKind,
  ProductOperationalProfile,
  ProductStrategicRoleHistoryItemDto,
  RecommendationFeedbackBody,
  RecommendationFeedbackDto,
  RecommendationType,
  RecognizePurchaseReceiptInput,
  RecognizePurchaseReceiptResponseDto,
  RfmSegment,
  SalesTimeBucket,
  SortDirection,
  StockHealthReasonCode,
  StockHealthStatus,
  StockMovementType,
  StrategicRole,
  SupplierDetailResponse,
  SupplierOriginFilter,
  SupplierSortBy,
  SuppliersListResponse,
  SuppliersSummaryResponse,
  SupplierStatusFilter,
  SyncRunStatus,
  SystemOverviewResponse,
  SystemSettingItem,
  UnmetDemandAnalogOutcome,
  UnmetDemandChannel,
  UnmetDemandEntryDto,
  UnmetDemandListResponse,
  ConfirmNeedsReviewInput,
  CreateFfdReferenceEntryInput,
  CreateProductTaxAttributeInput,
  CreateTaxActivityTypeInput,
  CreateTaxPatentInput,
  CreateTaxRegimeAssignmentInput,
  CreateTaxRegimeVersionInput,
  CreateTaxVatProfileInput,
  FfdReferenceEntryDto,
  FfdRegistryKind,
  PreFiscalDecision,
  PreFiscalValidationLogDto,
  PreFiscalValidationResultDto,
  ProductTaxAttributeDto,
  TaxActivityTypeDto,
  TaxClassificationStatus,
  TaxOverviewResponse,
  TaxCalculationRunDto,
  TaxEventDto,
  TaxPeriodDto,
  TaxPeriodType,
  TaxReconciliationDto,
  TaxRegisterDto,
  TaxRegisterEntryDto,
  NpdCounterpartyType,
  NpdIncomeReceiptDto,
  TaxPatentDto,
  TaxpayerProfileDto,
  TaxRegimeAssignmentDto,
  TaxRegimeDto,
  TaxRegimeVersionDto,
  TaxResolutionRequestInput,
  TaxResolutionResultDto,
  TaxVatProfileDto,
  UpdateTaxActivityTypeInput,
  UpdateTaxPatentStatusInput,
  UpsertTaxpayerProfileInput,
  UnmetDemandReasonCode,
  UnmetDemandSummaryResponse,
  UpdateProductPriceResponse,
  UpdateStrategicRoleBody,
  UpdateStrategicRoleResponse,
  CancelWarehouseDocumentInput,
  CashRegisterDto,
  CashShiftDto,
  CashShiftOperationDto,
  CloseCashShiftInput,
  CreateAdjustmentInput,
  CreateCashRegisterInput,
  CreateCashShiftOperationInput,
  CreateInventoryCountInput,
  CreateKktRegistrationInput,
  CreateReceiptInput,
  CreateTransferInput,
  CreateWarehouseInput,
  FiscalAttemptDto,
  FiscalizeExistingDocumentInput,
  FiscalReceiptDto,
  KktRegistrationDto,
  OpenCashShiftInput,
  PopulateInventoryCountInput,
  PosCheckoutResultDto,
  PosCheckoutReturnInput,
  PosCheckoutSaleInput,
  PosOperationFiscalFilter,
  PosOperationListItemDto,
  PosRelatedProductItemDto,
  PosWorkspaceContextResponse,
  ReconcileFiscalAttemptInput,
  RetryFiscalReceiptInput,
  UpdateCashRegisterInput,
  UpdateKktRegistrationInput,
  PostWarehouseDocumentInput,
  ReviewDiscrepancyInput,
  UpdateAdjustmentInput,
  UpdateInventoryCountInput,
  UpdateReceiptInput,
  UpdateTransferInput,
  WarehouseDocStatus,
  WarehouseDocType,
  WarehouseDocumentDetailDto,
  WarehouseDocumentListItemDto,
  WarehouseFifoOverviewDto,
  CancelPurchaseOrderInput,
  CancelPurchaseReceiptInput,
  CloseShortPurchaseOrderInput,
  CreatePurchaseOrderInput,
  CreatePurchaseReceiptInput,
  CreateSupplierInput,
  ExpenseAllocationPreviewDto,
  PostPurchaseReceiptInput,
  PreviewExpenseAllocationInput,
  PurchaseOrderDetailDto,
  PurchaseOrderListItemDto,
  PurchaseOrderStatus,
  PurchaseReceiptDetailDto,
  PurchaseReceiptListItemDto,
  PurchasingAnalyticsOverviewDto,
  SupplierOperationalDetailDto,
  SupplierProductLinkDto,
  UpdatePurchaseOrderInput,
  UpdatePurchaseReceiptInput,
  UpdateSupplierInput,
  UpsertProductSupplierInput,
  WarehouseOperationKind,
  WarehouseProductSearchItemDto,
  WarehouseRecordDto,
  WarehouseSupplierOptionDto,
  WorkerHealthResponse,
  XyzClass,
  CancelSaleInput,
  CreateSaleInput,
  PostSaleInput,
  PostSaleResponse,
  SaleDetailDto,
  SaleLifecycleActionInput,
  SalesCustomerSearchItemDto,
  SalesListQueryInput,
  SalesListResponse,
  SalesProductSearchItemDto,
  SalesSummaryResponse,
  UpdateSaleInput,
  CancelReturnInput,
  CreateReturnInput,
  PostReturnInput,
  PostReturnResponse,
  ReturnDetailDto,
  ReturnLifecycleActionInput,
  ReturnSaleSearchItemDto,
  ReturnableSaleDetailDto,
  ReturnsListQueryInput,
  ReturnsListResponse,
  ReturnsSummaryResponse,
  UpdateReturnInput,
} from '../../../shared/index.ts';
import type {
  CashflowGranularity,
  CashflowReportDto,
  FinanceOverviewDto,
  FinanceSyncResultDto,
  FinancialAccountDto,
  FinancialAccountType,
  FinancialCategoryDto,
  FinancialCategoryGroup,
  FinancialCategoryKind,
  FinancialCounterpartyType,
  FinancialEntryDto,
  FinancialEntryType,
  FinancialObligationDetailDto,
  FinancialObligationDto,
  FinancialObligationStatus,
  FinancialObligationType,
  FinancialValuationStatus,
  ManagementProfitLossDto,
  PaginatedFinanceResponse,
  PaymentAllocationDto,
  PaymentDetailDto,
  PaymentDirection,
  PaymentDto,
  PaymentStatus,
  PosBridgeTransactionDto,
  AcquiringFeeStatus,
  FinancePaymentMethod,
  ObligationSourceDocumentType,
} from '../../../shared/finance-stage4c.ts';

// Kept strictly in JS memory (never persisted to localStorage/sessionStorage)
let inMemoryAccessToken: string | null = null;

export function setInMemoryAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestText(
  path: string,
): Promise<{ text: string; contentType: string; filename: string | null }> {
  const headers = new Headers();
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (inMemoryAccessToken) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }
  const response = await fetch(path, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  const text = await response.text();
  if (!response.ok) {
    let message = `Ошибка запроса (${response.status})`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string }; message?: string };
      message = parsed.error?.message ?? parsed.message ?? message;
    } catch {
      // keep default message
    }
    throw new ApiClientError(response.status, 'REQUEST_FAILED', message);
  }
  const disp = response.headers.get('Content-Disposition') ?? '';
  const match = disp.match(/filename="([^"]+)"/i);
  return {
    text,
    contentType: response.headers.get('Content-Type') ?? 'text/plain; charset=utf-8',
    filename: match?.[1] ?? null,
  };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const isIdempotentGet = method === 'GET' || method === 'HEAD';
  const maxAttempts = isIdempotentGet ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const headers = new Headers(init.headers);
    headers.set('X-Requested-With', 'XMLHttpRequest');
    if (inMemoryAccessToken) {
      headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
    }
    if (typeof init.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const response = await fetch(path, {
      ...init,
      headers,
      credentials: 'include',
    });

    if (isIdempotentGet && response.status === 503 && attempt < maxAttempts) {
      const retryAfterSec = Number(response.headers.get('Retry-After'));
      const delayMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(retryAfterSec * 1000, 3000)
          : 1200;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      continue;
    }

    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text) as unknown;
      } catch {
        data = null;
      }
    }

    if (!response.ok) {
      const errPayload = data as ApiErrorEnvelope | null;
      throw new ApiClientError(
        response.status,
        errPayload?.error?.code || 'REQUEST_FAILED',
        errPayload?.error?.message || `Ошибка запроса (${response.status})`,
        errPayload?.error?.details,
      );
    }

    return data as T;
  }

  throw new ApiClientError(503, 'DATABASE_UNAVAILABLE', 'Сервер временно недоступен');
}

export interface CatalogProductsRequestParams {
  q?: string;
  status?: CatalogStatusFilter;
  categoryId?: string;
  tagId?: string;
  photo?: import('../../../shared/types.ts').CatalogPhotoFilter;
  sortBy?: CatalogSortBy;
  sortDir?: SortDirection;
  page?: number;
  pageSize?: number;
}

export interface InventoryBalancesRequestParams {
  q?: string;
  warehouseId?: string;
  productId?: string;
  stockState?: InventoryStockStateFilter;
  onlyWithDiscrepancies?: boolean;
  sortBy?: InventoryBalanceSortBy;
  sortDir?: SortDirection;
  page?: number;
  pageSize?: number;
}

export interface InventoryMovementsRequestParams {
  q?: string;
  warehouseId?: string;
  productId?: string;
  movementType?: StockMovementType;
  direction?: MovementDirectionFilter;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: InventoryMovementSortBy;
  sortDir?: SortDirection;
  page?: number;
  pageSize?: number;
}

export interface InventoryDiscrepanciesRequestParams {
  q?: string;
  warehouseId?: string;
  productId?: string;
  status?: InventoryDiscrepancyStatus | 'all';
  stream?: InventoryDiscrepancyStream | 'all';
  severity?: InventoryDiscrepancySeverity | 'all';
  probableCause?: string;
  sortBy?: InventoryDiscrepancySortBy;
  sortDir?: SortDirection;
  page?: number;
  pageSize?: number;
}

export const apiClient = {
  getBootstrapStatus: () => request<BootstrapStatusResponse>('/api/auth/bootstrap-status'),

  bootstrapAdmin: (input: BootstrapAdminInput) =>
    request<AuthSessionResponse>('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  login: (input: LoginInput) =>
    request<AuthSessionResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  logout: () =>
    request<{ ok: true }>('/api/auth/logout', {
      method: 'POST',
    }),

  revokeAllSessions: () =>
    request<{ ok: true; revokedCount: number }>('/api/auth/sessions/revoke-all', {
      method: 'POST',
    }),

  getMe: () => request<{ user: AuthUser }>('/api/auth/me'),

  getSystemOverview: () => request<SystemOverviewResponse>('/api/system/overview'),

  getWorkerHealth: () => request<WorkerHealthResponse>('/health/worker'),

  getSettings: () => request<{ items: SystemSettingItem[] }>('/api/system/settings'),

  updateSetting: (key: string, value: unknown, description?: string) =>
    request<{ item: SystemSettingItem }>(`/api/system/settings/${encodeURIComponent(key)}`, {
      method: 'PATCH',
      body: JSON.stringify({ value, description }),
    }),

  getAuditLogs: (limit = 30) =>
    request<{ items: AuditLogItem[] }>(`/api/system/audit?limit=${limit}`),

  getEmployees: () => request<{ items: EmployeeSummary[] }>('/api/system/employees'),

  getJobs: (limit = 25) =>
    request<{ items: BackgroundJobItem[] }>(`/api/system/jobs?limit=${limit}`),

  enqueueTestJob: (note?: string) =>
    request<{ id: string; deduplicated: boolean }>('/api/system/jobs/test', {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),

  exportAnalyticsSummary: () =>
    request<Record<string, unknown>>('/api/system/analytics-summary-export'),

  downloadSystemReport: async (
    reportId: 'nir-3-semestr' | 'ptp-3-semestr',
  ): Promise<{ blob: Blob; filename: string }> => {
    const headers = new Headers();
    headers.set('X-Requested-With', 'XMLHttpRequest');
    if (inMemoryAccessToken) {
      headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
    }

    const response = await fetch(
      `/api/system/reports/${encodeURIComponent(reportId)}`,
      {
        method: 'GET',
        headers,
        credentials: 'include',
      },
    );

    if (!response.ok) {
      let message = `Ошибка скачивания отчёта (${response.status})`;
      let code = 'REQUEST_FAILED';
      try {
        const parsed = (await response.json()) as ApiErrorEnvelope;
        if (parsed?.error?.message) message = parsed.error.message;
        if (parsed?.error?.code) code = parsed.error.code;
      } catch {
        // keep default message
      }
      throw new ApiClientError(response.status, code, message);
    }

    const disp = response.headers.get('Content-Disposition') ?? '';
    const match = disp.match(/filename="([^"]+)"/i);
    const blob = await response.blob();
    return {
      blob,
      filename: match?.[1] ?? `${reportId}.docx`,
    };
  },

  getCatalogFilters: () => request<CatalogFiltersResponse>('/api/products/filters'),

  getCatalogProducts: (params: CatalogProductsRequestParams = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.status) search.set('status', params.status);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.tagId) search.set('tagId', params.tagId);
    if (params.photo && params.photo !== 'all') search.set('photo', params.photo);
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<CatalogProductsListResponse>(`/api/products${qs ? `?${qs}` : ''}`);
  },

  getCatalogProductDetail: (id: string) =>
    request<CatalogProductDetailResponse>(`/api/products/${encodeURIComponent(id)}`),

  // --- Stage 3B: Operational Catalog Dictionaries (/api/catalog/*) ---

  getCatalogBrands: (params: { q?: string; includeInactive?: boolean } = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.includeInactive) search.set('includeInactive', 'true');
    const qs = search.toString();
    return request<{ items: BrandItem[] }>(`/api/catalog/brands${qs ? `?${qs}` : ''}`);
  },

  createCatalogBrand: (body: {
    name: string;
    slug?: string;
    description?: string | null;
    country?: string | null;
    websiteUrl?: string | null;
    isActive?: boolean;
  }) =>
    request<BrandItem>('/api/catalog/brands', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateCatalogBrand: (
    id: string,
    body: {
      name?: string;
      slug?: string;
      description?: string | null;
      country?: string | null;
      websiteUrl?: string | null;
      isActive?: boolean;
    },
  ) =>
    request<BrandItem>(`/api/catalog/brands/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  archiveCatalogBrand: (id: string) =>
    request<BrandItem>(`/api/catalog/brands/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getCatalogCategoriesAdmin: (params: { q?: string; includeInactive?: boolean } = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.includeInactive) search.set('includeInactive', 'true');
    const qs = search.toString();
    return request<{ items: CatalogCategoryAdminItem[] }>(
      `/api/catalog/categories${qs ? `?${qs}` : ''}`,
    );
  },

  createCatalogCategory: (body: {
    name: string;
    parentId?: string | null;
    slug?: string;
    sortOrder?: number;
    isActive?: boolean;
  }) =>
    request<CatalogCategoryAdminItem>('/api/catalog/categories', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateCatalogCategory: (
    id: string,
    body: {
      name?: string;
      parentId?: string | null;
      slug?: string | null;
      sortOrder?: number;
      isActive?: boolean;
    },
  ) =>
    request<CatalogCategoryAdminItem>(`/api/catalog/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  archiveCatalogCategory: (id: string) =>
    request<CatalogCategoryAdminItem>(`/api/catalog/categories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getCatalogAttributes: (
    params: {
      categoryId?: string;
      includeGlobal?: boolean;
      includeInactive?: boolean;
      onlyVariantAxes?: boolean;
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.includeGlobal === false) search.set('includeGlobal', 'false');
    if (params.includeInactive) search.set('includeInactive', 'true');
    if (params.onlyVariantAxes) search.set('onlyVariantAxes', 'true');
    const qs = search.toString();
    return request<{ items: ProductAttributeItem[] }>(
      `/api/catalog/attributes${qs ? `?${qs}` : ''}`,
    );
  },

  createCatalogAttribute: (body: {
    code: string;
    name: string;
    categoryId?: string | null;
    dataType: AttributeDataType;
    unit?: string | null;
    enumOptions?: string[] | null;
    isVariantAxis?: boolean;
    isRequired?: boolean;
    isFilterable?: boolean;
    sortOrder?: number;
    isActive?: boolean;
  }) =>
    request<ProductAttributeItem>('/api/catalog/attributes', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateCatalogAttribute: (
    id: string,
    body: {
      name?: string;
      categoryId?: string | null;
      unit?: string | null;
      enumOptions?: string[] | null;
      isVariantAxis?: boolean;
      isRequired?: boolean;
      isFilterable?: boolean;
      sortOrder?: number;
      isActive?: boolean;
    },
  ) =>
    request<ProductAttributeItem>(`/api/catalog/attributes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  archiveCatalogAttribute: (id: string) =>
    request<ProductAttributeItem>(`/api/catalog/attributes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // --- Stage 3B: Operational Products, Variants, Barcodes, Attributes & Prices ---

  getProductOperationalProfile: (id: string) =>
    request<ProductOperationalProfile>(`/api/products/${encodeURIComponent(id)}/profile`),

  createOperationalProduct: (body: {
    name: string;
    description?: string | null;
    categoryId?: string | null;
    brandId?: string | null;
    productKind?: ProductKind;
    parentProductId?: string | null;
    variantAttributes?: Record<string, string> | null;
    sku?: string | null;
    pluCode?: string | null;
    primaryBarcode?: string | null;
    barcodeType?: BarcodeType | null;
    unit?: string;
    weightKg?: string | number | null;
    retailPrice?: string | number;
    retailDiscount?: string | number;
    priceReason?: string | null;
    isActive?: boolean;
    attributeValues?: ProductAttributeValueInput[];
  }) =>
    request<ProductOperationalProfile>('/api/products', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateOperationalProduct: (
    id: string,
    body: {
      name?: string;
      description?: string | null;
      categoryId?: string | null;
      brandId?: string | null;
      productKind?: ProductKind;
      parentProductId?: string | null;
      variantAttributes?: Record<string, string> | null;
      sku?: string | null;
      pluCode?: string | null;
      unit?: string;
      weightKg?: string | number | null;
      isActive?: boolean;
    },
  ) =>
    request<ProductOperationalProfile>(`/api/products/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  archiveOperationalProduct: (id: string) =>
    request<ProductOperationalProfile>(`/api/products/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  restoreOperationalProduct: (id: string) =>
    request<ProductOperationalProfile>(`/api/products/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
    }),

  createProductVariant: (
    parentId: string,
    body: {
      name: string;
      variantAttributes?: Record<string, string> | null;
      sku?: string | null;
      pluCode?: string | null;
      primaryBarcode?: string | null;
      barcodeType?: BarcodeType | null;
      unit?: string;
      weightKg?: string | number | null;
      retailPrice?: string | number;
      retailDiscount?: string | number;
      priceReason?: string | null;
      isActive?: boolean;
      attributeValues?: ProductAttributeValueInput[];
    },
  ) =>
    request<ProductOperationalProfile>(`/api/products/${encodeURIComponent(parentId)}/variants`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  setProductAttributeValues: (productId: string, values: ProductAttributeValueInput[]) =>
    request<ProductOperationalProfile>(
      `/api/products/${encodeURIComponent(productId)}/attributes`,
      {
        method: 'PUT',
        body: JSON.stringify({ values }),
      },
    ),

  addProductBarcode: (
    productId: string,
    body: { barcode: string; barcodeType?: BarcodeType | null; isPrimary?: boolean },
  ) =>
    request<{ items: ProductOperationalProfile['barcodes'] }>(
      `/api/products/${encodeURIComponent(productId)}/barcodes`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  setPrimaryProductBarcode: (productId: string, barcodeId: string) =>
    request<{ items: ProductOperationalProfile['barcodes'] }>(
      `/api/products/${encodeURIComponent(productId)}/barcodes/${encodeURIComponent(barcodeId)}/primary`,
      {
        method: 'PATCH',
      },
    ),

  deleteProductBarcode: (productId: string, barcodeId: string) =>
    request<{ items: ProductOperationalProfile['barcodes'] }>(
      `/api/products/${encodeURIComponent(productId)}/barcodes/${encodeURIComponent(barcodeId)}`,
      {
        method: 'DELETE',
      },
    ),

  updateProductPrice: (
    productId: string,
    body: {
      priceType?: ManualPriceType;
      price: string | number;
      retailDiscount?: string | number;
      reason: string;
      effectiveFrom?: string;
    },
  ) =>
    request<UpdateProductPriceResponse>(`/api/products/${encodeURIComponent(productId)}/prices`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getInventorySummary: () => request<InventorySummaryResponse>('/api/inventory/summary'),

  getInventoryBalances: (params: InventoryBalancesRequestParams = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.productId) search.set('productId', params.productId);
    if (params.stockState) search.set('stockState', params.stockState);
    if (params.onlyWithDiscrepancies) search.set('onlyWithDiscrepancies', 'true');
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<InventoryBalancesListResponse>(`/api/inventory/balances${qs ? `?${qs}` : ''}`);
  },

  getInventoryBalanceDetail: (id: string) =>
    request<InventoryBalanceDetailResponse>(`/api/inventory/balances/${encodeURIComponent(id)}`),

  getInventoryMovements: (params: InventoryMovementsRequestParams = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.productId) search.set('productId', params.productId);
    if (params.movementType) search.set('movementType', params.movementType);
    if (params.direction) search.set('direction', params.direction);
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<InventoryMovementsListResponse>(`/api/inventory/movements${qs ? `?${qs}` : ''}`);
  },

  getInventoryDiscrepancies: (params: InventoryDiscrepanciesRequestParams = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.productId) search.set('productId', params.productId);
    if (params.status) search.set('status', params.status);
    if (params.stream) search.set('stream', params.stream);
    if (params.severity) search.set('severity', params.severity);
    if (params.probableCause) search.set('probableCause', params.probableCause);
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<InventoryDiscrepanciesListResponse>(
      `/api/inventory/discrepancies${qs ? `?${qs}` : ''}`,
    );
  },

  getDocumentsSummary: (scope: DocumentScope = 'all') =>
    request<DocumentsSummaryResponse>(`/api/documents/summary?scope=${encodeURIComponent(scope)}`),

  getDocuments: (params: {
    scope?: DocumentScope;
    q?: string;
    docType?: DocumentType | 'all';
    status?: DocumentStatus | 'all';
    warehouseId?: string;
    productId?: string;
    dateFrom?: string;
    dateTo?: string;
    sortBy?: DocumentSortBy;
    sortDir?: SortDirection;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.scope) search.set('scope', params.scope);
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.docType) search.set('docType', params.docType);
    if (params.status) search.set('status', params.status);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.productId) search.set('productId', params.productId);
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<DocumentsListResponse>(`/api/documents${qs ? `?${qs}` : ''}`);
  },

  getDocumentDetail: (docType: DocumentType, id: string) =>
    request<DocumentDetailResponse>(
      `/api/documents/${encodeURIComponent(docType)}/${encodeURIComponent(id)}`,
    ),

  getCustomersSummary: () => request<CustomersSummaryResponse>('/api/customers/summary'),

  getCustomers: (params: {
    q?: string;
    status?: CustomerStatusFilter;
    activity?: CustomerActivityFilter;
    contacts?: CustomerContactFilter;
    sortBy?: CustomerSortBy;
    sortDir?: SortDirection;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.status) search.set('status', params.status);
    if (params.activity) search.set('activity', params.activity);
    if (params.contacts) search.set('contacts', params.contacts);
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<CustomersListResponse>(`/api/customers${qs ? `?${qs}` : ''}`);
  },

  getCustomerDetail: (id: string) =>
    request<CustomerDetailResponse>(`/api/customers/${encodeURIComponent(id)}`),

  checkCustomerDuplicates: (body: {
    phone?: string | null;
    email?: string | null;
    excludeCustomerId?: string | null;
  }) =>
    request<CustomerDuplicateCheckResponse>('/api/customers/check-duplicates', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  createCustomer: (body: {
    fullName: string;
    phone?: string | null;
    email?: string | null;
    gender?: 'male' | 'female' | 'other' | null;
    birthday?: string | null;
    personalDiscountPct?: string | number | null;
    customerGroupCode?: string | null;
    notes?: string | null;
    allowDuplicate?: boolean;
  }) =>
    request<CustomerDetailResponse>('/api/customers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateCustomer: (
    id: string,
    body: {
      expectedVersion: number;
      fullName?: string;
      phone?: string | null;
      email?: string | null;
      gender?: 'male' | 'female' | 'other' | null;
      birthday?: string | null;
      personalDiscountPct?: string | number | null;
      customerGroupCode?: string | null;
      notes?: string | null;
      allowDuplicate?: boolean;
    },
  ) =>
    request<CustomerDetailResponse>(`/api/customers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  archiveCustomer: (
    id: string,
    body: { expectedVersion?: number; reason?: string | null } = {},
  ) =>
    request<CustomerDetailResponse>(`/api/customers/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  restoreCustomer: (
    id: string,
    body: { expectedVersion?: number; reason?: string | null } = {},
  ) =>
    request<CustomerDetailResponse>(`/api/customers/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  previewCustomerMerge: (body: { sourceCustomerId: string; targetCustomerId: string }) =>
    request<CustomerMergePreviewResponse>('/api/customers/merge/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  executeCustomerMerge: (body: {
    sourceCustomerId: string;
    targetCustomerId: string;
    expectedSourceVersion?: number;
    expectedTargetVersion?: number;
    reason?: string | null;
  }) =>
    request<CustomerMergeResultResponse>('/api/customers/merge', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getSuppliersSummary: () => request<SuppliersSummaryResponse>('/api/suppliers/summary'),

  getSuppliers: (params: {
    q?: string;
    status?: SupplierStatusFilter;
    origin?: SupplierOriginFilter;
    sortBy?: SupplierSortBy;
    sortDir?: SortDirection;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.status) search.set('status', params.status);
    if (params.origin) search.set('origin', params.origin);
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<SuppliersListResponse>(`/api/suppliers${qs ? `?${qs}` : ''}`);
  },

  getSupplierDetail: (id: string) =>
    request<SupplierDetailResponse>(`/api/suppliers/${encodeURIComponent(id)}`),

  getIntegrationsOverview: () =>
    request<IntegrationOverviewResponse>('/api/integrations/overview'),

  getIntegrationSyncRuns: (params: {
    status?: SyncRunStatus | 'all';
    syncType?: string;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.status) search.set('status', params.status);
    if (params.syncType) search.set('syncType', params.syncType);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<IntegrationSyncRunsListResponse>(
      `/api/integrations/sync-runs${qs ? `?${qs}` : ''}`,
    );
  },

  getIntegrationImportResults: (params: {
    q?: string;
    status?: ImportProcessingStatus | 'all';
    entityType?: string;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.status) search.set('status', params.status);
    if (params.entityType) search.set('entityType', params.entityType);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<IntegrationImportResultsListResponse>(
      `/api/integrations/import-results${qs ? `?${qs}` : ''}`,
    );
  },

  getIntegrationJobs: (params: {
    status?: BackgroundJobStatus | 'all';
    jobType?: string;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.status) search.set('status', params.status);
    if (params.jobType) search.set('jobType', params.jobType);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<IntegrationJobsListResponse>(`/api/integrations/jobs${qs ? `?${qs}` : ''}`);
  },

  getMissedDemandList: (params: {
    from?: string;
    to?: string;
    productId?: string;
    categoryId?: string;
    warehouseId?: string;
    reasonCode?: UnmetDemandReasonCode | '';
    analogOutcome?: UnmetDemandAnalogOutcome | '';
    channel?: UnmetDemandChannel | '';
    search?: string;
    onlyIncomplete?: boolean;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.from) search.set('from', params.from);
    if (params.to) search.set('to', params.to);
    if (params.productId) search.set('productId', params.productId);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.reasonCode) search.set('reasonCode', params.reasonCode);
    if (params.analogOutcome) search.set('analogOutcome', params.analogOutcome);
    if (params.channel) search.set('channel', params.channel);
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    if (params.onlyIncomplete) search.set('onlyIncomplete', 'true');
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<UnmetDemandListResponse>(`/api/missed-demand${qs ? `?${qs}` : ''}`);
  },

  getMissedDemandSummary: (params: {
    from?: string;
    to?: string;
    productId?: string;
    categoryId?: string;
    warehouseId?: string;
    reasonCode?: UnmetDemandReasonCode | '';
    analogOutcome?: UnmetDemandAnalogOutcome | '';
    channel?: UnmetDemandChannel | '';
    search?: string;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.from) search.set('from', params.from);
    if (params.to) search.set('to', params.to);
    if (params.productId) search.set('productId', params.productId);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.reasonCode) search.set('reasonCode', params.reasonCode);
    if (params.analogOutcome) search.set('analogOutcome', params.analogOutcome);
    if (params.channel) search.set('channel', params.channel);
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    const qs = search.toString();
    return request<UnmetDemandSummaryResponse>(
      `/api/missed-demand/summary${qs ? `?${qs}` : ''}`,
    );
  },

  createMissedDemandEntry: (body: CreateUnmetDemandBody) =>
    request<{ item: UnmetDemandEntryDto }>('/api/missed-demand', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // --- Analytics (Stage 2B.4.1–2B.4.7) ---
  getAnalyticsRuns: (params: {
    metricFamily?: AnalyticsMetricFamily;
    status?: AnalyticsRunStatus;
    limit?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.metricFamily) search.set('metricFamily', params.metricFamily);
    if (params.status) search.set('status', params.status);
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: AnalyticsCalcRunDto[] }>(`/api/analytics/runs${qs ? `?${qs}` : ''}`);
  },

  recalculateAnalyticsDaily: (body: AnalyticsRecalculateBody = {}) =>
    request<AnalyticsRecalculateResponse>('/api/analytics/recalculate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getAnalyticsExclusions: (params: {
    includeRevoked?: boolean;
    scope?: AnalyticsExclusionScope;
    level?: AnalyticsExclusionLevel;
    entityType?: AnalyticsExclusionEntityType;
    limit?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.includeRevoked) search.set('includeRevoked', 'true');
    if (params.scope) search.set('scope', params.scope);
    if (params.level) search.set('level', params.level);
    if (params.entityType) search.set('entityType', params.entityType);
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: AnalyticsExcludedDocumentDto[] }>(
      `/api/analytics/exclusions${qs ? `?${qs}` : ''}`,
    );
  },

  createAnalyticsExclusion: (body: CreateAnalyticsExclusionBody) =>
    request<AnalyticsExcludedDocumentDto>('/api/analytics/exclusions', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  revokeAnalyticsExclusion: (id: string, revokeNote?: string) =>
    request<AnalyticsExcludedDocumentDto>(
      `/api/analytics/exclusions/${encodeURIComponent(id)}/revoke`,
      {
        method: 'PATCH',
        body: JSON.stringify(revokeNote ? { revokeNote } : {}),
      },
    ),

  getAnalyticsSalesSummary: (params: {
    from?: string;
    to?: string;
    warehouseId?: string;
    channel?: string;
    comparePrevious?: boolean;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.from) search.set('from', params.from);
    if (params.to) search.set('to', params.to);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.channel) search.set('channel', params.channel);
    if (params.comparePrevious) search.set('comparePrevious', 'true');
    const qs = search.toString();
    return request<AnalyticsSalesSummaryResponse>(
      `/api/analytics/sales/summary${qs ? `?${qs}` : ''}`,
    );
  },

  getAnalyticsSalesTimeseries: (params: {
    from?: string;
    to?: string;
    warehouseId?: string;
    channel?: string;
    bucket?: SalesTimeBucket;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.from) search.set('from', params.from);
    if (params.to) search.set('to', params.to);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.channel) search.set('channel', params.channel);
    if (params.bucket) search.set('bucket', params.bucket);
    const qs = search.toString();
    return request<AnalyticsSalesTimeseriesResponse>(
      `/api/analytics/sales/timeseries${qs ? `?${qs}` : ''}`,
    );
  },

  getAnalyticsAssortment: (params: {
    abc?: AbcClass;
    xyz?: XyzClass | 'unclassified';
    demandPattern?: DemandPattern;
    demandSegment?: DemandSegment;
    strategicRole?: StrategicRole;
    categoryId?: string;
    search?: string;
    includeExcluded?: boolean;
    includeArchived?: boolean;
    sortBy?: string;
    sortDir?: SortDirection;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.abc) search.set('abc', params.abc);
    if (params.xyz) search.set('xyz', params.xyz);
    if (params.demandPattern) search.set('demandPattern', params.demandPattern);
    if (params.demandSegment) search.set('demandSegment', params.demandSegment);
    if (params.strategicRole) search.set('strategicRole', params.strategicRole);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    if (params.includeExcluded) search.set('includeExcluded', 'true');
    if (params.includeArchived) search.set('includeArchived', 'true');
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<AnalyticsAssortmentResponse>(
      `/api/analytics/assortment${qs ? `?${qs}` : ''}`,
    );
  },

  recalculateAnalyticsAssortment: (body: AnalyticsStage2b42RecalculateBody = {}) =>
    request<AnalyticsStage2b42RecalculateResponse>('/api/analytics/assortment/recalculate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateProductStrategicRole: (productId: string, body: UpdateStrategicRoleBody) =>
    request<UpdateStrategicRoleResponse>(
      `/api/products/${encodeURIComponent(productId)}/strategic-role`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    ),

  getProductStrategicRoleHistory: (productId: string) =>
    request<{ items: ProductStrategicRoleHistoryItemDto[] }>(
      `/api/products/${encodeURIComponent(productId)}/strategic-role/history`,
    ),

  getAnalyticsBasketSummary: () =>
    request<AnalyticsBasketSummaryResponse>('/api/analytics/basket/summary'),

  getAnalyticsBasketPairs: (params: {
    anchorProductId?: string;
    anchorCategoryId?: string;
    preset?: 'jager';
    minCoChecks?: number;
    minLift?: number;
    companionOos?: 'true' | 'false' | 'unknown';
    hideLowSupport?: boolean;
    search?: string;
    sortBy?: string;
    sortDir?: SortDirection;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.anchorProductId) search.set('anchorProductId', params.anchorProductId);
    if (params.anchorCategoryId) search.set('anchorCategoryId', params.anchorCategoryId);
    if (params.preset) search.set('preset', params.preset);
    if (params.minCoChecks !== undefined) search.set('minCoChecks', String(params.minCoChecks));
    if (params.minLift !== undefined) search.set('minLift', String(params.minLift));
    if (params.companionOos) search.set('companionOos', params.companionOos);
    if (params.hideLowSupport) search.set('hideLowSupport', 'true');
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<AnalyticsBasketPairsResponse>(
      `/api/analytics/basket/pairs${qs ? `?${qs}` : ''}`,
    );
  },

  recalculateAnalyticsBasket: (body: AnalyticsStage2b42RecalculateBody = {}) =>
    request<AnalyticsStage2b42RecalculateResponse>('/api/analytics/basket/recalculate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getAnalyticsInventoryHealth: (params: {
    stockHealth?: StockHealthStatus;
    healthReasonCode?: StockHealthReasonCode;
    strategicRole?: StrategicRole;
    categoryId?: string;
    warehouseId?: string;
    search?: string;
    onlyProtected?: boolean;
    onlyNewArrivals?: boolean;
    onlyHighGapRisk?: boolean;
    includeExcluded?: boolean;
    includeArchived?: boolean;
    sortBy?: string;
    sortDir?: SortDirection;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.stockHealth) search.set('stockHealth', params.stockHealth);
    if (params.healthReasonCode) search.set('healthReasonCode', params.healthReasonCode);
    if (params.strategicRole) search.set('strategicRole', params.strategicRole);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    if (params.onlyProtected) search.set('onlyProtected', 'true');
    if (params.onlyNewArrivals) search.set('onlyNewArrivals', 'true');
    if (params.onlyHighGapRisk) search.set('onlyHighGapRisk', 'true');
    if (params.includeExcluded) search.set('includeExcluded', 'true');
    if (params.includeArchived) search.set('includeArchived', 'true');
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<AnalyticsInventoryHealthResponse>(
      `/api/analytics/inventory-health${qs ? `?${qs}` : ''}`,
    );
  },

  getAnalyticsMargin: (params: {
    categoryId?: string;
    abcRevenueClass?: 'A' | 'B' | 'C';
    factualReliability?: 'reliable' | 'partial' | 'insufficient_data';
    estimatedReliability?: 'estimated' | 'insufficient_data';
    search?: string;
    includeExcluded?: boolean;
    includeArchived?: boolean;
    sortBy?: string;
    sortDir?: SortDirection;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.abcRevenueClass) search.set('abcRevenueClass', params.abcRevenueClass);
    if (params.factualReliability) search.set('factualReliability', params.factualReliability);
    if (params.estimatedReliability) search.set('estimatedReliability', params.estimatedReliability);
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    if (params.includeExcluded) search.set('includeExcluded', 'true');
    if (params.includeArchived) search.set('includeArchived', 'true');
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<AnalyticsMarginResponse>(`/api/analytics/margin${qs ? `?${qs}` : ''}`);
  },

  getAnalyticsInventoryEconomics: () =>
    request<AnalyticsInventoryEconomicsResponse>('/api/analytics/inventory-economics'),

  getAnalyticsRfmSummary: () =>
    request<AnalyticsRfmSummaryResponse>('/api/analytics/rfm/summary'),

  getAnalyticsRfmCustomers: (params: {
    segment?: RfmSegment;
    onlyZeroPurchases?: boolean;
    search?: string;
    sortBy?: string;
    sortDir?: SortDirection;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.segment) search.set('segment', params.segment);
    if (params.onlyZeroPurchases) search.set('onlyZeroPurchases', 'true');
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<AnalyticsRfmCustomersResponse>(
      `/api/analytics/rfm/customers${qs ? `?${qs}` : ''}`,
    );
  },

  recalculateAnalyticsRfm: (body: AnalyticsStage2b42RecalculateBody = {}) =>
    request<AnalyticsStage2b42RecalculateResponse>('/api/analytics/rfm/recalculate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getAnalyticsForecasts: (params: {
    entityLevel?: ForecastEntityLevel;
    entityId?: string;
    categoryId?: string;
    horizonMonths?: 1 | 2 | 3;
    model?: ForecastModel;
    demandSegment?: DemandSegment;
    stockHealth?: StockHealthStatus;
    strategicRole?: StrategicRole;
    reliabilityStatus?: 'reliable' | 'partial_history' | 'insufficient_data';
    onlyOverridden?: boolean;
    onlyFallback?: boolean;
    search?: string;
    sortBy?: string;
    sortDir?: SortDirection;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.entityLevel) search.set('entityLevel', params.entityLevel);
    if (params.entityId) search.set('entityId', params.entityId);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.horizonMonths) search.set('horizonMonths', String(params.horizonMonths));
    if (params.model) search.set('model', params.model);
    if (params.demandSegment) search.set('demandSegment', params.demandSegment);
    if (params.stockHealth) search.set('stockHealth', params.stockHealth);
    if (params.strategicRole) search.set('strategicRole', params.strategicRole);
    if (params.reliabilityStatus) search.set('reliabilityStatus', params.reliabilityStatus);
    if (params.onlyOverridden) search.set('onlyOverridden', 'true');
    if (params.onlyFallback) search.set('onlyFallback', 'true');
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<AnalyticsForecastsResponse>(`/api/analytics/forecasts${qs ? `?${qs}` : ''}`);
  },

  overrideAnalyticsForecastModel: (body: ForecastModelOverrideBody) =>
    request<ForecastModelOverrideResponse>('/api/analytics/forecasts/model-override', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  recalculateAnalyticsForecasts: (body: AnalyticsStage2b42RecalculateBody = {}) =>
    request<AnalyticsStage2b42RecalculateResponse>('/api/analytics/forecasts/recalculate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getAnalyticsRecommendations: (params: {
    recType?: RecommendationType;
    categoryId?: string;
    stockHealth?: StockHealthStatus;
    strategicRole?: StrategicRole;
    reliabilityStatus?: 'reliable' | 'partial_history' | 'insufficient_data';
    leadTimeDays?: LeadTimeScenarioDays;
    onlyActionable?: boolean;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.recType) search.set('recType', params.recType);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.stockHealth) search.set('stockHealth', params.stockHealth);
    if (params.strategicRole) search.set('strategicRole', params.strategicRole);
    if (params.reliabilityStatus) search.set('reliabilityStatus', params.reliabilityStatus);
    if (params.leadTimeDays) search.set('leadTimeDays', String(params.leadTimeDays));
    if (params.onlyActionable) search.set('onlyActionable', 'true');
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<AnalyticsRecommendationsResponse>(
      `/api/analytics/recommendations${qs ? `?${qs}` : ''}`,
    );
  },

  submitRecommendationFeedback: (forecastId: string, body: RecommendationFeedbackBody) =>
    request<RecommendationFeedbackDto>(
      `/api/analytics/recommendations/${encodeURIComponent(forecastId)}/feedback`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  getRecommendationFeedbackHistory: (params: { productId?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.productId) search.set('productId', params.productId);
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: RecommendationFeedbackDto[] }>(
      `/api/analytics/recommendations/feedback${qs ? `?${qs}` : ''}`,
    );
  },

  getAnalyticsReconciliation: (includeExcluded = false) =>
    request<AnalyticsReconciliationResponse>(
      `/api/analytics/reconciliation?includeExcluded=${includeExcluded ? 'true' : 'false'}`,
    ),

  getAnalyticsMethodologyStatus: () =>
    request<AnalyticsMethodologyStatusResponse>('/api/analytics/methodology-status'),

  getAnalyticsProductBreakdown: (productId: string) =>
    request<AnalyticsProductBreakdownResponse>(
      `/api/analytics/products/${encodeURIComponent(productId)}/breakdown`,
    ),

  // --- Stage 3C: Operational Warehouse Module (/api/warehouse/*) ---

  getWarehouses: () => request<{ items: WarehouseRecordDto[] }>('/api/warehouse/warehouses'),

  createWarehouse: (body: CreateWarehouseInput) =>
    request<WarehouseRecordDto>('/api/warehouse/warehouses', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getWarehouseSuppliers: (q?: string) => {
    const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return request<{ items: WarehouseSupplierOptionDto[] }>(`/api/warehouse/suppliers${qs}`);
  },

  searchWarehouseProducts: (params: { warehouseId: string; q?: string; limit?: number }) => {
    const search = new URLSearchParams();
    search.set('warehouseId', params.warehouseId);
    if (params.q?.trim()) search.set('q', params.q.trim());
    if (params.limit) search.set('limit', String(params.limit));
    return request<{ items: WarehouseProductSearchItemDto[] }>(
      `/api/warehouse/products?${search.toString()}`,
    );
  },

  getWarehouseFifoOverview: (warehouseId?: string) => {
    const qs = warehouseId ? `?warehouseId=${encodeURIComponent(warehouseId)}` : '';
    return request<WarehouseFifoOverviewDto>(`/api/warehouse/fifo/overview${qs}`);
  },

  getWarehouseDocuments: (params: {
    operationKind?: WarehouseOperationKind;
    docType?: WarehouseDocType;
    status?: WarehouseDocStatus;
    warehouseId?: string;
    source?: 'cloudshop' | 'erp';
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    page?: number;
    limit?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.operationKind) search.set('operationKind', params.operationKind);
    if (params.docType) search.set('docType', params.docType);
    if (params.status) search.set('status', params.status);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.source) search.set('source', params.source);
    if (params.search?.trim()) search.set('search', params.search.trim());
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.page) search.set('page', String(params.page));
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{
      items: WarehouseDocumentListItemDto[];
      total: number;
      page: number;
      limit: number;
      costVisible: boolean;
    }>(`/api/warehouse/documents${qs ? `?${qs}` : ''}`);
  },

  getWarehouseDocumentDetail: (docType: WarehouseDocType, id: string) =>
    request<WarehouseDocumentDetailDto>(
      `/api/warehouse/documents/${encodeURIComponent(docType)}/${encodeURIComponent(id)}`,
    ),

  createWarehouseReceipt: (body: CreateReceiptInput) =>
    request<WarehouseDocumentDetailDto>('/api/warehouse/receipts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateWarehouseReceipt: (id: string, body: UpdateReceiptInput) =>
    request<WarehouseDocumentDetailDto>(`/api/warehouse/receipts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  createWarehouseAdjustment: (body: CreateAdjustmentInput) =>
    request<WarehouseDocumentDetailDto>('/api/warehouse/adjustments', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateWarehouseAdjustment: (id: string, body: UpdateAdjustmentInput) =>
    request<WarehouseDocumentDetailDto>(`/api/warehouse/adjustments/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  createWarehouseTransfer: (body: CreateTransferInput) =>
    request<WarehouseDocumentDetailDto>('/api/warehouse/transfers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateWarehouseTransfer: (id: string, body: UpdateTransferInput) =>
    request<WarehouseDocumentDetailDto>(`/api/warehouse/transfers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  createWarehouseInventoryCount: (body: CreateInventoryCountInput) =>
    request<WarehouseDocumentDetailDto>('/api/warehouse/inventory-counts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateWarehouseInventoryCount: (id: string, body: UpdateInventoryCountInput) =>
    request<WarehouseDocumentDetailDto>(
      `/api/warehouse/inventory-counts/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    ),

  populateWarehouseInventoryCount: (id: string, body: Partial<PopulateInventoryCountInput> = {}) =>
    request<{ addedCount: number; document: WarehouseDocumentDetailDto }>(
      `/api/warehouse/inventory-counts/${encodeURIComponent(id)}/populate`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  copyWarehouseDocument: (docType: WarehouseDocType, id: string) =>
    request<WarehouseDocumentDetailDto>(
      `/api/warehouse/documents/${encodeURIComponent(docType)}/${encodeURIComponent(id)}/copy`,
      {
        method: 'POST',
      },
    ),

  submitWarehouseDocument: (docType: WarehouseDocType, id: string, note?: string) =>
    request<WarehouseDocumentDetailDto>(
      `/api/warehouse/documents/${encodeURIComponent(docType)}/${encodeURIComponent(id)}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(note ? { note } : {}),
      },
    ),

  returnWarehouseDocumentToDraft: (docType: WarehouseDocType, id: string, note?: string) =>
    request<WarehouseDocumentDetailDto>(
      `/api/warehouse/documents/${encodeURIComponent(docType)}/${encodeURIComponent(id)}/return-draft`,
      {
        method: 'POST',
        body: JSON.stringify(note ? { note } : {}),
      },
    ),

  postWarehouseDocument: (
    docType: WarehouseDocType,
    id: string,
    body: Partial<PostWarehouseDocumentInput> = {},
  ) =>
    request<{ document: WarehouseDocumentDetailDto; idempotentReplay: boolean }>(
      `/api/warehouse/documents/${encodeURIComponent(docType)}/${encodeURIComponent(id)}/post`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  cancelWarehouseDocument: (
    docType: WarehouseDocType,
    id: string,
    body: CancelWarehouseDocumentInput,
  ) =>
    request<WarehouseDocumentDetailDto>(
      `/api/warehouse/documents/${encodeURIComponent(docType)}/${encodeURIComponent(id)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  reviewInventoryDiscrepancy: (id: string, body: ReviewDiscrepancyInput) =>
    request<{ id: string; status: string; resolutionNote: string; resolvedAt: string | null }>(
      `/api/warehouse/discrepancies/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    ),

  // --- Stage 3D: Operational Purchasing Contour (/api/purchases/*) ---

  getPurchasingAnalyticsOverview: () =>
    request<PurchasingAnalyticsOverviewDto>('/api/purchases/analytics/overview'),

  previewPurchaseExpenseAllocation: (body: PreviewExpenseAllocationInput) =>
    request<ExpenseAllocationPreviewDto>('/api/purchases/expenses/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getSupplierOperationalDetail: (id: string) =>
    request<SupplierOperationalDetailDto>(`/api/purchases/suppliers/${encodeURIComponent(id)}`),

  createSupplier: (body: CreateSupplierInput) =>
    request<SupplierOperationalDetailDto>('/api/purchases/suppliers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateSupplier: (id: string, body: UpdateSupplierInput) =>
    request<SupplierOperationalDetailDto>(`/api/purchases/suppliers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  archiveSupplier: (id: string) =>
    request<SupplierOperationalDetailDto>(
      `/api/purchases/suppliers/${encodeURIComponent(id)}/archive`,
      { method: 'POST' },
    ),

  restoreSupplier: (id: string) =>
    request<SupplierOperationalDetailDto>(
      `/api/purchases/suppliers/${encodeURIComponent(id)}/restore`,
      { method: 'POST' },
    ),

  upsertSupplierProductLink: (supplierId: string, body: UpsertProductSupplierInput) =>
    request<SupplierProductLinkDto>(
      `/api/purchases/suppliers/${encodeURIComponent(supplierId)}/products`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    ),

  deleteSupplierProductLink: (supplierId: string, productId: string) =>
    request<{ deleted: boolean }>(
      `/api/purchases/suppliers/${encodeURIComponent(supplierId)}/products/${encodeURIComponent(productId)}`,
      { method: 'DELETE' },
    ),

  listPurchaseOrders: (params: {
    q?: string;
    supplierId?: string;
    warehouseId?: string;
    status?: PurchaseOrderStatus | 'all';
    dateFrom?: string;
    dateTo?: string;
    page?: number;
    limit?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.supplierId) search.set('supplierId', params.supplierId);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.status) search.set('status', params.status);
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.page) search.set('page', String(params.page));
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{
      items: PurchaseOrderListItemDto[];
      total: number;
      page: number;
      limit: number;
      costVisible: boolean;
      totalAmountSum: string | null;
    }>(`/api/purchases/orders${qs ? `?${qs}` : ''}`);
  },

  getPurchaseOrderDetail: (id: string) =>
    request<PurchaseOrderDetailDto>(`/api/purchases/orders/${encodeURIComponent(id)}`),

  createPurchaseOrder: (body: CreatePurchaseOrderInput) =>
    request<PurchaseOrderDetailDto>('/api/purchases/orders', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updatePurchaseOrder: (id: string, body: UpdatePurchaseOrderInput) =>
    request<PurchaseOrderDetailDto>(`/api/purchases/orders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  copyPurchaseOrder: (id: string) =>
    request<PurchaseOrderDetailDto>(`/api/purchases/orders/${encodeURIComponent(id)}/copy`, {
      method: 'POST',
    }),

  openPurchaseOrder: (id: string) =>
    request<PurchaseOrderDetailDto>(`/api/purchases/orders/${encodeURIComponent(id)}/open`, {
      method: 'POST',
    }),

  closeShortPurchaseOrder: (id: string, body: CloseShortPurchaseOrderInput) =>
    request<PurchaseOrderDetailDto>(
      `/api/purchases/orders/${encodeURIComponent(id)}/close-short`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  cancelPurchaseOrder: (id: string, body: CancelPurchaseOrderInput) =>
    request<PurchaseOrderDetailDto>(`/api/purchases/orders/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listPurchaseReceipts: (params: {
    q?: string;
    supplierId?: string;
    purchaseOrderId?: string;
    warehouseId?: string;
    status?: 'all' | 'draft' | 'pending_review' | 'posted' | 'cancelled';
    source?: 'all' | 'erp' | 'cloudshop';
    dateFrom?: string;
    dateTo?: string;
    page?: number;
    limit?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.supplierId) search.set('supplierId', params.supplierId);
    if (params.purchaseOrderId) search.set('purchaseOrderId', params.purchaseOrderId);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.status) search.set('status', params.status);
    if (params.source) search.set('source', params.source);
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.page) search.set('page', String(params.page));
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{
      items: PurchaseReceiptListItemDto[];
      total: number;
      page: number;
      limit: number;
      costVisible: boolean;
      totalAmountSum: string | null;
    }>(`/api/purchases/receipts${qs ? `?${qs}` : ''}`);
  },

  getPurchaseReceiptDetail: (id: string) =>
    request<PurchaseReceiptDetailDto>(`/api/purchases/receipts/${encodeURIComponent(id)}`),

  createPurchaseReceipt: (body: CreatePurchaseReceiptInput) =>
    request<PurchaseReceiptDetailDto>('/api/purchases/receipts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  recognizePurchaseReceipt: (body: RecognizePurchaseReceiptInput) =>
    request<RecognizePurchaseReceiptResponseDto>('/api/purchases/receipts/recognize', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updatePurchaseReceipt: (id: string, body: UpdatePurchaseReceiptInput) =>
    request<PurchaseReceiptDetailDto>(`/api/purchases/receipts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  copyPurchaseReceipt: (id: string) =>
    request<PurchaseReceiptDetailDto>(`/api/purchases/receipts/${encodeURIComponent(id)}/copy`, {
      method: 'POST',
    }),

  postPurchaseReceipt: (id: string, body: Partial<PostPurchaseReceiptInput> = {}) =>
    request<{ document: PurchaseReceiptDetailDto; idempotentReplay: boolean }>(
      `/api/purchases/receipts/${encodeURIComponent(id)}/post`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  cancelPurchaseReceipt: (id: string, body: CancelPurchaseReceiptInput) =>
    request<PurchaseReceiptDetailDto>(
      `/api/purchases/receipts/${encodeURIComponent(id)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  // --- Stage 4A.3: Operational Sales Contour (/api/sales/*) ---

  getSalesSummary: (params: { dateFrom?: string; dateTo?: string; warehouseId?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    const qs = search.toString();
    return request<SalesSummaryResponse>(`/api/sales/summary${qs ? `?${qs}` : ''}`);
  },

  getSalesWarehouses: () =>
    request<{ items: WarehouseRecordDto[] }>('/api/sales/warehouses'),

  searchSalesProducts: (params: { q?: string; warehouseId?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.q !== undefined) search.set('q', params.q);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: SalesProductSearchItemDto[] }>(
      `/api/sales/products/search${qs ? `?${qs}` : ''}`,
    );
  },

  searchSalesCustomers: (params: { q?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.q !== undefined) search.set('q', params.q);
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: SalesCustomerSearchItemDto[] }>(
      `/api/sales/customers/search${qs ? `?${qs}` : ''}`,
    );
  },

  getSalesList: (params: SalesListQueryInput = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.status) search.set('status', params.status);
    if (params.source) search.set('source', params.source);
    if (params.channel) search.set('channel', params.channel);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.customerId) search.set('customerId', params.customerId);
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<SalesListResponse>(`/api/sales${qs ? `?${qs}` : ''}`);
  },

  getSaleDetail: (id: string) =>
    request<SaleDetailDto>(`/api/sales/${encodeURIComponent(id)}`),

  createSale: (body: CreateSaleInput) =>
    request<{ sale: SaleDetailDto; idempotentReplay: boolean }>('/api/sales', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateSale: (id: string, body: UpdateSaleInput) =>
    request<SaleDetailDto>(`/api/sales/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  copySale: (id: string) =>
    request<SaleDetailDto>(`/api/sales/${encodeURIComponent(id)}/copy`, {
      method: 'POST',
    }),

  submitSaleForReview: (id: string, body: SaleLifecycleActionInput = {}) =>
    request<SaleDetailDto>(`/api/sales/${encodeURIComponent(id)}/submit`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  returnSaleToDraft: (id: string, body: SaleLifecycleActionInput = {}) =>
    request<SaleDetailDto>(`/api/sales/${encodeURIComponent(id)}/return-draft`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  postSale: (id: string, body: PostSaleInput = {}) =>
    request<PostSaleResponse>(`/api/sales/${encodeURIComponent(id)}/post`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  cancelSale: (id: string, body: CancelSaleInput) =>
    request<SaleDetailDto>(`/api/sales/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // --- Stage 4A.4: Operational Customer Returns Contour (/api/returns/*) ---

  getReturnsSummary: () => request<ReturnsSummaryResponse>('/api/returns/summary'),

  getReturnsWarehouses: () =>
    request<{ items: WarehouseRecordDto[] }>('/api/returns/warehouses'),

  searchSalesForReturn: (params: { q?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.q !== undefined) search.set('q', params.q);
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: ReturnSaleSearchItemDto[] }>(
      `/api/returns/sales/search${qs ? `?${qs}` : ''}`,
    );
  },

  getReturnableSaleDetail: (saleId: string, excludeReturnId?: string | null) => {
    const search = new URLSearchParams();
    if (excludeReturnId) search.set('excludeReturnId', excludeReturnId);
    const qs = search.toString();
    return request<ReturnableSaleDetailDto>(
      `/api/returns/sales/${encodeURIComponent(saleId)}/returnable${qs ? `?${qs}` : ''}`,
    );
  },

  getReturnsList: (params: ReturnsListQueryInput = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.status) search.set('status', params.status);
    if (params.source) search.set('source', params.source);
    if (params.linked) search.set('linked', params.linked);
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.customerId) search.set('customerId', params.customerId);
    if (params.originalSaleId) search.set('originalSaleId', params.originalSaleId);
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<ReturnsListResponse>(`/api/returns${qs ? `?${qs}` : ''}`);
  },

  getReturnDetail: (id: string) =>
    request<ReturnDetailDto>(`/api/returns/${encodeURIComponent(id)}`),

  createReturn: (body: CreateReturnInput) =>
    request<{ returnDoc: ReturnDetailDto; idempotentReplay: boolean }>('/api/returns', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateReturn: (id: string, body: UpdateReturnInput) =>
    request<ReturnDetailDto>(`/api/returns/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  copyReturn: (id: string) =>
    request<ReturnDetailDto>(`/api/returns/${encodeURIComponent(id)}/copy`, {
      method: 'POST',
    }),

  submitReturnForReview: (id: string, body: ReturnLifecycleActionInput = {}) =>
    request<ReturnDetailDto>(`/api/returns/${encodeURIComponent(id)}/submit`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  returnReturnToDraft: (id: string, body: ReturnLifecycleActionInput = {}) =>
    request<ReturnDetailDto>(`/api/returns/${encodeURIComponent(id)}/return-draft`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  postReturn: (id: string, body: PostReturnInput = {}) =>
    request<PostReturnResponse>(`/api/returns/${encodeURIComponent(id)}/post`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  cancelReturn: (id: string, body: CancelReturnInput) =>
    request<ReturnDetailDto>(`/api/returns/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // --- Stage 4B.0: Tax Configuration, FFD Reference Registry & Pre-Fiscal Gate (/api/taxes/*) ---

  getTaxOverview: (asOfDate?: string) => {
    const qs = asOfDate ? `?asOfDate=${encodeURIComponent(asOfDate)}` : '';
    return request<TaxOverviewResponse>(`/api/taxes/overview${qs}`);
  },

  getTaxLookups: () =>
    request<{
      warehouses: Array<{ id: string; name: string; code: string | null }>;
      categories: Array<{ id: string; name: string; code: string | null }>;
    }>('/api/taxes/lookups'),

  getTaxpayerProfile: () =>
    request<{ profile: TaxpayerProfileDto | null }>('/api/taxes/profile'),

  upsertTaxpayerProfile: (body: UpsertTaxpayerProfileInput) =>
    request<{ profile: TaxpayerProfileDto }>('/api/taxes/profile', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  listTaxRegimes: () => request<{ items: TaxRegimeDto[] }>('/api/taxes/regimes'),

  listTaxRegimeVersions: (taxRegimeId?: string) => {
    const qs = taxRegimeId ? `?taxRegimeId=${encodeURIComponent(taxRegimeId)}` : '';
    return request<{ items: TaxRegimeVersionDto[] }>(`/api/taxes/regime-versions${qs}`);
  },

  createTaxRegimeVersion: (body: CreateTaxRegimeVersionInput) =>
    request<{ item: TaxRegimeVersionDto }>('/api/taxes/regime-versions', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listTaxVatProfiles: () => request<{ items: TaxVatProfileDto[] }>('/api/taxes/vat-profiles'),

  createTaxVatProfile: (body: CreateTaxVatProfileInput) =>
    request<{ item: TaxVatProfileDto }>('/api/taxes/vat-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listTaxActivityTypes: () =>
    request<{ items: TaxActivityTypeDto[] }>('/api/taxes/activity-types'),

  createTaxActivityType: (body: CreateTaxActivityTypeInput) =>
    request<{ item: TaxActivityTypeDto }>('/api/taxes/activity-types', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateTaxActivityType: (id: string, body: UpdateTaxActivityTypeInput) =>
    request<{ item: TaxActivityTypeDto }>(`/api/taxes/activity-types/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  listTaxPatents: () => request<{ items: TaxPatentDto[] }>('/api/taxes/patents'),

  createTaxPatent: (body: CreateTaxPatentInput) =>
    request<{ item: TaxPatentDto }>('/api/taxes/patents', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateTaxPatentStatus: (id: string, body: UpdateTaxPatentStatusInput) =>
    request<{ item: TaxPatentDto }>(`/api/taxes/patents/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  listTaxRegimeAssignments: () =>
    request<{ items: TaxRegimeAssignmentDto[] }>('/api/taxes/assignments'),

  createTaxRegimeAssignment: (body: CreateTaxRegimeAssignmentInput) =>
    request<{ item: TaxRegimeAssignmentDto }>('/api/taxes/assignments', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  closeTaxRegimeAssignment: (id: string, effectiveTo: string) =>
    request<{ id: string; effectiveTo: string }>(
      `/api/taxes/assignments/${encodeURIComponent(id)}/close`,
      {
        method: 'POST',
        body: JSON.stringify({ effectiveTo }),
      },
    ),

  listProductTaxAttributes: (params: {
    classificationStatus?: TaxClassificationStatus;
    productId?: string;
    categoryId?: string;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.classificationStatus) search.set('classificationStatus', params.classificationStatus);
    if (params.productId) search.set('productId', params.productId);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    const qs = search.toString();
    return request<{ items: ProductTaxAttributeDto[] }>(
      `/api/taxes/product-attributes${qs ? `?${qs}` : ''}`,
    );
  },

  createProductTaxAttribute: (body: CreateProductTaxAttributeInput) =>
    request<{ item: ProductTaxAttributeDto }>('/api/taxes/product-attributes', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listFfdReferenceRegistry: (params: {
    registryKind?: FfdRegistryKind;
    tagNumber?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.registryKind) search.set('registryKind', params.registryKind);
    if (params.tagNumber !== undefined) search.set('tagNumber', String(params.tagNumber));
    const qs = search.toString();
    return request<{ items: FfdReferenceEntryDto[] }>(
      `/api/taxes/ffd-registry${qs ? `?${qs}` : ''}`,
    );
  },

  createFfdReferenceEntry: (body: CreateFfdReferenceEntryInput) =>
    request<{ item: FfdReferenceEntryDto }>('/api/taxes/ffd-registry', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  previewTaxResolution: (body: TaxResolutionRequestInput) =>
    request<TaxResolutionResultDto>('/api/taxes/resolve', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  runPreFiscalValidation: (body: TaxResolutionRequestInput) =>
    request<PreFiscalValidationResultDto>('/api/taxes/pre-fiscal-validate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listPreFiscalValidationLogs: (params: {
    decision?: PreFiscalDecision;
    documentId?: string;
    limit?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.decision) search.set('decision', params.decision);
    if (params.documentId) search.set('documentId', params.documentId);
    if (params.limit !== undefined) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: PreFiscalValidationLogDto[] }>(
      `/api/taxes/validation-logs${qs ? `?${qs}` : ''}`,
    );
  },

  confirmNeedsReviewValidation: (logId: string, body: ConfirmNeedsReviewInput) =>
    request<{ item: PreFiscalValidationLogDto }>(
      `/api/taxes/validation-logs/${encodeURIComponent(logId)}/confirm-review`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  // --- Stage 4D.1: Tax Periods, Events, Registers, Reconciliations & NPD ---
  listTaxPeriods: () => request<{ items: TaxPeriodDto[] }>('/api/taxes/periods'),

  createTaxPeriod: (body: {
    periodType: TaxPeriodType;
    periodCode: string;
    dateFrom: string;
    dateTo: string;
  }) =>
    request<{ item: TaxPeriodDto }>('/api/taxes/periods', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  transitionTaxPeriod: (
    periodId: string,
    body: { action: 'close' | 'lock' | 'reopen'; reason?: string },
  ) =>
    request<{ item: TaxPeriodDto }>(
      `/api/taxes/periods/${encodeURIComponent(periodId)}/transition`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  listTaxEvents: (params: { dateFrom?: string; dateTo?: string; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (params.dateFrom) q.set('dateFrom', params.dateFrom);
    if (params.dateTo) q.set('dateTo', params.dateTo);
    if (params.limit) q.set('limit', String(params.limit));
    const qs = q.toString();
    return request<{ items: TaxEventDto[] }>(`/api/taxes/events${qs ? `?${qs}` : ''}`);
  },

  ingestTaxEvents: (body: { taxPeriodId: string; dateFrom?: string; dateTo?: string }) =>
    request<{ inserted: number; skipped: number }>('/api/taxes/events/ingest', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  runTaxCalculation: (body: {
    taxPeriodId: string;
    runKind?: 'regular' | 'recalculation' | 'correction' | 'patent_loss_recalc';
    reason?: string;
  }) =>
    request<{ run: TaxCalculationRunDto; registers: TaxRegisterDto[] }>(
      '/api/taxes/calculations/run',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  listTaxRegisters: (periodId: string) =>
    request<{ items: TaxRegisterDto[] }>(
      `/api/taxes/periods/${encodeURIComponent(periodId)}/registers`,
    ),

  getTaxRegisterEntries: (registerId: string) =>
    request<{ register: TaxRegisterDto; entries: TaxRegisterEntryDto[] }>(
      `/api/taxes/registers/${encodeURIComponent(registerId)}/entries`,
    ),

  exportTaxRegister: (registerId: string, format: 'csv' | 'json') =>
    requestText(
      `/api/taxes/registers/${encodeURIComponent(registerId)}/export?format=${format}`,
    ),

  listTaxReconciliations: (periodId: string) =>
    request<{ items: TaxReconciliationDto[] }>(
      `/api/taxes/periods/${encodeURIComponent(periodId)}/reconciliations`,
    ),

  runTaxReconciliations: (periodId: string) =>
    request<{ items: TaxReconciliationDto[] }>(
      `/api/taxes/periods/${encodeURIComponent(periodId)}/reconciliations/run`,
      { method: 'POST' },
    ),

  resolveTaxReconciliation: (id: string, resolutionNote: string) =>
    request<{ item: TaxReconciliationDto }>(
      `/api/taxes/reconciliations/${encodeURIComponent(id)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ resolutionNote }),
      },
    ),

  listNpdReceipts: () => request<{ items: NpdIncomeReceiptDto[] }>('/api/taxes/npd-receipts'),

  createNpdReceipt: (body: {
    sourceDocumentType: 'sale' | 'return';
    sourceDocumentId: string;
    counterpartyType: NpdCounterpartyType;
    operationAmount: string;
    paymentDate: string;
    isResaleGoods: boolean;
    note?: string | null;
  }) =>
    request<{ item: NpdIncomeReceiptDto }>('/api/taxes/npd-receipts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  registerNpdReceiptExternal: (
    id: string,
    body: { externalReceiptUuid: string; note?: string | null },
  ) =>
    request<{ item: NpdIncomeReceiptDto }>(
      `/api/taxes/npd-receipts/${encodeURIComponent(id)}/register`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  cancelNpdReceiptExternal: (id: string, cancelledReason: string) =>
    request<{ item: NpdIncomeReceiptDto }>(
      `/api/taxes/npd-receipts/${encodeURIComponent(id)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({ cancelledReason }),
      },
    ),

  // --- Stage 4B: POS + KKT / Fiscalization Contour (/api/v1/pos/*) ---

  getPosContext: (cashRegisterId?: string) => {
    const qs = cashRegisterId ? `?cashRegisterId=${encodeURIComponent(cashRegisterId)}` : '';
    return request<PosWorkspaceContextResponse>(`/api/v1/pos/context${qs}`);
  },

  searchPosProducts: (params: { warehouseId: string; q?: string; limit?: number }) => {
    const search = new URLSearchParams();
    search.set('warehouseId', params.warehouseId);
    if (params.q !== undefined) search.set('q', params.q);
    if (params.limit) search.set('limit', String(params.limit));
    return request<{ items: SalesProductSearchItemDto[] }>(
      `/api/v1/pos/products/search?${search.toString()}`,
    );
  },

  getPosRelatedProducts: (params: {
    warehouseId?: string;
    productIds?: string[];
    limit?: number;
  }) => {
    const search = new URLSearchParams();
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
    if (params.productIds && params.productIds.length > 0) {
      search.set('productIds', params.productIds.join(','));
    }
    if (params.limit) search.set('limit', String(params.limit));
    return request<{ items: PosRelatedProductItemDto[] }>(
      `/api/v1/pos/products/related?${search.toString()}`,
    );
  },

  searchPosCustomers: (params: { q?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.q !== undefined) search.set('q', params.q);
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: SalesCustomerSearchItemDto[] }>(
      `/api/v1/pos/customers/search${qs ? `?${qs}` : ''}`,
    );
  },

  getPosReturnableSale: (saleId: string) =>
    request<ReturnableSaleDetailDto>(
      `/api/v1/pos/sales/${encodeURIComponent(saleId)}/returnable`,
    ),

  listPosRegisters: () => request<{ items: CashRegisterDto[] }>('/api/v1/pos/registers'),

  createPosRegister: (body: CreateCashRegisterInput) =>
    request<{ register: CashRegisterDto }>('/api/v1/pos/registers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updatePosRegister: (id: string, body: UpdateCashRegisterInput) =>
    request<{ register: CashRegisterDto }>(`/api/v1/pos/registers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  listKktRegistrations: (params: { cashRegisterId?: string; status?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.cashRegisterId) search.set('cashRegisterId', params.cashRegisterId);
    if (params.status) search.set('status', params.status);
    const qs = search.toString();
    return request<{ items: KktRegistrationDto[] }>(
      `/api/v1/pos/kkt-registrations${qs ? `?${qs}` : ''}`,
    );
  },

  createKktRegistration: (body: CreateKktRegistrationInput) =>
    request<{ registration: KktRegistrationDto }>('/api/v1/pos/kkt-registrations', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateKktRegistration: (id: string, body: UpdateKktRegistrationInput) =>
    request<{ registration: KktRegistrationDto }>(
      `/api/v1/pos/kkt-registrations/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    ),

  checkKktHealth: (id: string) =>
    request<{
      registration: KktRegistrationDto;
      health: {
        status: 'online' | 'offline' | 'error' | 'not_configured';
        message: string;
        checkedAt: string;
      };
    }>(`/api/v1/pos/kkt-registrations/${encodeURIComponent(id)}/health-check`, {
      method: 'POST',
    }),

  listPosShifts: (params: { cashRegisterId?: string; status?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.cashRegisterId) search.set('cashRegisterId', params.cashRegisterId);
    if (params.status) search.set('status', params.status);
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: CashShiftDto[] }>(`/api/v1/pos/shifts${qs ? `?${qs}` : ''}`);
  },

  getPosShiftDetail: (id: string) =>
    request<{ shift: CashShiftDto }>(`/api/v1/pos/shifts/${encodeURIComponent(id)}`),

  openPosShift: (body: OpenCashShiftInput) =>
    request<{ shift: CashShiftDto; idempotentReplay: boolean; kktNotice: string | null }>(
      '/api/v1/pos/shifts/open',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  addPosShiftOperation: (shiftId: string, body: CreateCashShiftOperationInput) =>
    request<{ operation: CashShiftOperationDto; shift: CashShiftDto; idempotentReplay: boolean }>(
      `/api/v1/pos/shifts/${encodeURIComponent(shiftId)}/operations`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  closePosShift: (shiftId: string, body: CloseCashShiftInput) =>
    request<{ shift: CashShiftDto; kktNotice: string | null }>(
      `/api/v1/pos/shifts/${encodeURIComponent(shiftId)}/close`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  listPosOperations: (params: {
    fiscalFilter?: PosOperationFiscalFilter;
    documentType?: 'all' | 'sale' | 'return';
    cashShiftId?: string;
    search?: string;
    limit?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.fiscalFilter) search.set('fiscalFilter', params.fiscalFilter);
    if (params.documentType) search.set('documentType', params.documentType);
    if (params.cashShiftId) search.set('cashShiftId', params.cashShiftId);
    if (params.search && params.search.trim()) search.set('search', params.search.trim());
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: PosOperationListItemDto[] }>(
      `/api/v1/pos/operations${qs ? `?${qs}` : ''}`,
    );
  },

  checkoutPosSale: (body: PosCheckoutSaleInput) =>
    request<PosCheckoutResultDto>('/api/v1/pos/checkout/sale', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  checkoutPosReturn: (body: PosCheckoutReturnInput) =>
    request<PosCheckoutResultDto>('/api/v1/pos/checkout/return', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  dispatchPosFiscal: (body: FiscalizeExistingDocumentInput) =>
    request<{
      receipt: FiscalReceiptDto;
      latestAttempt: FiscalAttemptDto | null;
      preFiscalValidation: PreFiscalValidationResultDto | null;
      fiscalNotice: string | null;
      idempotentReplay: boolean;
    }>('/api/v1/pos/fiscal/dispatch', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listFiscalReceipts: (params: {
    status?: string;
    documentType?: string;
    cashShiftId?: string;
    onlyReconciliationQueue?: boolean;
    limit?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.status) search.set('status', params.status);
    if (params.documentType) search.set('documentType', params.documentType);
    if (params.cashShiftId) search.set('cashShiftId', params.cashShiftId);
    if (params.onlyReconciliationQueue) search.set('onlyReconciliationQueue', 'true');
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: FiscalReceiptDto[] }>(
      `/api/v1/pos/fiscal/receipts${qs ? `?${qs}` : ''}`,
    );
  },

  getFiscalReceiptDetail: (id: string) =>
    request<{ receipt: FiscalReceiptDto }>(
      `/api/v1/pos/fiscal/receipts/${encodeURIComponent(id)}`,
    ),

  retryFiscalReceipt: (id: string, body: RetryFiscalReceiptInput) =>
    request<{
      receipt: FiscalReceiptDto;
      latestAttempt: FiscalAttemptDto | null;
      fiscalNotice: string | null;
    }>(`/api/v1/pos/fiscal/receipts/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  reconcileFiscalAttempt: (attemptId: string, body: ReconcileFiscalAttemptInput) =>
    request<{ receipt: FiscalReceiptDto }>(
      `/api/v1/pos/fiscal/attempts/${encodeURIComponent(attemptId)}/reconcile`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  queryFiscalAttemptStatus: (attemptId: string) =>
    request<{
      receipt: FiscalReceiptDto;
      queriedState: string;
      message: string;
    }>(`/api/v1/pos/fiscal/attempts/${encodeURIComponent(attemptId)}/query-status`, {
      method: 'POST',
    }),

  // --- Stage 4C: Financial Management Contour (/api/finance/*) ---

  getFinanceOverview: (params: { dateFrom?: string; dateTo?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    const qs = search.toString();
    return request<FinanceOverviewDto>(`/api/finance/overview${qs ? `?${qs}` : ''}`);
  },

  getFinanceCashflow: (params: {
    dateFrom?: string;
    dateTo?: string;
    granularity?: CashflowGranularity;
    accountId?: string;
    categoryId?: string;
    counterpartyType?: FinancialCounterpartyType;
    direction?: PaymentDirection;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.granularity) search.set('granularity', params.granularity);
    if (params.accountId) search.set('accountId', params.accountId);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.counterpartyType) search.set('counterpartyType', params.counterpartyType);
    if (params.direction) search.set('direction', params.direction);
    const qs = search.toString();
    return request<CashflowReportDto>(`/api/finance/cashflow${qs ? `?${qs}` : ''}`);
  },

  getFinanceProfitLoss: (params: {
    dateFrom?: string;
    dateTo?: string;
    source?: 'all' | 'erp' | 'cloudshop';
  } = {}) => {
    const search = new URLSearchParams();
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.source) search.set('source', params.source);
    const qs = search.toString();
    return request<ManagementProfitLossDto>(`/api/finance/profit-loss${qs ? `?${qs}` : ''}`);
  },

  listFinanceAccounts: (params: {
    includeArchived?: boolean;
    accountType?: FinancialAccountType;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.includeArchived) search.set('includeArchived', 'true');
    if (params.accountType) search.set('accountType', params.accountType);
    const qs = search.toString();
    return request<{ items: FinancialAccountDto[] }>(`/api/finance/accounts${qs ? `?${qs}` : ''}`);
  },

  createFinanceAccount: (body: {
    code: string;
    name: string;
    accountType: FinancialAccountType;
    currency?: string;
    openingBalance?: string;
    openingBalanceDate?: string | null;
    openingBalanceConfirmed?: boolean;
    linkedCashRegisterId?: string | null;
    bankName?: string | null;
    accountNumberLast4?: string | null;
    acquiringFeeRatePct?: string | null;
    acquiringFeeFixed?: string | null;
    notes?: string | null;
  }) =>
    request<FinancialAccountDto>('/api/finance/accounts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateFinanceAccount: (
    id: string,
    body: {
      expectedVersion: number;
      name?: string;
      linkedCashRegisterId?: string | null;
      bankName?: string | null;
      accountNumberLast4?: string | null;
      acquiringFeeRatePct?: string | null;
      acquiringFeeFixed?: string | null;
      notes?: string | null;
    },
  ) =>
    request<FinancialAccountDto>(`/api/finance/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  archiveFinanceAccount: (id: string, body: { expectedVersion: number; reason: string }) =>
    request<FinancialAccountDto>(`/api/finance/accounts/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  restoreFinanceAccount: (id: string, expectedVersion: number) =>
    request<FinancialAccountDto>(`/api/finance/accounts/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ expectedVersion }),
    }),

  listFinanceCategories: (params: {
    includeArchived?: boolean;
    kind?: FinancialCategoryKind;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.includeArchived) search.set('includeArchived', 'true');
    if (params.kind) search.set('kind', params.kind);
    const qs = search.toString();
    return request<{ items: FinancialCategoryDto[] }>(
      `/api/finance/categories${qs ? `?${qs}` : ''}`,
    );
  },

  createFinanceCategory: (body: {
    code: string;
    name: string;
    kind: FinancialCategoryKind;
    categoryGroup: FinancialCategoryGroup;
    parentId?: string | null;
    isOperating?: boolean;
  }) =>
    request<FinancialCategoryDto>('/api/finance/categories', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateFinanceCategory: (
    id: string,
    body: {
      expectedVersion: number;
      name?: string;
      categoryGroup?: FinancialCategoryGroup;
      isOperating?: boolean;
    },
  ) =>
    request<FinancialCategoryDto>(`/api/finance/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  archiveFinanceCategory: (id: string, expectedVersion: number) =>
    request<FinancialCategoryDto>(`/api/finance/categories/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      body: JSON.stringify({ expectedVersion }),
    }),

  listFinancePosBridge: (params: { onlyUnsettled?: boolean; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.onlyUnsettled) search.set('onlyUnsettled', 'true');
    if (params.limit) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<{ items: PosBridgeTransactionDto[] }>(
      `/api/finance/pos-bridge${qs ? `?${qs}` : ''}`,
    );
  },

  listFinancePayments: (params: {
    page?: number;
    pageSize?: number;
    direction?: PaymentDirection;
    status?: PaymentStatus;
    accountId?: string;
    categoryId?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    if (params.direction) search.set('direction', params.direction);
    if (params.status) search.set('status', params.status);
    if (params.accountId) search.set('accountId', params.accountId);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.search?.trim()) search.set('search', params.search.trim());
    const qs = search.toString();
    return request<PaginatedFinanceResponse<PaymentDto>>(
      `/api/finance/payments${qs ? `?${qs}` : ''}`,
    );
  },

  getFinancePaymentDetail: (id: string) =>
    request<PaymentDetailDto>(`/api/finance/payments/${encodeURIComponent(id)}`),

  createFinancePayment: (body: {
    direction: PaymentDirection;
    accountId: string;
    toAccountId?: string | null;
    paymentMethod: FinancePaymentMethod;
    amount: string;
    grossAmount?: string | null;
    acquiringFeeAmount?: string | null;
    acquiringFeeStatus?: AcquiringFeeStatus;
    acquiringFeeRatePct?: string | null;
    posPaymentTransactionId?: string | null;
    cashShiftId?: string | null;
    paymentDate: string;
    counterpartyType?: FinancialCounterpartyType | null;
    counterpartyId?: string | null;
    counterpartyNameSnapshot?: string | null;
    categoryId?: string | null;
    purpose?: string | null;
    sourceDocumentType?: ObligationSourceDocumentType | null;
    sourceDocumentId?: string | null;
    comment?: string | null;
    idempotencyKey?: string;
    postImmediately?: boolean;
    allocations?: Array<{ obligationId: string; allocatedAmount: string }>;
  }) =>
    request<{ payment: PaymentDetailDto; idempotentReplay: boolean }>('/api/finance/payments', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  postFinancePayment: (id: string, expectedVersion: number) =>
    request<PaymentDetailDto>(`/api/finance/payments/${encodeURIComponent(id)}/post`, {
      method: 'POST',
      body: JSON.stringify({ expectedVersion }),
    }),

  cancelFinancePayment: (id: string, body: { expectedVersion: number; reason: string }) =>
    request<PaymentDetailDto>(`/api/finance/payments/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listFinanceAllocations: (params: {
    paymentId?: string;
    obligationId?: string;
    includeReversed?: boolean;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.paymentId) search.set('paymentId', params.paymentId);
    if (params.obligationId) search.set('obligationId', params.obligationId);
    if (params.includeReversed) search.set('includeReversed', 'true');
    const qs = search.toString();
    return request<{ items: PaymentAllocationDto[] }>(
      `/api/finance/allocations${qs ? `?${qs}` : ''}`,
    );
  },

  createFinanceAllocation: (body: {
    paymentId: string;
    obligationId: string;
    allocatedAmount: string;
  }) =>
    request<PaymentAllocationDto>('/api/finance/allocations', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  reverseFinanceAllocation: (id: string, reason: string) =>
    request<PaymentAllocationDto>(`/api/finance/allocations/${encodeURIComponent(id)}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  listFinanceObligations: (params: {
    obligationType?: FinancialObligationType;
    counterpartyType?: FinancialCounterpartyType;
    counterpartyId?: string;
    status?: FinancialObligationStatus;
    overdueOnly?: boolean;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.obligationType) search.set('obligationType', params.obligationType);
    if (params.counterpartyType) search.set('counterpartyType', params.counterpartyType);
    if (params.counterpartyId) search.set('counterpartyId', params.counterpartyId);
    if (params.status) search.set('status', params.status);
    if (params.overdueOnly) search.set('overdueOnly', 'true');
    if (params.search?.trim()) search.set('search', params.search.trim());
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<PaginatedFinanceResponse<FinancialObligationDto>>(
      `/api/finance/obligations${qs ? `?${qs}` : ''}`,
    );
  },

  getFinanceObligationDetail: (id: string) =>
    request<FinancialObligationDetailDto>(`/api/finance/obligations/${encodeURIComponent(id)}`),

  createFinanceObligation: (body: {
    obligationType: FinancialObligationType;
    counterpartyType: FinancialCounterpartyType;
    counterpartyId?: string | null;
    counterpartyNameSnapshot: string;
    sourceDocumentType?: ObligationSourceDocumentType;
    sourceDocumentId?: string | null;
    amountTotal: string;
    occurredAt: string;
    dueDate?: string | null;
    comment?: string | null;
    idempotencyKey?: string;
  }) =>
    request<FinancialObligationDto>('/api/finance/obligations', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  cancelFinanceObligation: (id: string, body: { expectedVersion: number; reason: string }) =>
    request<FinancialObligationDto>(`/api/finance/obligations/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  syncFinanceObligations: (body: { dateFrom?: string; dateTo?: string; limit?: number } = {}) =>
    request<FinanceSyncResultDto>('/api/finance/obligations/sync', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listFinanceEntries: (params: {
    entryType?: FinancialEntryType;
    valuationStatus?: FinancialValuationStatus;
    source?: 'erp' | 'cloudshop';
    dateFrom?: string;
    dateTo?: string;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.entryType) search.set('entryType', params.entryType);
    if (params.valuationStatus) search.set('valuationStatus', params.valuationStatus);
    if (params.source) search.set('source', params.source);
    if (params.dateFrom) search.set('dateFrom', params.dateFrom);
    if (params.dateTo) search.set('dateTo', params.dateTo);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<PaginatedFinanceResponse<FinancialEntryDto>>(
      `/api/finance/entries${qs ? `?${qs}` : ''}`,
    );
  },

  createFinanceEntry: (body: {
    entryDate: string;
    entryType: 'operating_expense' | 'other_income' | 'other_expense' | 'acquiring_fee';
    valuationStatus?: 'factual' | 'estimated_not_accounting';
    categoryId: string;
    amount: string;
    comment: string;
    idempotencyKey?: string;
  }) =>
    request<FinancialEntryDto>('/api/finance/entries', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  reverseFinanceEntry: (id: string, reason: string) =>
    request<FinancialEntryDto>(`/api/finance/entries/${encodeURIComponent(id)}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  syncFinanceEntries: (body: { dateFrom?: string; dateTo?: string; limit?: number } = {}) =>
    request<FinanceSyncResultDto>('/api/finance/entries/sync', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // --- Stage 4C.2: Executive Dashboard, Events & Notifications ---
  getDashboardSummary: () =>
    request<import('../../../shared/dashboard.ts').DashboardSummaryResponse>('/api/dashboard/summary'),

  getDashboardSales: (params: {
    period: import('../../../shared/dashboard.ts').DashboardPeriodKey;
    from?: string;
    to?: string;
    includePreCutoverTests?: boolean;
  }) => {
    const search = new URLSearchParams();
    search.set('period', params.period);
    if (params.from) search.set('from', params.from);
    if (params.to) search.set('to', params.to);
    if (params.includePreCutoverTests !== undefined) {
      search.set('includePreCutoverTests', String(params.includePreCutoverTests));
    }
    return request<import('../../../shared/dashboard.ts').DashboardSalesResponse>(
      `/api/dashboard/sales?${search.toString()}`,
    );
  },

  getDashboardPosSummary: () =>
    request<import('../../../shared/dashboard.ts').DashboardPosSummaryResponse>(
      '/api/dashboard/pos-summary',
    ),

  getDashboardSettings: () =>
    request<import('../../../shared/dashboard.ts').DashboardSettingsResponse>(
      '/api/dashboard/settings',
    ),

  patchDashboardSettings: (body: {
    widgetVisibility?: Record<string, boolean>;
    widgetOrder?: import('../../../shared/dashboard.ts').DashboardWidgetId[];
    preferences?: import('../../../shared/dashboard.ts').DashboardPreferences;
    expectedVersion?: number;
  }) =>
    request<import('../../../shared/dashboard.ts').DashboardSettingsResponse>(
      '/api/dashboard/settings',
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    ),

  patchOrgDashboardSettings: (widgetVisibility: Record<string, boolean>) =>
    request<import('../../../shared/dashboard.ts').DashboardSettingsResponse>(
      '/api/dashboard/org-settings',
      {
        method: 'PATCH',
        body: JSON.stringify({ widgetVisibility }),
      },
    ),

  getDashboardEvents: (params: {
    bucket?: import('../../../shared/dashboard.ts').DashboardEventBucket;
    category?: import('../../../shared/dashboard.ts').DashboardEventCategoryId;
    source?: import('../../../shared/dashboard.ts').DashboardEventSource;
    severity?: import('../../../shared/dashboard.ts').DashboardEventSeverity;
    search?: string;
    from?: string;
    to?: string;
    includeAudit?: boolean;
    grouped?: boolean;
    limit?: number;
    offset?: number;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.bucket) search.set('bucket', params.bucket);
    if (params.category) search.set('category', params.category);
    if (params.source) search.set('source', params.source);
    if (params.severity) search.set('severity', params.severity);
    if (params.search) search.set('search', params.search);
    if (params.from) search.set('from', params.from);
    if (params.to) search.set('to', params.to);
    if (params.includeAudit !== undefined) search.set('includeAudit', String(params.includeAudit));
    if (params.grouped !== undefined) search.set('grouped', String(params.grouped));
    if (params.limit !== undefined) search.set('limit', String(params.limit));
    if (params.offset !== undefined) search.set('offset', String(params.offset));
    const qs = search.toString();
    return request<import('../../../shared/dashboard.ts').DashboardEventsResponse>(
      `/api/events${qs ? `?${qs}` : ''}`,
    );
  },

  deferDashboardEventTomorrow: (eventKey: string, reason?: string) =>
    request<{ eventKey: string; deferredUntilDate: string }>(
      `/api/events/${encodeURIComponent(eventKey)}/defer-tomorrow`,
      {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      },
    ),

  clearDashboardEventDefer: (eventKey: string) =>
    request<{ eventKey: string; cleared: true }>(
      `/api/events/${encodeURIComponent(eventKey)}/defer`,
      {
        method: 'DELETE',
      },
    ),

  getNotifications: (params: { filter?: 'all' | 'unread' | 'critical'; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.filter) search.set('filter', params.filter);
    if (params.limit !== undefined) search.set('limit', String(params.limit));
    const qs = search.toString();
    return request<import('../../../shared/dashboard.ts').NotificationsListResponse>(
      `/api/notifications${qs ? `?${qs}` : ''}`,
    );
  },

  getUnreadNotificationsCount: () =>
    request<{ unreadCount: number; criticalCount: number }>('/api/notifications/unread-count'),

  markNotificationRead: (notificationKey: string) =>
    request<{ notificationKey: string; state: string }>(
      `/api/notifications/${encodeURIComponent(notificationKey)}/read`,
      { method: 'POST' },
    ),

  dismissNotification: (notificationKey: string) =>
    request<{ notificationKey: string; state: string }>(
      `/api/notifications/${encodeURIComponent(notificationKey)}/dismiss`,
      { method: 'POST' },
    ),

  markAllNotificationsRead: () =>
    request<{ updatedCount: number }>('/api/notifications/read-all', { method: 'POST' }),
};

