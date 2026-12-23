import { sql } from 'drizzle-orm';
import type {
  CustomerDuplicateCandidateDto,
  CustomerExternalLinkItem,
  CustomerListItem,
  CustomerOperationHistoryItem,
  CustomerPurchasedProductItem,
  CustomersQueryInput,
  DocumentStatus,
} from '../../../shared/index.ts';
import { normalizeCustomerPhoneInput } from '../../../shared/index.ts';
import { pool, type DbExecutor } from '../infrastructure/database/pool.ts';

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toNullableDateStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export interface CustomersSummaryRaw {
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
}

export interface CustomerDetailRow {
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
  salesCount: number;
  returnsCount: number;
  salesTotal: string | null;
  firstSaleAt: string | null;
  lastSaleAt: string | null;
}

export async function getCustomersSummaryRepo(): Promise<CustomersSummaryRaw> {
  const [customerAgg, salesAgg] = await Promise.all([
    pool.query<{
      total_customers: number;
      active_customers: number;
      archived_customers: number;
      merged_customers: number;
      inactive_customers: number;
      with_phone: number;
      with_email: number;
      with_sales: number;
    }>(`
      WITH cust_sales AS (
        SELECT DISTINCT customer_id
        FROM sales
        WHERE customer_id IS NOT NULL
          AND status = 'posted'
      )
      SELECT
        count(*)::int AS total_customers,
        count(*) FILTER (WHERE c.is_active = true AND c.merged_into_customer_id IS NULL)::int AS active_customers,
        count(*) FILTER (WHERE c.is_active = false AND c.merged_into_customer_id IS NULL)::int AS archived_customers,
        count(*) FILTER (WHERE c.merged_into_customer_id IS NOT NULL)::int AS merged_customers,
        count(*) FILTER (WHERE c.is_active = false)::int AS inactive_customers,
        count(*) FILTER (WHERE c.phone_normalized IS NOT NULL AND btrim(c.phone_normalized) <> '')::int AS with_phone,
        count(*) FILTER (WHERE c.email IS NOT NULL AND btrim(c.email) <> '')::int AS with_email,
        count(*) FILTER (WHERE cs.customer_id IS NOT NULL)::int AS with_sales
      FROM customers c
      LEFT JOIN cust_sales cs ON cs.customer_id = c.id
    `),
    pool.query<{
      total_sales: number;
      linked_sales: number;
      anonymous_sales: number;
    }>(`
      SELECT
        count(*)::int AS total_sales,
        count(*) FILTER (WHERE customer_id IS NOT NULL)::int AS linked_sales,
        count(*) FILTER (WHERE customer_id IS NULL)::int AS anonymous_sales
      FROM sales
      WHERE status = 'posted'
    `),
  ]);

  const cRow = customerAgg.rows[0];
  const sRow = salesAgg.rows[0];
  const totalCustomers = Number(cRow?.total_customers ?? 0);
  const withSalesCount = Number(cRow?.with_sales ?? 0);

  return {
    totalCustomers,
    activeCustomers: Number(cRow?.active_customers ?? 0),
    archivedCustomers: Number(cRow?.archived_customers ?? 0),
    mergedCustomers: Number(cRow?.merged_customers ?? 0),
    inactiveCustomers: Number(cRow?.inactive_customers ?? 0),
    withPhoneCount: Number(cRow?.with_phone ?? 0),
    withEmailCount: Number(cRow?.with_email ?? 0),
    withSalesCount,
    withoutSalesCount: Math.max(0, totalCustomers - withSalesCount),
    linkedSalesCount: Number(sRow?.linked_sales ?? 0),
    anonymousSalesCount: Number(sRow?.anonymous_sales ?? 0),
    totalSalesCount: Number(sRow?.total_sales ?? 0),
  };
}

