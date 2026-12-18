import type {
  ApiErrorEnvelope,
  AuditLogItem,
  AuthSessionResponse,
  AuthUser,
  BackgroundJobItem,
  BackgroundJobStatus,
  BootstrapAdminInput,
  BootstrapStatusResponse,
  CatalogFiltersResponse,
  CatalogProductDetailResponse,
  CatalogProductsListResponse,
  CatalogSortBy,
  CatalogStatusFilter,
  CustomerActivityFilter,
  CustomerContactFilter,
  CustomerDetailResponse,
  CustomerSortBy,
  CustomersListResponse,
  CustomersSummaryResponse,
  CustomerStatusFilter,
  DocumentDetailResponse,
  DocumentScope,
  DocumentSortBy,
  DocumentsListResponse,
  DocumentsSummaryResponse,
  DocumentStatus,
  DocumentType,
  EmployeeSummary,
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
  LoginInput,
  MovementDirectionFilter,
  SortDirection,
  StockMovementType,
  SupplierDetailResponse,
  SupplierOriginFilter,
  SupplierSortBy,
  SuppliersListResponse,
  SuppliersSummaryResponse,
  SupplierStatusFilter,
  SyncRunStatus,
  SystemOverviewResponse,
  SystemSettingItem,
  WorkerHealthResponse,
} from '../../../shared/index.ts';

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

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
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

  const text = await response.text();
  const data = text ? (JSON.parse(text) as unknown) : null;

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

export interface CatalogProductsRequestParams {
  q?: string;
  status?: CatalogStatusFilter;
  categoryId?: string;
  tagId?: string;
  sortBy?: CatalogSortBy;
  sortDir?: SortDirection;
  page?: number;
  pageSize?: number;
}

export interface InventoryBalancesRequestParams {
  q?: string;
  warehouseId?: string;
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

  getCatalogFilters: () => request<CatalogFiltersResponse>('/api/products/filters'),

  getCatalogProducts: (params: CatalogProductsRequestParams = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.status) search.set('status', params.status);
    if (params.categoryId) search.set('categoryId', params.categoryId);
    if (params.tagId) search.set('tagId', params.tagId);
    if (params.sortBy) search.set('sortBy', params.sortBy);
    if (params.sortDir) search.set('sortDir', params.sortDir);
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return request<CatalogProductsListResponse>(`/api/products${qs ? `?${qs}` : ''}`);
  },

  getCatalogProductDetail: (id: string) =>
    request<CatalogProductDetailResponse>(`/api/products/${encodeURIComponent(id)}`),

  getInventorySummary: () => request<InventorySummaryResponse>('/api/inventory/summary'),

  getInventoryBalances: (params: InventoryBalancesRequestParams = {}) => {
    const search = new URLSearchParams();
    if (params.q && params.q.trim()) search.set('q', params.q.trim());
    if (params.warehouseId) search.set('warehouseId', params.warehouseId);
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
};
