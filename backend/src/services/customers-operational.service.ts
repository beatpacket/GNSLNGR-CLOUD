import { sql } from 'drizzle-orm';
import {
  canManageCustomerLifecycle,
  normalizeCustomerEmailInput,
  normalizeCustomerPhoneInput,
  type ArchiveCustomerInput,
  type CheckCustomerDuplicatesInput,
  type CreateCustomerInput,
  type CustomerDetailResponse,
  type CustomerDuplicateCheckResponse,
  type CustomerMergePartyDto,
  type CustomerMergePreviewResponse,
  type CustomerMergeResultResponse,
  type MergeCustomerExecuteInput,
  type MergeCustomerPreviewInput,
  type PermissionCode,
  type RestoreCustomerInput,
  type RoleCode,
  type UpdateCustomerInput,
} from '../../../shared/index.ts';
import { withTransaction, type DbExecutor } from '../infrastructure/database/pool.ts';
import { writeAuditLogStrict } from '../repositories/audit.repository.ts';
import { findDuplicateCustomersRepo } from '../repositories/customers.repository.ts';
import { AppError } from './auth.service.ts';
import {
  canViewCustomerContacts,
  canViewCustomerSalesHistory,
  getCustomerDetail,
} from './customers.service.ts';
import { resolveIsPreCutoverTestInTx } from './document-lifecycle.service.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CustomerActorContext {
  userId: string;
  roles: readonly (RoleCode | { code: RoleCode })[];
  permissions: readonly PermissionCode[];
  auditSource?: 'web_ui' | 'api' | 'worker';
  requestId?: string | null;
}

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function assertUuid(value: string, fieldName: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new AppError(400, 'INVALID_ID', `Некорректный идентификатор (${fieldName}).`);
  }
}

function assertCanWriteCustomers(actor: CustomerActorContext): void {
  if (!actor.permissions.includes('customers.write')) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Недостаточно прав для создания или изменения карточек покупателей.',
    );
  }
}

function assertCanManageLifecycle(actor: CustomerActorContext): void {
  assertCanWriteCustomers(actor);
  if (!canManageCustomerLifecycle(actor.roles)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Архивирование, восстановление и объединение покупателей доступны только ролям owner, admin и manager.',
    );
  }
}

function assertCustomerVersion(
  actualVersion: number,
  expectedVersion: number | undefined,
  customerId: string,
): void {
  if (expectedVersion !== undefined && actualVersion !== expectedVersion) {
    throw new AppError(
      409,
      'DOCUMENT_VERSION_CONFLICT',
      'Карточка покупателя была изменена другим пользователем. Обновите данные и повторите действие.',
      {
        entityType: 'customer',
        customerId,
        expectedVersion,
        currentVersion: actualVersion,
      },
    );
  }
}

function normalizePhoneOrThrow(raw: string | null | undefined): string | null {
  const res = normalizeCustomerPhoneInput(raw);
  if (!res.ok) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error, { field: 'phone' });
  }
  return res.value;
}

function normalizeEmailOrThrow(raw: string | null | undefined): {
  displayEmail: string | null;
  comparisonEmail: string | null;
} {
  const res = normalizeCustomerEmailInput(raw);
  if (!res.ok) {
    throw new AppError(400, 'VALIDATION_ERROR', res.error, { field: 'email' });
  }
  return {
    displayEmail: res.displayEmail,
    comparisonEmail: res.comparisonEmail,
  };
}

function extractPgCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let i = 0; i < 6 && current && typeof current === 'object'; i += 1) {
    if ('code' in current && typeof (current as { code?: unknown }).code === 'string') {
      return (current as { code: string }).code;
    }
    current = 'cause' in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return undefined;
}

function maskDuplicateCandidatesForActor(
  duplicates: Awaited<ReturnType<typeof findDuplicateCustomersRepo>>,
  permissions: readonly PermissionCode[],
) {
  const contactsVisible = canViewCustomerContacts(permissions);
  const salesVisible = canViewCustomerSalesHistory(permissions);
  return duplicates.map((dup) => ({
    ...dup,
    phone: contactsVisible ? dup.phone : null,
    email: contactsVisible ? dup.email : null,
    salesCount: dup.salesCount,
    lastSaleAt: salesVisible ? dup.lastSaleAt : null,
  }));
}

