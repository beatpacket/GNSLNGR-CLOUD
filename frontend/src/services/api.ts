import type {
  ApiErrorEnvelope,
  AuditLogItem,
  AuthSessionResponse,
  AuthUser,
  BackgroundJobItem,
  BootstrapAdminInput,
  BootstrapStatusResponse,
  CatalogFiltersResponse,
  CatalogProductDetailResponse,
  CatalogProductsListResponse,
  CatalogSortBy,
  CatalogStatusFilter,
  EmployeeSummary,
  LoginInput,
  SortDirection,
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
};
