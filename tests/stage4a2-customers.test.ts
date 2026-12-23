import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import {
  canManageCustomerLifecycle,
  DEFAULT_ROLE_PERMISSIONS,
  normalizeCustomerEmailInput,
  normalizeCustomerPhoneInput,
} from '../shared/index.ts';
import { pool, withTransaction } from '../backend/src/infrastructure/database/pool.ts';
import {
  archiveCustomerService,
  checkCustomerDuplicatesService,
  createCustomerService,
  executeCustomerMergeService,
  previewCustomerMergeService,
  restoreCustomerService,
  updateCustomerService,
  type CustomerActorContext,
} from '../backend/src/services/customers-operational.service.ts';
import {
  getCustomerDetailByIdRepo,
  getCustomersSummaryRepo,
  listCustomersRepo,
} from '../backend/src/repositories/customers.repository.ts';
import {
  PRE_CUTOVER_CLEANUP_CONFIRMATION,
  cleanupPreCutoverTestData,
} from '../backend/src/services/pre-cutover-cleanup.service.ts';
import { AppError } from '../backend/src/services/auth.service.ts';

function normalizeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as T[];
  }
  return [];
}

function makeActor(userId: string, role: 'owner' | 'admin' | 'manager' | 'seller' | 'warehouse' | 'finance'): CustomerActorContext {
  return {
    userId,
    roles: [role],
    permissions: DEFAULT_ROLE_PERMISSIONS[role],
    auditSource: 'api',
    requestId: `test-4a2-${randomUUID()}`,
  };
}

test('Stage 4A.2 phone & email normalization and role helper', () => {
  // Russian phones -> +7XXXXXXXXXX
  assert.deepEqual(normalizeCustomerPhoneInput('+7 (999) 123-45-67'), {
    ok: true,
    value: '+79991234567',
  });
  assert.deepEqual(normalizeCustomerPhoneInput('8-999-123-45-67'), {
    ok: true,
    value: '+79991234567',
  });
  assert.deepEqual(normalizeCustomerPhoneInput('79991234567'), {
    ok: true,
    value: '+79991234567',
  });
  assert.deepEqual(normalizeCustomerPhoneInput('999 123 45 67'), {
    ok: true,
    value: '+79991234567',
  });

  // International formats preserved cleanly
  assert.deepEqual(normalizeCustomerPhoneInput('+44 20 7946 0958'), {
    ok: true,
    value: '+442079460958',
  });
  assert.deepEqual(normalizeCustomerPhoneInput('+1 (555) 234-5678'), {
    ok: true,
    value: '+15552345678',
  });
  assert.deepEqual(normalizeCustomerPhoneInput('0049 30 123456'), {
    ok: true,
    value: '+4930123456',
  });
  assert.deepEqual(normalizeCustomerPhoneInput('   '), { ok: true, value: null });

  // Invalid phone rejected
  assert.equal(normalizeCustomerPhoneInput('abc-123').ok, false);
  assert.equal(normalizeCustomerPhoneInput('12345').ok, false);
  assert.equal(normalizeCustomerPhoneInput('+7+9991234567').ok, false);

  // Email preserves display casing, provides lowercase comparison key
  assert.deepEqual(normalizeCustomerEmailInput('  Alice.Smith@Example.COM  '), {
    ok: true,
    displayEmail: 'Alice.Smith@Example.COM',
    comparisonEmail: 'alice.smith@example.com',
  });
  assert.deepEqual(normalizeCustomerEmailInput(''), {
    ok: true,
    displayEmail: null,
    comparisonEmail: null,
  });
  assert.equal(normalizeCustomerEmailInput('not-an-email').ok, false);

  // Role lifecycle helper
  assert.equal(canManageCustomerLifecycle(['owner']), true);
  assert.equal(canManageCustomerLifecycle(['admin']), true);
  assert.equal(canManageCustomerLifecycle(['manager']), true);
  assert.equal(canManageCustomerLifecycle([{ code: 'seller' }]), false);
  assert.equal(canManageCustomerLifecycle(['warehouse']), false);
  assert.equal(canManageCustomerLifecycle(['finance']), false);
});

