import type { CloudShopRouteTemplate } from './security.ts';
import type { CloudShopRateLimiter } from './rate-limiter.ts';

export type CloudShopDateInput = string | Date;

export interface CloudShopCompanyCurrency {
  code?: string;
  symbol?: string;
  [key: string]: unknown;
}

export interface CloudShopCompanyOwner {
  id?: string;
  type?: string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  [key: string]: unknown;
}

export interface CloudShopCompanySettingsCompany {
  name?: string | null;
  email?: string | null;
  phones?: string[] | null;
  country?: string | null;
  currency_iso?: string | null;
  currency?: string | null;
  timezone?: number | null;
  daily_email_report?: boolean | null;
  ecom_invite_accepted?: unknown;
  [key: string]: unknown;
}

export interface CloudShopCompanySettings {
  company?: CloudShopCompanySettingsCompany | null;
  [key: string]: unknown;
}

export interface CloudShopCompany {
  id: string;
  plan?: string | null;
  email?: string | null;
  contacts?: Record<string, unknown> | null;
  settings?: CloudShopCompanySettings | null;
  name?: string | null;
  country?: string | null;
  currency?: CloudShopCompanyCurrency | string | null;
  currency_iso?: string | null;
  timezone?: number | null;
  invited?: number | null;
  currentUser?: CloudShopCompanyOwner | null;
  [key: string]: unknown;
}

export interface CloudShopCompanyStatistic {
  catalog?: number;
  stores?: number;
  registers?: number;
  clients?: number;
  suppliers?: number;
  staff?: number;
  ecommerce?: boolean;
  [key: string]: unknown;
}

export interface CloudShopStore {
  id: string;
  uuid?: string | null;
  name?: string;
  address?: string | null;
  [key: string]: unknown;
}

export interface CloudShopStoresEnvelope {
  status: boolean;
  shops: CloudShopStore[];
  [key: string]: unknown;
}

export interface CloudShopStoreEnvelope {
  status: boolean;
  shop: CloudShopStore;
  [key: string]: unknown;
}

export interface CloudShopProductOptions {
  id?: string;
  uuid?: string | null;
  name?: string;
  description?: string | null;
  [key: string]: unknown;
}