export async function checkCustomerDuplicatesService(
  actor: CustomerActorContext,
  input: CheckCustomerDuplicatesInput,
): Promise<CustomerDuplicateCheckResponse> {
  if (!actor.permissions.includes('customers.read')) {
    throw new AppError(403, 'FORBIDDEN', 'Недостаточно прав для просмотра покупателей.');
  }

  const normalizedPhone = normalizePhoneOrThrow(input.phone ?? null);
  const { comparisonEmail } = normalizeEmailOrThrow(input.email ?? null);

  if (input.excludeCustomerId) {
    assertUuid(input.excludeCustomerId, 'excludeCustomerId');
  }

  const rawDuplicates = await findDuplicateCustomersRepo(null, {
    normalizedPhone,
    comparisonEmail,
    excludeCustomerId: input.excludeCustomerId ?? null,
  });
  const duplicates = maskDuplicateCandidatesForActor(rawDuplicates, actor.permissions);

  return {
    normalizedPhone,
    comparisonEmail,
    hasDuplicates: duplicates.length > 0,
    duplicates,
  };
}

export async function createCustomerService(
  actor: CustomerActorContext,
  input: CreateCustomerInput,
): Promise<CustomerDetailResponse> {
  assertCanWriteCustomers(actor);
  assertUuid(actor.userId, 'userId');

  const fullName = input.fullName.trim();
  if (fullName.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Укажите имя покупателя.', { field: 'fullName' });
  }

  const normalizedPhone = normalizePhoneOrThrow(input.phone ?? null);
  const { displayEmail, comparisonEmail } = normalizeEmailOrThrow(input.email ?? null);

  const createdId = await withTransaction(async (tx) => {
    const duplicates = await findDuplicateCustomersRepo(tx, {
      normalizedPhone,
      comparisonEmail,
    });

    if (duplicates.length > 0 && !input.allowDuplicate) {
      throw new AppError(
        409,
        'CUSTOMER_POTENTIAL_DUPLICATE',
        'Найден активный покупатель с похожим телефоном или email. Проверьте совпадения перед созданием.',
        {
          normalizedPhone,
          comparisonEmail,
          duplicates: maskDuplicateCandidatesForActor(duplicates, actor.permissions),
        },
      );
    }

    const isPreCutoverTest = await resolveIsPreCutoverTestInTx(tx);
    const managedFields: string[] = ['full_name'];
    if (normalizedPhone !== null) managedFields.push('phone_normalized');
    if (displayEmail !== null) managedFields.push('email');
    if (input.gender !== undefined && input.gender !== null) managedFields.push('gender');
    if (input.birthday !== undefined && input.birthday !== null) managedFields.push('birthday');
    if (input.personalDiscountPct !== undefined && input.personalDiscountPct !== null) {
      managedFields.push('personal_discount_pct');
    }
    if (input.customerGroupCode !== undefined && input.customerGroupCode !== null) {
      managedFields.push('customer_group_code');
    }
    if (input.notes !== undefined && input.notes !== null) managedFields.push('notes');

    const managedArrSql = sql`ARRAY[${sql.join(
      managedFields.map((f) => sql`${f}`),
      sql`, `,
    )}]::text[]`;

    const insertedRes = await tx.execute(sql`
      INSERT INTO customers (
        full_name,
        phone_normalized,
        email,
        gender,
        birthday,
        personal_discount_pct,
        customer_group_code,
        notes,
        is_active,
        source,
        is_pre_cutover_test,
        version,
        created_by_user_id,
        erp_managed_fields
      )
      VALUES (
        ${fullName},
        ${normalizedPhone},
        ${displayEmail},
        ${input.gender ?? null},
        ${input.birthday ?? null}::date,
        ${input.personalDiscountPct ?? null}::numeric,
        ${input.customerGroupCode ?? null},
        ${input.notes ?? null},
        TRUE,
        'erp',
        ${isPreCutoverTest},
        1,
        ${actor.userId}::uuid,
        ${managedArrSql}
      )
      RETURNING id
    `);

    const id = normalizeRows<{ id: string }>(insertedRes)[0]?.id;
    if (!id) {
      throw new AppError(500, 'CUSTOMER_CREATE_FAILED', 'Не удалось создать карточку покупателя.');
    }

    // Strict audit log without raw PII values (phone/email/fullName kept out of technical audit payload)
    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'customer.created',
        entityType: 'customer',
        entityId: id,
        newValues: {
          source: 'erp',
          version: 1,
          isPreCutoverTest,
          managedFields,
          hasPhone: normalizedPhone !== null,
          hasEmail: displayEmail !== null,
          hasDiscount: input.personalDiscountPct !== undefined && input.personalDiscountPct !== null,
          duplicateWarningConfirmed: duplicates.length > 0 && Boolean(input.allowDuplicate),
          matchedCustomerIds: duplicates.length > 0 ? duplicates.map((d) => d.id) : [],
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return id;
  });

  return getCustomerDetail(createdId, actor.permissions);
}

interface LockedCustomerRow {
  id: string;
  full_name: string;
  phone_normalized: string | null;
  email: string | null;
  gender: 'male' | 'female' | 'other' | null;
  birthday: string | null;
  personal_discount_pct: string | null;
  loyalty_bonus_balance: string;
  customer_group_code: string | null;
  notes: string | null;
  is_active: boolean;
  archived_at: Date | string | null;
  merged_into_customer_id: string | null;
  version: number;
  erp_managed_fields: string[] | null;
  source: string;
}

export async function updateCustomerService(
  actor: CustomerActorContext,
  customerId: string,
  input: UpdateCustomerInput,
): Promise<CustomerDetailResponse> {
  assertCanWriteCustomers(actor);
  assertUuid(actor.userId, 'userId');
  assertUuid(customerId, 'customerId');

  const phoneProvided = input.phone !== undefined;
  const emailProvided = input.email !== undefined;
  const normalizedPhone = phoneProvided ? normalizePhoneOrThrow(input.phone) : undefined;
  const emailResult = emailProvided ? normalizeEmailOrThrow(input.email) : undefined;

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT
        id,
        full_name,
        phone_normalized,
        email,
        gender,
        birthday::text AS birthday,
        personal_discount_pct::text AS personal_discount_pct,
        loyalty_bonus_balance::text AS loyalty_bonus_balance,
        customer_group_code,
        notes,
        is_active,
        archived_at,
        merged_into_customer_id,
        version,
        erp_managed_fields,
        source
      FROM customers
      WHERE id = ${customerId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<LockedCustomerRow>(curRes)[0];
    if (!cur) {
      throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Покупатель не найден.');
    }

    if (cur.merged_into_customer_id) {
      throw new AppError(
        409,
        'CUSTOMER_MERGED',
        'Нельзя редактировать объединённую карточку покупателя. Внесите изменения в целевую карточку.',
        { mergedIntoCustomerId: cur.merged_into_customer_id },
      );
    }

    const currentVersion = Number(cur.version ?? 1);
    assertCustomerVersion(currentVersion, input.expectedVersion, customerId);

    const nextFullName = input.fullName !== undefined ? input.fullName.trim() : cur.full_name;
    if (nextFullName.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Имя покупателя не может быть пустым.', {
        field: 'fullName',
      });
    }

    const nextPhone = phoneProvided ? (normalizedPhone ?? null) : cur.phone_normalized;
    const nextEmail = emailProvided ? (emailResult?.displayEmail ?? null) : cur.email;
    const nextComparisonEmail = emailProvided
      ? (emailResult?.comparisonEmail ?? null)
      : cur.email
        ? cur.email.trim().toLowerCase()
        : null;

    const phoneChanged = nextPhone !== cur.phone_normalized;
    const prevComparisonEmail = cur.email ? cur.email.trim().toLowerCase() : null;
    const emailChanged = nextComparisonEmail !== prevComparisonEmail;

    let matchedDuplicates: Awaited<ReturnType<typeof findDuplicateCustomersRepo>> = [];
    if (phoneChanged || emailChanged) {
      matchedDuplicates = await findDuplicateCustomersRepo(tx, {
        normalizedPhone: phoneChanged ? nextPhone : null,
        comparisonEmail: emailChanged ? nextComparisonEmail : null,
        excludeCustomerId: customerId,
      });

      if (matchedDuplicates.length > 0 && !input.allowDuplicate) {
        throw new AppError(
          409,
          'CUSTOMER_POTENTIAL_DUPLICATE',
          'Обнаружен другой активный покупатель с таким телефоном или email. Проверьте совпадения перед сохранением.',
          {
            normalizedPhone: nextPhone,
            comparisonEmail: nextComparisonEmail,
            duplicates: maskDuplicateCandidatesForActor(matchedDuplicates, actor.permissions),
          },
        );
      }
    }

    const nextGender = input.gender !== undefined ? input.gender : cur.gender;
    const nextBirthday = input.birthday !== undefined ? input.birthday : cur.birthday;
    const nextDiscount =
      input.personalDiscountPct !== undefined
        ? input.personalDiscountPct
        : cur.personal_discount_pct;
    const nextGroupCode =
      input.customerGroupCode !== undefined ? input.customerGroupCode : cur.customer_group_code;
    const nextNotes = input.notes !== undefined ? input.notes : cur.notes;

    const changedFields: string[] = [];
    if (input.fullName !== undefined && nextFullName !== cur.full_name) {
      changedFields.push('full_name');
    }
    if (phoneProvided && phoneChanged) changedFields.push('phone_normalized');
    if (emailProvided && nextEmail !== cur.email) changedFields.push('email');
    if (input.gender !== undefined && nextGender !== cur.gender) changedFields.push('gender');
    if (input.birthday !== undefined && nextBirthday !== cur.birthday) {
      changedFields.push('birthday');
    }
    if (
      input.personalDiscountPct !== undefined &&
      (nextDiscount ?? null) !== (cur.personal_discount_pct ?? null)
    ) {
      changedFields.push('personal_discount_pct');
    }
    if (input.customerGroupCode !== undefined && nextGroupCode !== cur.customer_group_code) {
      changedFields.push('customer_group_code');
    }
    if (input.notes !== undefined && nextNotes !== cur.notes) changedFields.push('notes');

    const prevManaged = Array.isArray(cur.erp_managed_fields) ? cur.erp_managed_fields : [];
    const nextManaged = Array.from(new Set([...prevManaged, ...changedFields]));
    const managedArrSql =
      nextManaged.length > 0
        ? sql`ARRAY[${sql.join(
            nextManaged.map((f) => sql`${f}`),
            sql`, `,
          )}]::text[]`
        : sql`ARRAY[]::text[]`;

    const nextVersion = currentVersion + 1;

    await tx.execute(sql`
      UPDATE customers
      SET
        full_name = ${nextFullName},
        phone_normalized = ${nextPhone},
        email = ${nextEmail},
        gender = ${nextGender},
        birthday = ${nextBirthday}::date,
        personal_discount_pct = ${nextDiscount}::numeric,
        customer_group_code = ${nextGroupCode},
        notes = ${nextNotes},
        erp_managed_fields = ${managedArrSql},
        version = ${nextVersion},
        updated_at = now()
      WHERE id = ${customerId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'customer.updated',
        entityType: 'customer',
        entityId: customerId,
        oldValues: {
          version: currentVersion,
        },
        newValues: {
          version: nextVersion,
          changedFields,
          duplicateWarningConfirmed:
            matchedDuplicates.length > 0 && Boolean(input.allowDuplicate),
          matchedCustomerIds: matchedDuplicates.map((d) => d.id),
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getCustomerDetail(customerId, actor.permissions);
}

export async function archiveCustomerService(
  actor: CustomerActorContext,
  customerId: string,
  input: ArchiveCustomerInput = {},
): Promise<CustomerDetailResponse> {
  assertCanManageLifecycle(actor);
  assertUuid(actor.userId, 'userId');
  assertUuid(customerId, 'customerId');

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, is_active, merged_into_customer_id, version
      FROM customers
      WHERE id = ${customerId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<{
      id: string;
      is_active: boolean;
      merged_into_customer_id: string | null;
      version: number;
    }>(curRes)[0];
    if (!cur) {
      throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Покупатель не найден.');
    }

    const currentVersion = Number(cur.version ?? 1);
    assertCustomerVersion(currentVersion, input.expectedVersion, customerId);

    if (cur.merged_into_customer_id) {
      throw new AppError(
        409,
        'CUSTOMER_MERGED',
        'Нельзя архивировать уже объединённую карточку покупателя.',
        { mergedIntoCustomerId: cur.merged_into_customer_id },
      );
    }

    if (!cur.is_active) {
      throw new AppError(
        409,
        'CUSTOMER_ALREADY_ARCHIVED',
        'Карточка покупателя уже находится в архиве.',
      );
    }

    const nextVersion = currentVersion + 1;
    await tx.execute(sql`
      UPDATE customers
      SET
        is_active = FALSE,
        archived_at = now(),
        version = ${nextVersion},
        updated_at = now()
      WHERE id = ${customerId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'customer.archived',
        entityType: 'customer',
        entityId: customerId,
        oldValues: { isActive: true, version: currentVersion },
        newValues: {
          isActive: false,
          version: nextVersion,
          ...(input.reason ? { reason: input.reason } : {}),
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getCustomerDetail(customerId, actor.permissions);
}

export async function restoreCustomerService(
  actor: CustomerActorContext,
  customerId: string,
  input: RestoreCustomerInput = {},
): Promise<CustomerDetailResponse> {
  assertCanManageLifecycle(actor);
  assertUuid(actor.userId, 'userId');
  assertUuid(customerId, 'customerId');

  await withTransaction(async (tx) => {
    const curRes = await tx.execute(sql`
      SELECT id, is_active, merged_into_customer_id, version
      FROM customers
      WHERE id = ${customerId}::uuid
      FOR UPDATE
    `);
    const cur = normalizeRows<{
      id: string;
      is_active: boolean;
      merged_into_customer_id: string | null;
      version: number;
    }>(curRes)[0];
    if (!cur) {
      throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Покупатель не найден.');
    }

    const currentVersion = Number(cur.version ?? 1);
    assertCustomerVersion(currentVersion, input.expectedVersion, customerId);

    if (cur.merged_into_customer_id) {
      throw new AppError(
        409,
        'CUSTOMER_MERGED',
        'Нельзя восстановить объединённую карточку покупателя. Используйте целевую карточку.',
        { mergedIntoCustomerId: cur.merged_into_customer_id },
      );
    }

    if (cur.is_active) {
      throw new AppError(
        409,
        'CUSTOMER_ALREADY_ACTIVE',
        'Карточка покупателя уже активна.',
      );
    }

    const nextVersion = currentVersion + 1;
    await tx.execute(sql`
      UPDATE customers
      SET
        is_active = TRUE,
        archived_at = NULL,
        version = ${nextVersion},
        updated_at = now()
      WHERE id = ${customerId}::uuid
    `);

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'customer.restored',
        entityType: 'customer',
        entityId: customerId,
        oldValues: { isActive: false, version: currentVersion },
        newValues: {
          isActive: true,
          version: nextVersion,
          ...(input.reason ? { reason: input.reason } : {}),
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );
  });

  return getCustomerDetail(customerId, actor.permissions);
}

async function loadMergePartyInExecutor(
  tx: DbExecutor,
  customerId: string,
  contactsVisible: boolean,
): Promise<CustomerMergePartyDto | null> {
  const res = await tx.execute(sql`
    SELECT
      c.id,
      c.full_name,
      c.phone_normalized,
      c.email,
      c.source,
      c.is_active,
      c.merged_into_customer_id,
      c.version,
      c.loyalty_bonus_balance::text AS loyalty_bonus_balance,
      c.personal_discount_pct::text AS personal_discount_pct,
      (SELECT count(*)::int FROM sales s WHERE s.customer_id = c.id) AS sales_count,
      (SELECT count(*)::int FROM sales s WHERE s.customer_id = c.id AND s.status = 'posted') AS posted_sales_count,
      (SELECT count(*)::int FROM returns r WHERE r.customer_id = c.id) AS returns_count,
      (SELECT count(*)::int FROM returns r WHERE r.customer_id = c.id AND r.status = 'posted') AS posted_returns_count,
      (SELECT count(*)::int FROM customer_external_links cel WHERE cel.customer_id = c.id) AS external_links_count,
      (SELECT count(*)::int FROM customers ch WHERE ch.merged_into_customer_id = c.id) AS transitive_children_count
    FROM customers c
    WHERE c.id = ${customerId}::uuid
    LIMIT 1
  `);
  const row = normalizeRows<Record<string, unknown>>(res)[0];
  if (!row) return null;

  const linksRes = await tx.execute(sql`
    SELECT source, external_id
    FROM customer_external_links
    WHERE customer_id = ${customerId}::uuid
    ORDER BY created_at ASC, id ASC
  `);
  const links = normalizeRows<{ source: string; external_id: string }>(linksRes).map((l) => ({
    source: l.source,
    externalId: l.external_id,
  }));

  return {
    id: String(row['id']),
    fullName: String(row['full_name']),
    phone: contactsVisible ? ((row['phone_normalized'] as string | null) ?? null) : null,
    email: contactsVisible ? ((row['email'] as string | null) ?? null) : null,
    source: String(row['source']),
    isActive: Boolean(row['is_active']),
    mergedIntoCustomerId: (row['merged_into_customer_id'] as string | null) ?? null,
    version: Number(row['version'] ?? 1),
    bonusBalance: String(row['loyalty_bonus_balance'] ?? '0.00'),
    discountPercent: (row['personal_discount_pct'] as string | null) ?? null,
    salesCount: Number(row['sales_count'] ?? 0),
    postedSalesCount: Number(row['posted_sales_count'] ?? 0),
    returnsCount: Number(row['returns_count'] ?? 0),
    postedReturnsCount: Number(row['posted_returns_count'] ?? 0),
    externalLinksCount: Number(row['external_links_count'] ?? 0),
    transitiveChildrenCount: Number(row['transitive_children_count'] ?? 0),
    externalLinks: links,
  };
}

/**
 * Walks the merge target chain upwards to detect any potential cycle
 * (`target -> ... -> source`).
 */
async function wouldCreateMergeCycleInTx(
  tx: DbExecutor,
  sourceId: string,
  targetMergedIntoId: string | null,
): Promise<boolean> {
  const visited = new Set<string>([sourceId]);
  let currentId: string | null = targetMergedIntoId;

  for (let hop = 0; hop < 50 && currentId; hop += 1) {
    if (visited.has(currentId)) {
      return true;
    }
    visited.add(currentId);
    const res = await tx.execute(sql`
      SELECT merged_into_customer_id
      FROM customers
      WHERE id = ${currentId}::uuid
      LIMIT 1
    `);
    const nextRow = normalizeRows<{ merged_into_customer_id: string | null }>(res)[0];
    currentId = nextRow?.merged_into_customer_id ?? null;
  }

  return false;
}

export async function previewCustomerMergeService(
  actor: CustomerActorContext,
  input: MergeCustomerPreviewInput,
): Promise<CustomerMergePreviewResponse> {
  assertCanManageLifecycle(actor);
  assertUuid(input.sourceCustomerId, 'sourceCustomerId');
  assertUuid(input.targetCustomerId, 'targetCustomerId');

  if (input.sourceCustomerId === input.targetCustomerId) {
    throw new AppError(
      400,
      'CUSTOMER_MERGE_SELF',
      'Нельзя объединить покупателя с самим собой.',
    );
  }

  const contactsVisible = canViewCustomerContacts(actor.permissions);

  return withTransaction(async (tx) => {
    const [source, target] = await Promise.all([
      loadMergePartyInExecutor(tx, input.sourceCustomerId, contactsVisible),
      loadMergePartyInExecutor(tx, input.targetCustomerId, contactsVisible),
    ]);

    if (!source) {
      throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Исходный покупатель не найден.');
    }
    if (!target) {
      throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Целевой покупатель не найден.');
    }

    const blockingReasons: string[] = [];
    const warnings: string[] = [];

    if (source.mergedIntoCustomerId === target.id) {
      blockingReasons.push('Эти покупатели уже объединены.');
    } else if (source.mergedIntoCustomerId !== null) {
      blockingReasons.push('Исходная карточка уже объединена с другим покупателем.');
    }

    if (target.mergedIntoCustomerId !== null) {
      blockingReasons.push(
        'Нельзя объединять в уже объединённую карточку. Выберите конечного целевого покупателя.',
      );
    } else if (!target.isActive) {
      blockingReasons.push(
        'Нельзя объединять в архивную карточку. Сначала восстановите целевого покупателя.',
      );
    }

    if (await wouldCreateMergeCycleInTx(tx, source.id, target.mergedIntoCustomerId)) {
      blockingReasons.push('Обнаружена циклическая ссылка при объединении карточек.');
    }

    const externalConflictsRes = await tx.execute(sql`
      SELECT count(*)::int AS cnt
      FROM customer_external_links s
      JOIN customer_external_links t
        ON t.source = s.source AND t.external_id = s.external_id
      WHERE s.customer_id = ${source.id}::uuid
        AND t.customer_id = ${target.id}::uuid
    `);
    const extConflicts = Number(
      normalizeRows<{ cnt: number }>(externalConflictsRes)[0]?.cnt ?? 0,
    );
    if (extConflicts > 0) {
      blockingReasons.push('Обнаружен конфликт внешних привязок между исходной и целевой карточками.');
    }

    if (!source.isActive && source.mergedIntoCustomerId === null) {
      warnings.push(
        'Исходная карточка находится в архиве. При объединении её документы и привязки будут перенесены в активную целевую карточку.',
      );
    }

    if (source.transitiveChildrenCount > 0) {
      warnings.push(
        `К исходной карточке ранее были объединены ещё ${source.transitiveChildrenCount} карточ. — они будут напрямую перепривязаны к целевому покупателю.`,
      );
    }

    const sourceBonusNum = Number.parseFloat(source.bonusBalance);
    if (Number.isFinite(sourceBonusNum) && sourceBonusNum > 0) {
      warnings.push(
        `У исходного покупателя есть бонусный баланс (${source.bonusBalance}). Бонусы не суммируются автоматически — сохранятся на исходной карточке до финансового этапа.`,
      );
    }

    warnings.push(
      'Исторические суммы, даты, состав и статусы продаж и возвратов не изменяются. Переносится только привязка к покупателю. Завершённые аналитические расчёты (customer_metrics) не переписываются.',
    );

    return {
      source,
      target,
      willTransfer: {
        salesCount: source.salesCount,
        postedSalesCount: source.postedSalesCount,
        returnsCount: source.returnsCount,
        postedReturnsCount: source.postedReturnsCount,
        externalLinksCount: source.externalLinksCount,
        transitiveChildrenCount: source.transitiveChildrenCount,
      },
      projectedTarget: {
        salesCount: target.salesCount + source.salesCount,
        postedSalesCount: target.postedSalesCount + source.postedSalesCount,
        returnsCount: target.returnsCount + source.returnsCount,
        postedReturnsCount: target.postedReturnsCount + source.postedReturnsCount,
        externalLinksCount: target.externalLinksCount + source.externalLinksCount,
      },
      warnings,
      blockingReasons,
      canMerge: blockingReasons.length === 0,
    };
  });
}

export async function executeCustomerMergeService(
  actor: CustomerActorContext,
  input: MergeCustomerExecuteInput,
): Promise<CustomerMergeResultResponse> {
  assertCanManageLifecycle(actor);
  assertUuid(actor.userId, 'userId');
  assertUuid(input.sourceCustomerId, 'sourceCustomerId');
  assertUuid(input.targetCustomerId, 'targetCustomerId');

  if (input.sourceCustomerId === input.targetCustomerId) {
    throw new AppError(
      400,
      'CUSTOMER_MERGE_SELF',
      'Нельзя объединить покупателя с самим собой.',
    );
  }

  return withTransaction(async (tx) => {
    // Deadlock-free locking order by UUID ASC
    const lockedRes = await tx.execute(sql`
      SELECT id, is_active, merged_into_customer_id, version, archived_at
      FROM customers
      WHERE id IN (${input.sourceCustomerId}::uuid, ${input.targetCustomerId}::uuid)
      ORDER BY id ASC
      FOR UPDATE
    `);
    const lockedRows = normalizeRows<{
      id: string;
      is_active: boolean;
      merged_into_customer_id: string | null;
      version: number;
      archived_at: Date | string | null;
    }>(lockedRes);

    const source = lockedRows.find((r) => r.id === input.sourceCustomerId);
    const target = lockedRows.find((r) => r.id === input.targetCustomerId);

    if (!source) {
      throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Исходный покупатель не найден.');
    }
    if (!target) {
      throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Целевой покупатель не найден.');
    }

    const sourceVersion = Number(source.version ?? 1);
    const targetVersion = Number(target.version ?? 1);

    assertCustomerVersion(sourceVersion, input.expectedSourceVersion, source.id);
    assertCustomerVersion(targetVersion, input.expectedTargetVersion, target.id);

    if (source.merged_into_customer_id === target.id) {
      throw new AppError(
        409,
        'CUSTOMER_ALREADY_MERGED',
        'Эти покупатели уже объединены. Повторное выполнение запрещено.',
        { sourceCustomerId: source.id, targetCustomerId: target.id },
      );
    }

    if (source.merged_into_customer_id !== null) {
      throw new AppError(
        409,
        'CUSTOMER_SOURCE_ALREADY_MERGED',
        'Исходный покупатель уже объединён с другой карточкой.',
        {
          sourceCustomerId: source.id,
          mergedIntoCustomerId: source.merged_into_customer_id,
        },
      );
    }

    if (target.merged_into_customer_id !== null) {
      throw new AppError(
        409,
        'CUSTOMER_TARGET_MERGED',
        'Нельзя объединять в уже объединённую карточку. Выберите конечного целевого покупателя.',
        {
          targetCustomerId: target.id,
          mergedIntoCustomerId: target.merged_into_customer_id,
        },
      );
    }

    if (!target.is_active) {
      throw new AppError(
        409,
        'CUSTOMER_TARGET_ARCHIVED',
        'Нельзя объединять в архивную карточку. Сначала восстановите целевого покупателя.',
        { targetCustomerId: target.id },
      );
    }

    const createsCycle = await wouldCreateMergeCycleInTx(
      tx,
      source.id,
      target.merged_into_customer_id,
    );
    if (createsCycle) {
      throw new AppError(
        409,
        'CUSTOMER_MERGE_CYCLE',
        'Объединение создаёт циклическую ссылку и запрещено.',
      );
    }

    // Defensive check for duplicate external links across source and target
    const conflictsRes = await tx.execute(sql`
      SELECT s.source, s.external_id
      FROM customer_external_links s
      JOIN customer_external_links t
        ON t.source = s.source AND t.external_id = s.external_id
      WHERE s.customer_id = ${source.id}::uuid
        AND t.customer_id = ${target.id}::uuid
      LIMIT 1
    `);
    if (normalizeRows<Record<string, unknown>>(conflictsRes).length > 0) {
      throw new AppError(
        409,
        'CUSTOMER_EXTERNAL_LINK_CONFLICT',
        'Обнаружен конфликт внешних привязок между исходной и целевой карточками.',
      );
    }

    // 1. Transfer sales.customer_id ONLY (historical amounts, dates, items, statuses untouched)
    const movedSalesRes = await tx.execute(sql`
      UPDATE sales
      SET customer_id = ${target.id}::uuid
      WHERE customer_id = ${source.id}::uuid
      RETURNING id
    `);
    const movedSalesCount = normalizeRows<{ id: string }>(movedSalesRes).length;

    // 2. Transfer returns.customer_id ONLY (historical amounts, dates, items, statuses untouched)
    const movedReturnsRes = await tx.execute(sql`
      UPDATE returns
      SET customer_id = ${target.id}::uuid
      WHERE customer_id = ${source.id}::uuid
      RETURNING id
    `);
    const movedReturnsCount = normalizeRows<{ id: string }>(movedReturnsRes).length;

    // 3. Transfer customer_external_links.customer_id (guarding unique constraint violations)
    let movedExternalLinksCount = 0;
    try {
      const movedLinksRes = await tx.execute(sql`
        UPDATE customer_external_links
        SET customer_id = ${target.id}::uuid
        WHERE customer_id = ${source.id}::uuid
        RETURNING id
      `);
      movedExternalLinksCount = normalizeRows<{ id: string }>(movedLinksRes).length;
    } catch (error) {
      if (extractPgCode(error) === '23505') {
        throw new AppError(
          409,
          'CUSTOMER_EXTERNAL_LINK_CONFLICT',
          'Конфликт уникальности внешних привязок при объединении покупателей.',
        );
      }
      throw error;
    }

    // 4. Transitive merge flattening: any A -> source becomes A -> target directly
    const repointedRes = await tx.execute(sql`
      UPDATE customers
      SET
        merged_into_customer_id = ${target.id}::uuid,
        version = version + 1,
        updated_at = now()
      WHERE merged_into_customer_id = ${source.id}::uuid
      RETURNING id
    `);
    const repointedMergedChildrenCount = normalizeRows<{ id: string }>(repointedRes).length;

    // 5. Mark source as merged (soft, never deleted)
    const nextSourceVersion = sourceVersion + 1;
    await tx.execute(sql`
      UPDATE customers
      SET
        merged_into_customer_id = ${target.id}::uuid,
        is_active = FALSE,
        archived_at = COALESCE(archived_at, now()),
        version = ${nextSourceVersion},
        updated_at = now()
      WHERE id = ${source.id}::uuid
    `);

    // 6. Bump target version for concurrent edit safety
    const nextTargetVersion = targetVersion + 1;
    await tx.execute(sql`
      UPDATE customers
      SET
        version = ${nextTargetVersion},
        updated_at = now()
      WHERE id = ${target.id}::uuid
    `);

    // 7. Strict transactional audit records (no PII)
    const sourceAudit = await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'customer.merged',
        entityType: 'customer',
        entityId: source.id,
        oldValues: {
          isActive: source.is_active,
          mergedIntoCustomerId: null,
          version: sourceVersion,
        },
        newValues: {
          isActive: false,
          mergedIntoCustomerId: target.id,
          version: nextSourceVersion,
          movedSalesCount,
          movedReturnsCount,
          movedExternalLinksCount,
          repointedMergedChildrenCount,
          ...(input.reason ? { reason: input.reason } : {}),
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    await writeAuditLogStrict(
      {
        actorUserId: actor.userId,
        source: actor.auditSource ?? 'api',
        action: 'customer.merge_target_updated',
        entityType: 'customer',
        entityId: target.id,
        oldValues: {
          version: targetVersion,
        },
        newValues: {
          version: nextTargetVersion,
          mergedFromCustomerId: source.id,
          movedSalesCount,
          movedReturnsCount,
          movedExternalLinksCount,
          repointedMergedChildrenCount,
          ...(input.reason ? { reason: input.reason } : {}),
        },
        result: 'success',
        requestId: actor.requestId ?? null,
      },
      tx,
    );

    return {
      sourceCustomerId: source.id,
      targetCustomerId: target.id,
      sourceVersion: nextSourceVersion,
      targetVersion: nextTargetVersion,
      movedSalesCount,
      movedReturnsCount,
      movedExternalLinksCount,
      repointedMergedChildrenCount,
      auditLogId: sourceAudit.id,
    };
  });
}