async function isMigration0014Applied(): Promise<boolean> {
  try {
    const res = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM schema_migrations WHERE filename = '0014_stage4a_sales_returns_customers.sql'
       ) AS exists`,
    );
    return Boolean(res.rows[0]?.exists);
  } catch {
    return false;
  }
}

test('Stage 4A.2 live Neon: CRUD, duplicates, locking, archive/restore, RBAC, merge, transitive chain, rollback, and analytics invariance', async (t) => {
  if (!(await isMigration0014Applied())) {
    t.skip('Migration 0014_stage4a_sales_returns_customers.sql is not applied on target DB');
    return;
  }

  const actorRes = await pool.query<{ id: string }>(`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`);
  const actorUserId = actorRes.rows[0]?.id;
  assert.ok(actorUserId, 'Expected at least 1 existing user in Neon');

  const whRes = await pool.query<{ id: string }>(`SELECT id FROM warehouses ORDER BY created_at ASC LIMIT 1`);
  const realWhId = whRes.rows[0]?.id;
  assert.ok(realWhId, 'Expected at least 1 warehouse in Neon');

  const prodRes = await pool.query<{ id: string; name: string }>(`SELECT id, name FROM products ORDER BY created_at ASC LIMIT 1`);
  const realProd = prodRes.rows[0];
  assert.ok(realProd, 'Expected at least 1 product in Neon');

  // Snapshot CloudShop baseline & published customer_metrics invariance
  const baselineRes = await pool.query<{
    cs_customers: number;
    cs_sales: number;
    cs_returns: number;
    cm_count: number;
    cm_sum_net: string;
  }>(`
    SELECT
      (SELECT count(*)::int FROM customers WHERE source = 'cloudshop') AS cs_customers,
      (SELECT count(*)::int FROM sales WHERE source = 'cloudshop') AS cs_sales,
      (SELECT count(*)::int FROM returns WHERE source = 'cloudshop') AS cs_returns,
      (SELECT count(*)::int FROM customer_metrics) AS cm_count,
      (SELECT COALESCE(SUM(net_spent), 0)::numeric(14,2)::text FROM customer_metrics) AS cm_sum_net
  `);
  const baseline = baselineRes.rows[0]!;

  const owner = makeActor(actorUserId, 'owner');
  const manager = makeActor(actorUserId, 'manager');
  const seller = makeActor(actorUserId, 'seller');
  const warehouse = makeActor(actorUserId, 'warehouse');

  // Unique synthetic contacts so we never collide with historical CloudShop rows
  const tag = randomUUID().slice(0, 8);
  const phoneDigits = String(Date.now()).slice(-7);
  const phoneRaw1 = `8 (999) ${phoneDigits.slice(0, 3)}-${phoneDigits.slice(3, 5)}-${phoneDigits.slice(5, 7)}`;
  const phoneNorm1 = `+7999${phoneDigits}`;
  const phoneAlt = `+7 999 ${phoneDigits.slice(0, 3)} ${phoneDigits.slice(3, 5)} ${phoneDigits.slice(5, 7)}`;
  const emailDisplay = `Stage4A2.${tag}@Example.TEST`;
  const emailLower = emailDisplay.toLowerCase();

  const createdCustomerIds: string[] = [];
  const createdSaleIds: string[] = [];
  const createdReturnIds: string[] = [];
  const createdExternalLinkIds: string[] = [];
  const rollbackTriggerName = `trg_test_4a2_fail_${tag}`;
  const rollbackFnName = `fn_test_4a2_fail_${tag}`;

  try {
    // 1. Create customer (seller IS allowed per RBAC E.3!)
    const custA = await createCustomerService(seller, {
      fullName: `TEST4A2 Alpha ${tag}`,
      phone: phoneRaw1,
      email: emailDisplay,
      gender: 'male',
      birthday: '1991-05-15',
      personalDiscountPct: '5.5',
      customerGroupCode: 'test_group',
      notes: 'Initial note',
      allowDuplicate: false,
    });
    createdCustomerIds.push(custA.id);
    assert.equal(custA.source, 'erp');
    assert.equal(custA.phone, phoneNorm1);
    assert.equal(custA.email, emailDisplay); // display casing preserved
    assert.equal(custA.version, 1);
    assert.equal(custA.isActive, true);
    assert.equal(custA.discountPercent, '5.50');
    assert.ok(custA.erpManagedFields.includes('phone_normalized'));
    assert.ok(custA.erpManagedFields.includes('email'));

    // Audit entry for customer.created exists and contains NO raw phone/email PII
    const createAuditRes = await pool.query<{ new_values: Record<string, unknown> }>(
      `SELECT new_values FROM audit_logs WHERE entity_type = 'customer' AND entity_id = $1 AND action = 'customer.created' ORDER BY created_at DESC LIMIT 1`,
      [custA.id],
    );
    const auditJson = JSON.stringify(createAuditRes.rows[0]?.new_values ?? {});
    assert.ok(!auditJson.includes(phoneNorm1), 'Audit log must not contain raw phone');
    assert.ok(!auditJson.toLowerCase().includes(emailLower), 'Audit log must not contain raw email');

    // Warehouse role denied
    await assert.rejects(
      () => createCustomerService(warehouse, { fullName: `TEST4A2 Denied ${tag}`, allowDuplicate: false }),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );

    // 2. Duplicate check finds active match by normalized phone and case-insensitive email
    const dupCheck = await checkCustomerDuplicatesService(seller, {
      phone: phoneAlt,
      email: emailLower,
    });
    assert.equal(dupCheck.hasDuplicates, true);
    const matchA = dupCheck.duplicates.find((d) => d.id === custA.id);
    assert.ok(matchA, 'Expected custA in duplicate check');
    assert.ok(matchA.matchedBy.includes('phone'));
    assert.ok(matchA.matchedBy.includes('email'));

    // Excluding self returns no duplicate
    const selfCheck = await checkCustomerDuplicatesService(seller, {
      phone: phoneAlt,
      email: emailLower,
      excludeCustomerId: custA.id,
    });
    assert.equal(selfCheck.duplicates.some((d) => d.id === custA.id), false);

    // 3. Create without allowDuplicate rejected with 409 CUSTOMER_POTENTIAL_DUPLICATE
    await assert.rejects(
      () =>
        createCustomerService(seller, {
          fullName: `TEST4A2 Beta ${tag}`,
          phone: phoneAlt,
          email: null,
          allowDuplicate: false,
        }),
      (err: unknown) =>
        err instanceof AppError && err.statusCode === 409 && err.code === 'CUSTOMER_POTENTIAL_DUPLICATE',
    );

    // 4. Create WITH allowDuplicate: true succeeds consciously
    const custB = await createCustomerService(owner, {
      fullName: `TEST4A2 Beta ${tag}`,
      phone: phoneAlt,
      email: `beta.${tag}@Example.TEST`,
      notes: 'Confirmed separate card',
      allowDuplicate: true,
    });
    createdCustomerIds.push(custB.id);
    assert.equal(custB.phone, phoneNorm1);
    const dupAuditRes = await pool.query<{ new_values: { duplicateWarningConfirmed?: boolean; matchedCustomerIds?: string[] } }>(
      `SELECT new_values FROM audit_logs WHERE entity_type = 'customer' AND entity_id = $1 AND action = 'customer.created' ORDER BY created_at DESC LIMIT 1`,
      [custB.id],
    );
    assert.equal(dupAuditRes.rows[0]?.new_values?.duplicateWarningConfirmed, true);
    assert.ok(dupAuditRes.rows[0]?.new_values?.matchedCustomerIds?.includes(custA.id));

    // Create customer C (final merge target)
    const custC = await createCustomerService(owner, {
      fullName: `TEST4A2 Gamma ${tag}`,
      phone: `+44 20 7946 ${phoneDigits.slice(0, 4)}`,
      email: `gamma.${tag}@Example.TEST`,
      allowDuplicate: false,
    });
    createdCustomerIds.push(custC.id);

    // 5. Edit & optimistic locking
    const updatedA = await updateCustomerService(seller, custA.id, {
      expectedVersion: 1,
      notes: 'Updated note by seller',
    });
    assert.equal(updatedA.version, 2);
    assert.equal(updatedA.notes, 'Updated note by seller');

    // Stale version fails with 409 DOCUMENT_VERSION_CONFLICT
    await assert.rejects(
      () =>
        updateCustomerService(manager, custA.id, {
          expectedVersion: 1,
          notes: 'Stale overwrite attempt',
        }),
      (err: unknown) =>
        err instanceof AppError && err.statusCode === 409 && err.code === 'DOCUMENT_VERSION_CONFLICT',
    );

    // 6. RBAC: seller CANNOT archive, restore, preview merge, or execute merge
    await assert.rejects(
      () => archiveCustomerService(seller, custA.id, { expectedVersion: updatedA.version }),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () =>
        previewCustomerMergeService(seller, {
          sourceCustomerId: custA.id,
          targetCustomerId: custB.id,
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () =>
        executeCustomerMergeService(seller, {
          sourceCustomerId: custA.id,
          targetCustomerId: custB.id,
        }),
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );

    // 7. Archive & restore by manager; archived customer excluded from active list & active duplicate check
    const archivedA = await archiveCustomerService(manager, custA.id, {
      expectedVersion: updatedA.version,
      reason: 'Temporary archive test',
    });
    assert.equal(archivedA.isActive, false);
    assert.ok(archivedA.archivedAt);
    assert.equal(archivedA.version, 3);

    const activeList = await listCustomersRepo({
      q: `TEST4A2 Alpha ${tag}`,
      status: 'active',
      activity: 'all',
      contacts: 'all',
      sortBy: 'full_name',
      sortDir: 'asc',
      page: 1,
      pageSize: 20,
    });
    assert.equal(activeList.items.some((c) => c.id === custA.id), false);

    const archivedList = await listCustomersRepo({
      q: `TEST4A2 Alpha ${tag}`,
      status: 'archived',
      activity: 'all',
      contacts: 'all',
      sortBy: 'full_name',
      sortDir: 'asc',
      page: 1,
      pageSize: 20,
    });
    assert.equal(archivedList.items.some((c) => c.id === custA.id), true);

    // Duplicate check excludes archived customer A (only B should match phone)
    const dupAfterArchive = await checkCustomerDuplicatesService(manager, {
      phone: phoneNorm1,
      email: emailLower,
    });
    assert.equal(dupAfterArchive.duplicates.some((d) => d.id === custA.id), false);
    assert.equal(dupAfterArchive.duplicates.some((d) => d.id === custB.id), true);

    // Seller cannot restore either
    await assert.rejects(
      () => restoreCustomerService(seller, custA.id, { expectedVersion: archivedA.version }),
      (err: unknown) => err instanceof AppError && err.statusCode === 403,
    );

    // Cannot merge INTO archived customer A
    await assert.rejects(
      () =>
        executeCustomerMergeService(manager, {
          sourceCustomerId: custB.id,
          targetCustomerId: custA.id,
        }),
      (err: unknown) =>
        err instanceof AppError && err.statusCode === 409 && err.code === 'CUSTOMER_TARGET_ARCHIVED',
    );

    const restoredA = await restoreCustomerService(manager, custA.id, {
      expectedVersion: archivedA.version,
      reason: 'Restore test',
    });
    assert.equal(restoredA.isActive, true);
    assert.equal(restoredA.archivedAt, null);
    assert.equal(restoredA.version, 4);

    // 8. Seed isolated pre-cutover ERP sales, returns & external links for A and B
    const saleAId = randomUUID();
    const saleADraftId = randomUUID();
    const saleBId = randomUUID();
    const retAId = randomUUID();
    const extLinkAId = randomUUID();
    const extLinkBId = randomUUID();
    createdSaleIds.push(saleAId, saleADraftId, saleBId);
    createdReturnIds.push(retAId);
    createdExternalLinkIds.push(extLinkAId, extLinkBId);

    const saleADate = '2026-07-01T10:15:00.000Z';
    const saleBDate = '2026-07-02T14:30:00.000Z';
    const retADate = '2026-07-03T09:00:00.000Z';

    await withTransaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO sales (
          id, sale_number, channel, warehouse_id, customer_id, status, sold_at, posted_at,
          subtotal_amount, discount_amount, total_amount, source, is_pre_cutover_test, actor_user_id
        ) VALUES
          (${saleAId}::uuid, ${`T4A2-SA-${tag}`}, 'retail_pos', ${realWhId}::uuid, ${custA.id}::uuid, 'posted', ${saleADate}::timestamptz, ${saleADate}::timestamptz, 1200.00, 100.00, 1100.00, 'erp', TRUE, ${actorUserId}::uuid),
          (${saleADraftId}::uuid, ${`T4A2-SAD-${tag}`}, 'retail_pos', ${realWhId}::uuid, ${custA.id}::uuid, 'draft', ${saleADate}::timestamptz, NULL, 999.00, 0.00, 999.00, 'erp', TRUE, ${actorUserId}::uuid),
          (${saleBId}::uuid, ${`T4A2-SB-${tag}`}, 'retail_pos', ${realWhId}::uuid, ${custB.id}::uuid, 'posted', ${saleBDate}::timestamptz, ${saleBDate}::timestamptz, 500.00, 0.00, 500.00, 'erp', TRUE, ${actorUserId}::uuid)
      `);

      await tx.execute(sql`
        INSERT INTO sale_items (sale_id, product_id, product_name_snapshot, qty, unit_price, discount_amount, line_total)
        VALUES
          (${saleAId}::uuid, ${realProd.id}::uuid, ${realProd.name}, 2.000, 600.00, 100.00, 1100.00),
          (${saleBId}::uuid, ${realProd.id}::uuid, ${realProd.name}, 1.000, 500.00, 0.00, 500.00)
      `);

      await tx.execute(sql`
        INSERT INTO returns (
          id, return_number, return_type, warehouse_id, original_sale_id, customer_id, status,
          returned_at, posted_at, total_amount, source, is_pre_cutover_test, created_by_user_id
        ) VALUES (
          ${retAId}::uuid, ${`T4A2-RA-${tag}`}, 'customer_return', ${realWhId}::uuid, ${saleAId}::uuid, ${custA.id}::uuid, 'posted',
          ${retADate}::timestamptz, ${retADate}::timestamptz, 300.00, 'erp', TRUE, ${actorUserId}::uuid
        )
      `);

      await tx.execute(sql`
        INSERT INTO customer_external_links (id, customer_id, source, external_id)
        VALUES
          (${extLinkAId}::uuid, ${custA.id}::uuid, 'storefront', ${`sf-a-${tag}`}),
          (${extLinkBId}::uuid, ${custB.id}::uuid, 'storefront', ${`sf-b-${tag}`})
      `);
    });

    // Self-merge forbidden
    await assert.rejects(
      () => executeCustomerMergeService(owner, { sourceCustomerId: custA.id, targetCustomerId: custA.id }),
      (err: unknown) => err instanceof AppError && err.statusCode === 400 && err.code === 'CUSTOMER_MERGE_SELF',
    );

    // 9. Atomic rollback test: install temporary trigger that fails on customers update after sales/returns/links UPDATE
    await pool.query(`
      CREATE OR REPLACE FUNCTION ${rollbackFnName}() RETURNS trigger AS $$
      BEGIN
        IF NEW.id = '${custA.id}'::uuid AND NEW.merged_into_customer_id IS NOT NULL THEN
          RAISE EXCEPTION 'simulated_merge_failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await pool.query(`
      CREATE TRIGGER ${rollbackTriggerName}
      BEFORE UPDATE ON customers
      FOR EACH ROW EXECUTE FUNCTION ${rollbackFnName}();
    `);

    await assert.rejects(
      () =>
        executeCustomerMergeService(owner, {
          sourceCustomerId: custA.id,
          targetCustomerId: custB.id,
        }),
      /simulated_merge_failure/,
    );

    // Verify NOTHING moved (atomic rollback!)
    const rbCheck = await pool.query<{ sales_a: number; ret_a: number; links_a: number; merged_into: string | null }>(`
      SELECT
        (SELECT count(*)::int FROM sales WHERE id = $1::uuid AND customer_id = $3::uuid) AS sales_a,
        (SELECT count(*)::int FROM returns WHERE id = $2::uuid AND customer_id = $3::uuid) AS ret_a,
        (SELECT count(*)::int FROM customer_external_links WHERE id = $4::uuid AND customer_id = $3::uuid) AS links_a,
        (SELECT merged_into_customer_id FROM customers WHERE id = $3::uuid) AS merged_into
    `, [saleAId, retAId, custA.id, extLinkAId]);
    assert.equal(rbCheck.rows[0]!.sales_a, 1);
    assert.equal(rbCheck.rows[0]!.ret_a, 1);
    assert.equal(rbCheck.rows[0]!.links_a, 1);
    assert.equal(rbCheck.rows[0]!.merged_into, null);

    // Remove temporary rollback trigger
    await pool.query(`DROP TRIGGER IF EXISTS ${rollbackTriggerName} ON customers`);
    await pool.query(`DROP FUNCTION IF EXISTS ${rollbackFnName}()`);

    // 10. Preview merge A -> B
    const previewAB = await previewCustomerMergeService(manager, {
      sourceCustomerId: custA.id,
      targetCustomerId: custB.id,
    });
    assert.equal(previewAB.canMerge, true);
    assert.equal(previewAB.willTransfer.salesCount, 2); // 1 posted + 1 draft
    assert.equal(previewAB.willTransfer.postedSalesCount, 1);
    assert.equal(previewAB.willTransfer.returnsCount, 1);
    assert.equal(previewAB.willTransfer.externalLinksCount, 1);
    assert.equal(previewAB.willTransfer.transitiveChildrenCount, 0);
    assert.equal(previewAB.projectedTarget.salesCount, 3);
    assert.equal(previewAB.projectedTarget.postedSalesCount, 2);

    // 11. Execute merge A -> B
    const mergeAB = await executeCustomerMergeService(manager, {
      sourceCustomerId: custA.id,
      targetCustomerId: custB.id,
      expectedSourceVersion: previewAB.source.version,
      expectedTargetVersion: previewAB.target.version,
      reason: 'Stage 4A.2 merge test A->B',
    });
    assert.equal(mergeAB.movedSalesCount, 2);
    assert.equal(mergeAB.movedReturnsCount, 1);
    assert.equal(mergeAB.movedExternalLinksCount, 1);
    assert.equal(mergeAB.repointedMergedChildrenCount, 0);

    // Re-merge protection: A -> B again fails with 409 CUSTOMER_ALREADY_MERGED
    await assert.rejects(
      () => executeCustomerMergeService(owner, { sourceCustomerId: custA.id, targetCustomerId: custB.id }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === 'CUSTOMER_ALREADY_MERGED',
    );

    // Re-merge protection: A -> C fails with 409 CUSTOMER_SOURCE_ALREADY_MERGED
    await assert.rejects(
      () => executeCustomerMergeService(owner, { sourceCustomerId: custA.id, targetCustomerId: custC.id }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === 'CUSTOMER_SOURCE_ALREADY_MERGED',
    );

    // Merging INTO merged A fails with 409 CUSTOMER_TARGET_MERGED
    await assert.rejects(
      () => executeCustomerMergeService(owner, { sourceCustomerId: custC.id, targetCustomerId: custA.id }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === 'CUSTOMER_TARGET_MERGED',
    );

    // Cannot edit merged customer A
    await assert.rejects(
      () => updateCustomerService(owner, custA.id, { expectedVersion: mergeAB.sourceVersion, notes: 'should fail' }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === 'CUSTOMER_MERGED',
    );

    // Verify historical sales/returns values untouched (only customer_id changed)
    const histDocRes = await pool.query<{
      customer_id: string;
      total_amount: string;
      subtotal_amount: string;
      discount_amount: string;
      status: string;
      sold_at: Date;
    }>(`SELECT customer_id, total_amount::text, subtotal_amount::text, discount_amount::text, status, sold_at FROM sales WHERE id = $1::uuid`, [saleAId]);
    assert.equal(histDocRes.rows[0]!.customer_id, custB.id);
    assert.equal(histDocRes.rows[0]!.total_amount, '1100.00');
    assert.equal(histDocRes.rows[0]!.subtotal_amount, '1200.00');
    assert.equal(histDocRes.rows[0]!.discount_amount, '100.00');
    assert.equal(histDocRes.rows[0]!.status, 'posted');
    assert.equal(histDocRes.rows[0]!.sold_at.toISOString(), saleADate);

    // 12. Transitive merge B -> C: A must now point directly to C!
    const previewBC = await previewCustomerMergeService(owner, {
      sourceCustomerId: custB.id,
      targetCustomerId: custC.id,
    });
    assert.equal(previewBC.canMerge, true);
    assert.equal(previewBC.willTransfer.transitiveChildrenCount, 1);
    assert.equal(previewBC.willTransfer.salesCount, 3);
    assert.equal(previewBC.willTransfer.returnsCount, 1);
    assert.equal(previewBC.willTransfer.externalLinksCount, 2);

    const mergeBC = await executeCustomerMergeService(owner, {
      sourceCustomerId: custB.id,
      targetCustomerId: custC.id,
      expectedSourceVersion: previewBC.source.version,
      expectedTargetVersion: previewBC.target.version,
      reason: 'Stage 4A.2 transitive merge test B->C',
    });
    assert.equal(mergeBC.repointedMergedChildrenCount, 1);
    assert.equal(mergeBC.movedSalesCount, 3);
    assert.equal(mergeBC.movedReturnsCount, 1);
    assert.equal(mergeBC.movedExternalLinksCount, 2);

    // Verify flattened pointers A -> C, B -> C, C -> NULL
    const chainRes = await pool.query<{ id: string; merged_into_customer_id: string | null; is_active: boolean }>(
      `SELECT id, merged_into_customer_id, is_active FROM customers WHERE id = ANY($1::uuid[])`,
      [[custA.id, custB.id, custC.id]],
    );
    const byId = new Map(chainRes.rows.map((r) => [r.id, r]));
    assert.equal(byId.get(custA.id)?.merged_into_customer_id, custC.id);
    assert.equal(byId.get(custA.id)?.is_active, false);
    assert.equal(byId.get(custB.id)?.merged_into_customer_id, custC.id);
    assert.equal(byId.get(custB.id)?.is_active, false);
    assert.equal(byId.get(custC.id)?.merged_into_customer_id, null);
    assert.equal(byId.get(custC.id)?.is_active, true);

    // Verify KPI on C has NO double counting and respects posted-only (1100 + 500 = 1600, draft 999 excluded!)
    const detailC = await getCustomerDetailByIdRepo(custC.id);
    assert.ok(detailC);
    assert.equal(detailC.customer.salesCount, 2);
    assert.equal(detailC.customer.salesTotal, '1600.00');
    assert.equal(detailC.customer.returnsCount, 1);
    assert.equal(detailC.customer.mergedFromCount, 2);
    assert.equal(detailC.externalLinks.length, 2);

    const detailA = await getCustomerDetailByIdRepo(custA.id);
    assert.ok(detailA);
    assert.equal(detailA.customer.salesCount, 0);
    assert.equal(detailA.customer.returnsCount, 0);
    assert.equal(detailA.customer.mergedIntoCustomerId, custC.id);
    assert.equal(detailA.customer.mergedIntoCustomerName, custC.fullName);

    // Merged filter list includes A and B, not C
    const mergedList = await listCustomersRepo({
      q: tag,
      status: 'merged',
      activity: 'all',
      contacts: 'all',
      sortBy: 'full_name',
      sortDir: 'asc',
      page: 1,
      pageSize: 20,
    });
    assert.equal(mergedList.items.length, 2);
    assert.equal(mergedList.items.some((i) => i.id === custC.id), false);

    // Summary reflects new fields accurately
    const summaryAfter = await getCustomersSummaryRepo();
    assert.ok(summaryAfter.mergedCustomers >= 2);

    // Verify historical customer_metrics untouched
    const cmAfterRes = await pool.query<{ cm_count: number; cm_sum_net: string }>(`
      SELECT
        count(*)::int AS cm_count,
        COALESCE(SUM(net_spent), 0)::numeric(14,2)::text AS cm_sum_net
      FROM customer_metrics
    `);
    assert.equal(cmAfterRes.rows[0]!.cm_count, baseline.cm_count);
    assert.equal(cmAfterRes.rows[0]!.cm_sum_net, baseline.cm_sum_net);
  } finally {
    // Clean up temporary trigger/function defensively
    await pool.query(`DROP TRIGGER IF EXISTS ${rollbackTriggerName} ON customers`).catch(() => {});
    await pool.query(`DROP FUNCTION IF EXISTS ${rollbackFnName}()`).catch(() => {});

    // Clean up test audit entries referencing created test customer IDs
    if (createdCustomerIds.length > 0) {
      await pool.query(
        `DELETE FROM audit_logs WHERE entity_type = 'customer' AND entity_id = ANY($1::text[])`,
        [createdCustomerIds],
      );
    }

    // Use canonical pre-cutover cleanup for all ERP test data
    await cleanupPreCutoverTestData({
      actorUserId,
      userPermissions: DEFAULT_ROLE_PERMISSIONS.owner,
      dryRun: false,
      confirmationPhrase: PRE_CUTOVER_CLEANUP_CONFIRMATION,
      auditSource: 'api',
    });

    // Clean up pre_cutover_cleanup audit log written during test cleanup
    await pool.query(
      `DELETE FROM audit_logs WHERE action = 'system.pre_cutover_cleanup' AND actor_user_id = $1::uuid AND created_at > now() - interval '2 minutes'`,
      [actorUserId],
    );

    // Verify CloudShop baseline is 100% unchanged and zero test rows remain
    const postRes = await pool.query<{
      cs_customers: number;
      cs_sales: number;
      cs_returns: number;
      test_customers: number;
      test_sales: number;
      test_returns: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM customers WHERE source = 'cloudshop') AS cs_customers,
        (SELECT count(*)::int FROM sales WHERE source = 'cloudshop') AS cs_sales,
        (SELECT count(*)::int FROM returns WHERE source = 'cloudshop') AS cs_returns,
        (SELECT count(*)::int FROM customers WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS test_customers,
        (SELECT count(*)::int FROM sales WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS test_sales,
        (SELECT count(*)::int FROM returns WHERE source = 'erp' AND is_pre_cutover_test = TRUE) AS test_returns
    `);
    const post = postRes.rows[0]!;
    assert.equal(post.cs_customers, baseline.cs_customers);
    assert.equal(post.cs_sales, baseline.cs_sales);
    assert.equal(post.cs_returns, baseline.cs_returns);
    assert.equal(post.test_customers, 0);
    assert.equal(post.test_sales, 0);
    assert.equal(post.test_returns, 0);
  }
});