export interface CloudShopProductVariation {
  id?: string;
  name?: string;
  property?: Array<{ key?: string; value?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface CloudShopProductDimensions {
  length?: number | null;
  width?: number | null;
  height?: number | null;
  [key: string]: unknown;
}

/**
 * Raw CloudShop PHP serialization returns either an object keyed by store ID
 * or an empty array `[]` when stock is absent.
 */
export type CloudShopProductStock = Record<string, number> | [];

export interface CloudShopProduct {
  id: string;
  published_at?: string | null;
  updated_at?: string | null;
  options?: CloudShopProductOptions | null;
  is_variable?: boolean;
  variation?: CloudShopProductVariation | null;
  sku?: string | null;
  barcode?: string | null;
  code?: string | null;
  weight?: number | null;
  unit?: string | null;
  plu_code?: string | null;
  dimensions?: CloudShopProductDimensions | null;
  price?: number | null;
  discount?: number | null;
  stock?: CloudShopProductStock | null;
  store_prices?: unknown[];
  in_stock?: boolean;
  tags?: string[];
  category_id?: string | null;
  img?: string[];
  components?: unknown[];
  packs?: unknown[];
  [key: string]: unknown;
}

export interface CloudShopCategory {
  id?: string;
  _id?: string;
  name?: string;
  parent_id?: string | null;
  [key: string]: unknown;
}

export interface CloudShopDocumentTimeline {
  created_at?: string | null;
  updated_at?: string | null;
  processed_at?: string | null;
  [key: string]: unknown;
}

export interface CloudShopDocumentParty {
  id?: string;
  name?: string | null;
  type?: string | null;
  kind?: string | null;
  [key: string]: unknown;
}

export interface CloudShopDocumentPaymentTerms {
  paid?: boolean;
  underpayment?: boolean;
  overpayment?: boolean;
  orders_sum?: number;
  [key: string]: unknown;
}

export interface CloudShopDocumentOrder {
  id?: string;
  number?: number | string | null;
  type?: string;
  status?: boolean | string | null;
  sign?: number;
  sum?: number | string;
  date?: string | null;
  cash?: boolean | null;
  _store?: string | null;
  legacy_order?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface CloudShopDocumentReferences {
  store?: string | null;
  shift_id?: string | null;
  register_id?: string | null;
  contragent_ref?: string | null;
  hash?: string | null;
  app?: string | null;
  [key: string]: unknown;
}

export interface CloudShopDocumentLineItem {
  id?: string;
  quantity?: number;
  price?: number;
  discount?: number;
  total_price?: number;
  legacy_line?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface CloudShopInventoryMovement {
  id?: string;
  qty?: number;
  qty_before?: number | null;
  qty_after?: number | null;
  price?: number | null;
  cost?: number | null;
  stock?: Record<string, number> | [] | null;
  user_id?: string | null;
  [key: string]: unknown;
}

export interface CloudShopDocument {
  id: string;
  uuid?: string | null;
  number?: string | null;
  status?: string | null;
  financial_status?: string | null;
  tags?: string | string[] | null;
  total_price?: number | null;
  discount?: number | null;
  note?: string | null;
  timeline?: CloudShopDocumentTimeline | null;
  customer?: CloudShopDocumentParty | null;
  source?: CloudShopDocumentParty | null;
  destination?: CloudShopDocumentParty | null;
  payment_terms?: CloudShopDocumentPaymentTerms | null;
  orders?: CloudShopDocumentOrder[];
  references?: CloudShopDocumentReferences | null;
  line_items?: CloudShopDocumentLineItem[];
  inventory_movements?: CloudShopInventoryMovement[];
  [key: string]: unknown;
}

export interface CloudShopCustomerBilling {
  id?: string;
  name?: string | null;
  email?: string[];
  phone?: string[];
  [key: string]: unknown;
}

export interface CloudShopCustomerLoyalty {
  type?: string | null;
  bonus_balance?: number;
  bonus_spent?: number;
  cashback_rate?: number;
  [key: string]: unknown;
}

export interface CloudShopCustomer {
  id: string;
  uuid?: string | null;
  date_created?: string | null;
  date_modified?: string | null;
  name?: string | null;
  emails?: string[];
  sex?: string | null;
  birthday?: string | null;
  discount?: number | null;
  billing?: CloudShopCustomerBilling | null;
  loyalty?: CloudShopCustomerLoyalty | null;
  [key: string]: unknown;
}

export interface CloudShopPaginationParams {
  limit?: number;
  offset?: number;
}

export interface CloudShopProductUpdatesParams {
  start_time?: CloudShopDateInput;
}

export interface CloudShopDocumentRangeParams {
  time_start?: CloudShopDateInput;
  time_end?: CloudShopDateInput;
  limit?: number;
  offset?: number;
  deleted?: boolean;
}

export interface CloudShopSalesDocumentsParams extends CloudShopDocumentRangeParams {
  include_inventory_movements?: boolean;
}

export type CloudShopReturnDocumentType = 'sales' | 'purchases';

export interface CloudShopReturnDocumentsParams extends CloudShopDocumentRangeParams {
  type: CloudShopReturnDocumentType;
}

export interface CloudShopCustomersParams extends CloudShopPaginationParams {
  has_debt?: boolean;
}

export interface CloudShopRawRequestOptions {
  method?: string;
  path: string;
  query?: Record<string, string>;
}

export interface CloudShopResponseMeta {
  route: CloudShopRouteTemplate;
  exactPath: string;
  statusCode: number;
  durationMs: number;
  bytesReceived: number;
  rateLimitLimit: number | null;
  rateLimitRemaining: number | null;
}

export interface CloudShopApiResponse<T> {
  data: T;
  meta: CloudShopResponseMeta;
}

export interface CloudShopTransportRequest {
  method: 'GET';
  url: URL;
  headers: Record<string, string>;
  signal: AbortSignal;
  redirect: 'manual';
}

export type CloudShopHttpTransport = (request: CloudShopTransportRequest) => Promise<Response>;

export interface CloudShopClientOptions {
  apiToken?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  rateLimiter?: CloudShopRateLimiter;
  transport?: CloudShopHttpTransport;
}