export async function listCustomersRepo(
  query: CustomersQueryInput,
): Promise<{ items: CustomerListItem[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (query.status === 'active') {
    conditions.push('c.is_active = true AND c.merged_into_customer_id IS NULL');
  } else if (query.status === 'archived') {
    conditions.push('c.is_active = false AND c.merged_into_customer_id IS NULL');
  } else if (query.status === 'merged') {
    conditions.push('c.merged_into_customer_id IS NOT NULL');
  } else if (query.status === 'inactive') {
    conditions.push('c.is_active = false');
  }

  if (query.activity === 'with_sales') {
    conditions.push('COALESCE(sa.sales_count, 0) > 0');
  } else if (query.activity === 'without_sales') {
    conditions.push('COALESCE(sa.sales_count, 0) = 0');
  }

  if (query.contacts === 'with_contacts') {
    conditions.push(
      `((c.phone_normalized IS NOT NULL AND btrim(c.phone_normalized) <> '') OR (c.email IS NOT NULL AND btrim(c.email) <> ''))`,
    );
  } else if (query.contacts === 'missing_contacts') {
    conditions.push(
      `((c.phone_normalized IS NULL OR btrim(c.phone_normalized) = '') AND (c.email IS NULL OR btrim(c.email) = ''))`,
    );
  }

  if (query.q) {
    params.push(`%${escapeLike(query.q)}%`);
    const pIdx = params.length;
    const phoneParsed = normalizeCustomerPhoneInput(query.q);
    const phoneOrClause =
      phoneParsed.ok && phoneParsed.value
        ? (() => {
            params.push(phoneParsed.value);
            return `OR c.phone_normalized = $${params.length}`;
          })()
        : '';
    conditions.push(`(
      c.full_name ILIKE $${pIdx} ESCAPE '\\'
      OR COALESCE(c.phone_normalized, '') ILIKE $${pIdx} ESCAPE '\\'
      OR COALESCE(c.email, '') ILIKE $${pIdx} ESCAPE '\\'
      ${phoneOrClause}
      OR EXISTS (
        SELECT 1
        FROM customer_external_links cel_q
        WHERE cel_q.customer_id = c.id
          AND cel_q.external_id ILIKE $${pIdx} ESCAPE '\\'
      )
    )`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const dir = query.sortDir === 'asc' ? 'ASC' : 'DESC';

  const orderByClause = (() => {
    switch (query.sortBy) {
      case 'full_name':
        return `lower(c.full_name) ${dir}, c.id ASC`;
      case 'sales_total':
        return `sa.sales_total ${dir} NULLS LAST, lower(c.full_name) ASC`;
      case 'last_sale_at':
        return `sa.last_sale_at ${dir} NULLS LAST, lower(c.full_name) ASC`;
      case 'updated_at':
        return `c.updated_at ${dir}, lower(c.full_name) ASC`;
      case 'sales_count':
      default:
        return `COALESCE(sa.sales_count, 0) ${dir}, sa.sales_total DESC NULLS LAST, lower(c.full_name) ASC`;
    }
  })();

  const baseCte = `
    WITH sales_agg AS (
      SELECT
        customer_id,
        count(*)::int AS sales_count,
        SUM(total_amount)::numeric(14, 2) AS sales_total,
        MAX(sold_at) AS last_sale_at
      FROM sales
      WHERE customer_id IS NOT NULL
        AND status = 'posted'
      GROUP BY customer_id
    ),
    returns_agg AS (
      SELECT
        customer_id,
        count(*)::int AS returns_count
      FROM returns
      WHERE customer_id IS NOT NULL
        AND return_type = 'customer_return'
        AND status = 'posted'
      GROUP BY customer_id
    )
  `;

  const countRes = await pool.query<{ total: number }>(
    `
      ${baseCte}
      SELECT count(*)::int AS total
      FROM customers c
      LEFT JOIN sales_agg sa ON sa.customer_id = c.id
      ${whereClause}
    `,
    params,
  );

  const total = Number(countRes.rows[0]?.total ?? 0);
  const offset = (query.page - 1) * query.pageSize;

  const listParams = [...params, query.pageSize, offset];
  const limitParam = listParams.length - 1;
  const offsetParam = listParams.length;

  const rowsRes = await pool.query<{
    id: string;
    full_name: string;
    phone_normalized: string | null;
    email: string | null;
    personal_discount_pct: string | null;
    loyalty_bonus_balance: string;
    is_active: boolean;
    archived_at: Date | string | null;
    merged_into_customer_id: string | null;
    version: number;
    source: string;
    external_ids: string[] | null;
    sales_count: number;
    returns_count: number;
    sales_total: string | null;
    last_sale_at: Date | string | null;
    updated_at: Date | string;
  }>(
    `
      ${baseCte}
      SELECT
        c.id,
        c.full_name,
        c.phone_normalized,
        c.email,
        c.personal_discount_pct::text AS personal_discount_pct,
        c.loyalty_bonus_balance::text AS loyalty_bonus_balance,
        c.is_active,
        c.archived_at,
        c.merged_into_customer_id,
        c.version,
        c.source,
        COALESCE(
          (
            SELECT array_agg(cel.external_id ORDER BY cel.created_at ASC)
            FROM customer_external_links cel
            WHERE cel.customer_id = c.id
          ),
          ARRAY[]::text[]
        ) AS external_ids,
        COALESCE(sa.sales_count, 0)::int AS sales_count,
        COALESCE(ra.returns_count, 0)::int AS returns_count,
        sa.sales_total::text AS sales_total,
        sa.last_sale_at,
        c.updated_at
      FROM customers c
      LEFT JOIN sales_agg sa ON sa.customer_id = c.id
      LEFT JOIN returns_agg ra ON ra.customer_id = c.id
      ${whereClause}
      ORDER BY ${orderByClause}
      LIMIT $${limitParam}
      OFFSET $${offsetParam}
    `,
    listParams,
  );

  const items: CustomerListItem[] = rowsRes.rows.map((row) => ({
    id: row.id,
    fullName: row.full_name,
    phone: row.phone_normalized,
    email: row.email,
    discountPercent: row.personal_discount_pct,
    bonusBalance: row.loyalty_bonus_balance,
    isActive: row.is_active,
    archivedAt: toNullableIso(row.archived_at),
    mergedIntoCustomerId: row.merged_into_customer_id,
    version: Number(row.version ?? 1),
    source: row.source,
    externalIds: Array.isArray(row.external_ids) ? row.external_ids : [],
    salesCount: Number(row.sales_count ?? 0),
    returnsCount: Number(row.returns_count ?? 0),
    salesTotal: row.sales_total,
    lastSaleAt: toNullableIso(row.last_sale_at),
    updatedAt: toIso(row.updated_at),
  }));

  return { items, total };
}

export async function getCustomerDetailByIdRepo(id: string): Promise<{
  customer: CustomerDetailRow;
  externalLinks: CustomerExternalLinkItem[];
  operations: CustomerOperationHistoryItem[];
  operationsTotal: number;
  purchasedProducts: CustomerPurchasedProductItem[];
} | null> {
  const customerRes = await pool.query<{
    id: string;
    full_name: string;
    phone_normalized: string | null;
    email: string | null;
    gender: 'male' | 'female' | 'other' | null;
    birthday: Date | string | null;
    personal_discount_pct: string | null;
    loyalty_bonus_balance: string;
    customer_group_code: string | null;
    notes: string | null;
    is_active: boolean;
    archived_at: Date | string | null;
    merged_into_customer_id: string | null;
    merged_into_customer_name: string | null;
    merged_from_count: number;
    version: number;
    erp_managed_fields: string[] | null;
    source: string;
    created_at: Date | string;
    updated_at: Date | string;
    sales_count: number;
    returns_count: number;
    sales_total: string | null;
    first_sale_at: Date | string | null;
    last_sale_at: Date | string | null;
  }>(
    `
      SELECT
        c.id,
        c.full_name,
        c.phone_normalized,
        c.email,
        c.gender,
        c.birthday,
        c.personal_discount_pct::text AS personal_discount_pct,
        c.loyalty_bonus_balance::text AS loyalty_bonus_balance,
        c.customer_group_code,
        c.notes,
        c.is_active,
        c.archived_at,
        c.merged_into_customer_id,
        mt.full_name AS merged_into_customer_name,
        (SELECT count(*)::int FROM customers ch WHERE ch.merged_into_customer_id = c.id) AS merged_from_count,
        c.version,
        c.erp_managed_fields,
        c.source,
        c.created_at,
        c.updated_at,
        (SELECT count(*)::int FROM sales s WHERE s.customer_id = c.id AND s.status = 'posted') AS sales_count,
        (
          SELECT count(*)::int
          FROM returns r
          WHERE r.customer_id = c.id AND r.return_type = 'customer_return' AND r.status = 'posted'
        ) AS returns_count,
        (SELECT SUM(s.total_amount)::numeric(14, 2)::text FROM sales s WHERE s.customer_id = c.id AND s.status = 'posted') AS sales_total,
        (SELECT MIN(s.sold_at) FROM sales s WHERE s.customer_id = c.id AND s.status = 'posted') AS first_sale_at,
        (SELECT MAX(s.sold_at) FROM sales s WHERE s.customer_id = c.id AND s.status = 'posted') AS last_sale_at
      FROM customers c
      LEFT JOIN customers mt ON mt.id = c.merged_into_customer_id
      WHERE c.id = $1
      LIMIT 1
    `,
    [id],
  );

  const row = customerRes.rows[0];
  if (!row) return null;

  const [linksRes, operationsRes, operationsCountRes, productsRes] = await Promise.all([
    pool.query<{
      source: string;
      external_id: string;
      external_uuid: string | null;
    }>(
      `
        SELECT source, external_id, external_uuid
        FROM customer_external_links
        WHERE customer_id = $1
        ORDER BY created_at ASC
      `,
      [id],
    ),
    pool.query<{
      doc_type: 'sale' | 'return';
      doc_id: string;
      doc_number: string;
      doc_date: Date | string;
      status: DocumentStatus;
      warehouse_name: string | null;
      total_amount: string;
      payment_method_summary: string | null;
      items_count: number;
    }>(
      `
        SELECT *
        FROM (
          SELECT
            'sale'::text AS doc_type,
            s.id AS doc_id,
            s.sale_number AS doc_number,
            s.sold_at AS doc_date,
            s.status,
            w.name AS warehouse_name,
            s.total_amount::text AS total_amount,
            s.payment_method_summary,
            (SELECT count(*)::int FROM sale_items si WHERE si.sale_id = s.id) AS items_count
          FROM sales s
          LEFT JOIN warehouses w ON w.id = s.warehouse_id
          WHERE s.customer_id = $1

          UNION ALL

          SELECT
            'return'::text AS doc_type,
            r.id AS doc_id,
            r.return_number AS doc_number,
            r.returned_at AS doc_date,
            r.status,
            w.name AS warehouse_name,
            r.total_amount::text AS total_amount,
            NULL::text AS payment_method_summary,
            (SELECT count(*)::int FROM return_items ri WHERE ri.return_id = r.id) AS items_count
          FROM returns r
          LEFT JOIN warehouses w ON w.id = r.warehouse_id
          WHERE r.customer_id = $1
            AND r.return_type = 'customer_return'
        ) ops
        ORDER BY ops.doc_date DESC, ops.doc_id DESC
        LIMIT 50
      `,
      [id],
    ),
    pool.query<{ total: number }>(
      `
        SELECT (
          (SELECT count(*)::int FROM sales WHERE customer_id = $1)
          + (SELECT count(*)::int FROM returns WHERE customer_id = $1 AND return_type = 'customer_return')
        )::int AS total
      `,
      [id],
    ),
    pool.query<{
      product_id: string;
      product_name: string;
      sku: string | null;
      unit: string;
      is_active: boolean;
      purchases_count: number;
      total_qty: string;
      total_amount: string;
      last_purchased_at: Date | string;
    }>(
      `
        SELECT
          p.id AS product_id,
          p.name AS product_name,
          p.sku,
          p.unit,
          p.is_active,
          count(DISTINCT s.id)::int AS purchases_count,
          SUM(si.qty)::numeric(14, 3)::text AS total_qty,
          SUM(si.line_total)::numeric(14, 2)::text AS total_amount,
          MAX(s.sold_at) AS last_purchased_at
        FROM sales s
        JOIN sale_items si ON si.sale_id = s.id
        JOIN products p ON p.id = si.product_id
        WHERE s.customer_id = $1
          AND s.status = 'posted'
        GROUP BY p.id, p.name, p.sku, p.unit, p.is_active
        ORDER BY SUM(si.line_total) DESC, SUM(si.qty) DESC, lower(p.name) ASC
        LIMIT 25
      `,
      [id],
    ),
  ]);

  return {
    customer: {
      id: row.id,
      fullName: row.full_name,
      phone: row.phone_normalized,
      email: row.email,
      gender: row.gender,
      birthday: toNullableDateStr(row.birthday),
      discountPercent: row.personal_discount_pct,
      bonusBalance: row.loyalty_bonus_balance,
      customerGroupCode: row.customer_group_code,
      notes: row.notes,
      isActive: row.is_active,
      archivedAt: toNullableIso(row.archived_at),
      mergedIntoCustomerId: row.merged_into_customer_id,
      mergedIntoCustomerName: row.merged_into_customer_name ?? null,
      mergedFromCount: Number(row.merged_from_count ?? 0),
      version: Number(row.version ?? 1),
      erpManagedFields: Array.isArray(row.erp_managed_fields) ? row.erp_managed_fields : [],
      source: row.source,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
      salesCount: Number(row.sales_count ?? 0),
      returnsCount: Number(row.returns_count ?? 0),
      salesTotal: row.sales_total,
      firstSaleAt: toNullableIso(row.first_sale_at),
      lastSaleAt: toNullableIso(row.last_sale_at),
    },
    externalLinks: linksRes.rows.map((l) => ({
      source: l.source,
      externalId: l.external_id,
      externalUuid: l.external_uuid,
    })),
    operations: operationsRes.rows.map((op) => ({
      docType: op.doc_type,
      docId: op.doc_id,
      docNumber: op.doc_number,
      docDate: toIso(op.doc_date),
      status: op.status,
      warehouseName: op.warehouse_name,
      totalAmount: op.total_amount,
      paymentMethodSummary: op.payment_method_summary,
      itemsCount: Number(op.items_count ?? 0),
    })),
    operationsTotal: Number(operationsCountRes.rows[0]?.total ?? 0),
    purchasedProducts: productsRes.rows.map((p) => ({
      productId: p.product_id,
      productName: p.product_name,
      sku: p.sku,
      unit: p.unit,
      productIsActive: p.is_active,
      purchasesCount: Number(p.purchases_count ?? 0),
      totalQty: p.total_qty,
      totalAmount: p.total_amount,
      lastPurchasedAt: toIso(p.last_purchased_at),
    })),
  };
}

function normalizeExecuteRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

/**
 * Finds active, unmerged customers matching a normalized phone and/or lowercase email.
 * Archived and merged customers are intentionally excluded from active duplicate warnings.
 */
export async function findDuplicateCustomersRepo(
  executor: DbExecutor | null,
  params: {
    normalizedPhone: string | null;
    comparisonEmail: string | null;
    excludeCustomerId?: string | null;
  },
): Promise<CustomerDuplicateCandidateDto[]> {
  const { normalizedPhone, comparisonEmail, excludeCustomerId } = params;
  if (!normalizedPhone && !comparisonEmail) {
    return [];
  }

  const phoneMatch = normalizedPhone ? sql`c.phone_normalized = ${normalizedPhone}` : sql`FALSE`;
  const emailMatch = comparisonEmail ? sql`lower(c.email) = ${comparisonEmail}` : sql`FALSE`;
  const excludeClause = excludeCustomerId ? sql`AND c.id <> ${excludeCustomerId}::uuid` : sql``;

  const querySql = sql`
    SELECT
      c.id,
      c.full_name,
      c.phone_normalized,
      c.email,
      c.source,
      (SELECT count(*)::int FROM sales s WHERE s.customer_id = c.id AND s.status = 'posted') AS sales_count,
      (SELECT MAX(s.sold_at) FROM sales s WHERE s.customer_id = c.id AND s.status = 'posted') AS last_sale_at,
      (${phoneMatch}) AS matched_phone,
      (${emailMatch}) AS matched_email
    FROM customers c
    WHERE c.is_active = TRUE
      AND c.merged_into_customer_id IS NULL
      ${excludeClause}
      AND ((${phoneMatch}) OR (${emailMatch}))
    ORDER BY lower(c.full_name) ASC, c.id ASC
    LIMIT 20
  `;

  let rows: Array<{
    id: string;
    full_name: string;
    phone_normalized: string | null;
    email: string | null;
    source: string;
    sales_count: number;
    last_sale_at: Date | string | null;
    matched_phone: boolean;
    matched_email: boolean;
  }>;

  if (executor) {
    rows = normalizeExecuteRows(await executor.execute(querySql));
  } else {
    const conds: string[] = [];
    const args: unknown[] = [];
    let phoneExpr = 'FALSE';
    let emailExpr = 'FALSE';

    if (normalizedPhone) {
      args.push(normalizedPhone);
      phoneExpr = `c.phone_normalized = $${args.length}`;
      conds.push(phoneExpr);
    }
    if (comparisonEmail) {
      args.push(comparisonEmail);
      emailExpr = `lower(c.email) = $${args.length}`;
      conds.push(emailExpr);
    }

    let excludeSql = '';
    if (excludeCustomerId) {
      args.push(excludeCustomerId);
      excludeSql = `AND c.id <> $${args.length}::uuid`;
    }

    const res = await pool.query(
      `
        SELECT
          c.id,
          c.full_name,
          c.phone_normalized,
          c.email,
          c.source,
          (SELECT count(*)::int FROM sales s WHERE s.customer_id = c.id AND s.status = 'posted') AS sales_count,
          (SELECT MAX(s.sold_at) FROM sales s WHERE s.customer_id = c.id AND s.status = 'posted') AS last_sale_at,
          (${phoneExpr}) AS matched_phone,
          (${emailExpr}) AS matched_email
        FROM customers c
        WHERE c.is_active = TRUE
          AND c.merged_into_customer_id IS NULL
          ${excludeSql}
          AND (${conds.join(' OR ')})
        ORDER BY lower(c.full_name) ASC, c.id ASC
        LIMIT 20
      `,
      args,
    );
    rows = res.rows;
  }

  return rows.map((row) => {
    const matchedBy: Array<'phone' | 'email'> = [];
    if (row.matched_phone) matchedBy.push('phone');
    if (row.matched_email) matchedBy.push('email');
    return {
      id: row.id,
      fullName: row.full_name,
      phone: row.phone_normalized,
      email: row.email,
      source: row.source,
      salesCount: Number(row.sales_count ?? 0),
      lastSaleAt: toNullableIso(row.last_sale_at),
      matchedBy,
    };
  });
}
