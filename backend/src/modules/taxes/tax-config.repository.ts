import { and, asc, desc, eq, inArray, isNull, lte, or, gte, sql } from 'drizzle-orm';
import {
  categories,
  ffdReferenceRegistry,
  preFiscalValidationLogs,
  products,
  productTaxAttributes,
  taxActivityTypes,
  taxPatents,
  taxpayerProfiles,
  taxRegimeAssignments,
  taxRegimes,
  taxRegimeVersions,
  taxVatProfiles,
  users,
  warehouses,
} from '../../db/schema/index.ts';
import { db, type DbExecutor } from '../../infrastructure/database/pool.ts';

/* ============================================================================
 * Stage 4B.0 — Tax Configuration & FFD Registry Repository (10 Contour N.1 tables)
 * Strictly parameterized Drizzle ORM queries; zero raw string interpolation.
 * ============================================================================ */

export async function getActiveTaxpayerProfileRepo(executor: DbExecutor = db) {
  const rows = await executor
    .select()
    .from(taxpayerProfiles)
    .where(eq(taxpayerProfiles.isActive, true))
    .limit(1);
  return rows[0] ?? null;
}

export async function insertTaxpayerProfileRepo(
  values: typeof taxpayerProfiles.$inferInsert,
  executor: DbExecutor,
) {
  const [row] = await executor.insert(taxpayerProfiles).values(values).returning();
  return row!;
}

export async function updateTaxpayerProfileWithVersionRepo(
  id: string,
  expectedVersion: number,
  values: Partial<typeof taxpayerProfiles.$inferInsert>,
  executor: DbExecutor,
) {
  const [row] = await executor
    .update(taxpayerProfiles)
    .set({
      ...values,
      version: expectedVersion + 1,
      updatedAt: new Date(),
    })
    .where(and(eq(taxpayerProfiles.id, id), eq(taxpayerProfiles.version, expectedVersion)))
    .returning();
  return row ?? null;
}

export async function listTaxRegimesRepo(executor: DbExecutor = db) {
  return executor
    .select()
    .from(taxRegimes)
    .where(eq(taxRegimes.isActive, true))
    .orderBy(asc(taxRegimes.ffdSnoBitIndex), asc(taxRegimes.code));
}

export async function getTaxRegimeByIdRepo(id: string, executor: DbExecutor = db) {
  const rows = await executor.select().from(taxRegimes).where(eq(taxRegimes.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function listTaxRegimeVersionsRepo(
  filters: { taxRegimeId?: string; regionCode?: string | null } = {},
  executor: DbExecutor = db,
) {
  const conditions = [];
  if (filters.taxRegimeId) {
    conditions.push(eq(taxRegimeVersions.taxRegimeId, filters.taxRegimeId));
  }
  if (filters.regionCode !== undefined) {
    conditions.push(
      filters.regionCode === null
        ? isNull(taxRegimeVersions.regionCode)
        : eq(taxRegimeVersions.regionCode, filters.regionCode),
    );
  }

  return executor
    .select({
      version: taxRegimeVersions,
      regimeCode: taxRegimes.code,
      regimeName: taxRegimes.name,
    })
    .from(taxRegimeVersions)
    .innerJoin(taxRegimes, eq(taxRegimeVersions.taxRegimeId, taxRegimes.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(asc(taxRegimes.code), desc(taxRegimeVersions.effectiveFrom), desc(taxRegimeVersions.versionNumber));
}

export async function getTaxRegimeVersionByIdRepo(id: string, executor: DbExecutor = db) {
  const rows = await executor
    .select({
      version: taxRegimeVersions,
      regimeCode: taxRegimes.code,
      regimeName: taxRegimes.name,
    })
    .from(taxRegimeVersions)
    .innerJoin(taxRegimes, eq(taxRegimeVersions.taxRegimeId, taxRegimes.id))
    .where(eq(taxRegimeVersions.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function getNextTaxRegimeVersionNumberRepo(
  taxRegimeId: string,
  regionCode: string | null,
  effectiveFrom: string,
  executor: DbExecutor,
): Promise<number> {
  const rows = await executor
    .select({
      maxVer: sql<number>`COALESCE(MAX(${taxRegimeVersions.versionNumber}), 0)`,
    })
    .from(taxRegimeVersions)
    .where(
      and(
        eq(taxRegimeVersions.taxRegimeId, taxRegimeId),
        regionCode === null
          ? isNull(taxRegimeVersions.regionCode)
          : eq(taxRegimeVersions.regionCode, regionCode),
        eq(taxRegimeVersions.effectiveFrom, effectiveFrom),
      ),
    );
  return Number(rows[0]?.maxVer ?? 0) + 1;
}

export async function insertTaxRegimeVersionRepo(
  values: typeof taxRegimeVersions.$inferInsert,
  executor: DbExecutor,
) {
  const [row] = await executor.insert(taxRegimeVersions).values(values).returning();
  return row!;
}

export async function closeTaxRegimeVersionEffectiveToRepo(
  id: string,
  effectiveTo: string,
  executor: DbExecutor,
) {
  const [row] = await executor
    .update(taxRegimeVersions)
    .set({ effectiveTo })
    .where(and(eq(taxRegimeVersions.id, id), isNull(taxRegimeVersions.effectiveTo)))
    .returning();
  return row ?? null;
}

export async function listTaxVatProfilesRepo(
  taxpayerProfileId: string,
  executor: DbExecutor = db,
) {
  return executor
    .select()
    .from(taxVatProfiles)
    .where(eq(taxVatProfiles.taxpayerProfileId, taxpayerProfileId))
    .orderBy(desc(taxVatProfiles.effectiveFrom), desc(taxVatProfiles.createdAt));
}

export async function insertTaxVatProfileRepo(
  values: typeof taxVatProfiles.$inferInsert,
  executor: DbExecutor,
) {
  const [row] = await executor.insert(taxVatProfiles).values(values).returning();
  return row!;
}

export async function listTaxActivityTypesRepo(
  taxpayerProfileId: string,
  executor: DbExecutor = db,
) {
  return executor
    .select()
    .from(taxActivityTypes)
    .where(eq(taxActivityTypes.taxpayerProfileId, taxpayerProfileId))
    .orderBy(asc(taxActivityTypes.code));
}

export async function getTaxActivityTypeByIdRepo(id: string, executor: DbExecutor = db) {
  const rows = await executor
    .select()
    .from(taxActivityTypes)
    .where(eq(taxActivityTypes.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function insertTaxActivityTypeRepo(
  values: typeof taxActivityTypes.$inferInsert,
  executor: DbExecutor,
) {
  const [row] = await executor.insert(taxActivityTypes).values(values).returning();
  return row!;
}

export async function updateTaxActivityTypeRepo(
  id: string,
  values: Partial<typeof taxActivityTypes.$inferInsert>,
  executor: DbExecutor,
) {
  const [row] = await executor
    .update(taxActivityTypes)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(taxActivityTypes.id, id))
    .returning();
  return row ?? null;
}

export async function listTaxPatentsRepo(
  taxpayerProfileId: string,
  executor: DbExecutor = db,
) {
  return executor
    .select({
      patent: taxPatents,
      activityTypeName: taxActivityTypes.name,
      warehouseName: warehouses.name,
    })
    .from(taxPatents)
    .leftJoin(taxActivityTypes, eq(taxPatents.activityTypeId, taxActivityTypes.id))
    .leftJoin(warehouses, eq(taxPatents.warehouseId, warehouses.id))
    .where(eq(taxPatents.taxpayerProfileId, taxpayerProfileId))
    .orderBy(desc(taxPatents.validFrom), asc(taxPatents.patentNumber));
}

export async function getTaxPatentByIdRepo(id: string, executor: DbExecutor = db) {
  const rows = await executor
    .select({
      patent: taxPatents,
      activityTypeName: taxActivityTypes.name,
      warehouseName: warehouses.name,
    })
    .from(taxPatents)
    .leftJoin(taxActivityTypes, eq(taxPatents.activityTypeId, taxActivityTypes.id))
    .leftJoin(warehouses, eq(taxPatents.warehouseId, warehouses.id))
    .where(eq(taxPatents.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function insertTaxPatentRepo(
  values: typeof taxPatents.$inferInsert,
  executor: DbExecutor,
) {
  const [row] = await executor.insert(taxPatents).values(values).returning();
  return row!;
}

export async function updateTaxPatentStatusRepo(
  id: string,
  values: { status: string; lostRightAt: string | null; note?: string | null },
  executor: DbExecutor,
) {
  const [row] = await executor
    .update(taxPatents)
    .set({
      status: values.status,
      lostRightAt: values.lostRightAt,
      ...(values.note !== undefined ? { note: values.note } : {}),
      updatedAt: new Date(),
    })
    .where(eq(taxPatents.id, id))
    .returning();
  return row ?? null;
}

export async function listTaxRegimeAssignmentsRepo(
  taxpayerProfileId: string,
  executor: DbExecutor = db,
) {
  return executor
    .select({
      assignment: taxRegimeAssignments,
      regime: taxRegimes,
      activityTypeName: taxActivityTypes.name,
      warehouseName: warehouses.name,
      patentNumber: taxPatents.patentNumber,
    })
    .from(taxRegimeAssignments)
    .innerJoin(taxRegimes, eq(taxRegimeAssignments.taxRegimeId, taxRegimes.id))
    .leftJoin(taxActivityTypes, eq(taxRegimeAssignments.activityTypeId, taxActivityTypes.id))
    .leftJoin(warehouses, eq(taxRegimeAssignments.warehouseId, warehouses.id))
    .leftJoin(taxPatents, eq(taxRegimeAssignments.patentId, taxPatents.id))
    .where(eq(taxRegimeAssignments.taxpayerProfileId, taxpayerProfileId))
    .orderBy(asc(taxRegimeAssignments.priority), desc(taxRegimeAssignments.effectiveFrom));
}

export async function listOverlappingRegimeAssignmentsRepo(
  taxpayerProfileId: string,
  effectiveFrom: string,
  effectiveTo: string | null,
  executor: DbExecutor,
) {
  const upperBound = effectiveTo ?? '9999-12-31';
  return executor
    .select({
      assignment: taxRegimeAssignments,
      regime: taxRegimes,
    })
    .from(taxRegimeAssignments)
    .innerJoin(taxRegimes, eq(taxRegimeAssignments.taxRegimeId, taxRegimes.id))
    .where(
      and(
        eq(taxRegimeAssignments.taxpayerProfileId, taxpayerProfileId),
        lte(taxRegimeAssignments.effectiveFrom, upperBound),
        or(
          isNull(taxRegimeAssignments.effectiveTo),
          gte(taxRegimeAssignments.effectiveTo, effectiveFrom),
        ),
      ),
    );
}

export async function insertTaxRegimeAssignmentRepo(
  values: typeof taxRegimeAssignments.$inferInsert,
  executor: DbExecutor,
) {
  const [row] = await executor.insert(taxRegimeAssignments).values(values).returning();
  return row!;
}

export async function closeTaxRegimeAssignmentRepo(
  id: string,
  effectiveTo: string,
  executor: DbExecutor,
) {
  const [row] = await executor
    .update(taxRegimeAssignments)
    .set({ effectiveTo })
    .where(eq(taxRegimeAssignments.id, id))
    .returning();
  return row ?? null;
}

export async function listProductTaxAttributesRepo(
  filters: {
    classificationStatus?: string;
    productId?: string;
    categoryId?: string;
    limit?: number;
  } = {},
  executor: DbExecutor = db,
) {
  const conditions = [];
  if (filters.classificationStatus) {
    conditions.push(eq(productTaxAttributes.classificationStatus, filters.classificationStatus));
  }
  if (filters.productId) {
    conditions.push(eq(productTaxAttributes.productId, filters.productId));
  }
  if (filters.categoryId) {
    conditions.push(eq(productTaxAttributes.categoryId, filters.categoryId));
  }

  return executor
    .select({
      attr: productTaxAttributes,
      productName: products.name,
      productSku: products.sku,
      categoryName: categories.name,
      activityTypeName: taxActivityTypes.name,
    })
    .from(productTaxAttributes)
    .leftJoin(products, eq(productTaxAttributes.productId, products.id))
    .leftJoin(categories, eq(productTaxAttributes.categoryId, categories.id))
    .leftJoin(taxActivityTypes, eq(productTaxAttributes.activityTypeId, taxActivityTypes.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(productTaxAttributes.effectiveFrom), desc(productTaxAttributes.createdAt))
    .limit(filters.limit ?? 200);
}

export async function listProductTaxAttributesForLookupRepo(
  productIds: string[],
  categoryIds: string[],
  executor: DbExecutor = db,
) {
  const conditions = [];
  if (productIds.length > 0) {
    conditions.push(inArray(productTaxAttributes.productId, productIds));
  }
  if (categoryIds.length > 0) {
    conditions.push(inArray(productTaxAttributes.categoryId, categoryIds));
  }
  if (conditions.length === 0) return [];

  return executor
    .select()
    .from(productTaxAttributes)
    .where(conditions.length === 1 ? conditions[0] : or(...conditions))
    .orderBy(desc(productTaxAttributes.effectiveFrom), desc(productTaxAttributes.createdAt));
}

export async function insertProductTaxAttributeRepo(
  values: typeof productTaxAttributes.$inferInsert,
  executor: DbExecutor,
) {
  const [row] = await executor.insert(productTaxAttributes).values(values).returning();
  return row!;
}

export async function listFfdReferenceRegistryRepo(
  filters: { registryKind?: string; tagNumber?: number } = {},
  executor: DbExecutor = db,
) {
  const conditions = [];
  if (filters.registryKind) {
    conditions.push(eq(ffdReferenceRegistry.registryKind, filters.registryKind));
  }
  if (filters.tagNumber !== undefined) {
    conditions.push(eq(ffdReferenceRegistry.tagNumber, filters.tagNumber));
  }

  return executor
    .select()
    .from(ffdReferenceRegistry)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(
      asc(ffdReferenceRegistry.tagNumber),
      asc(ffdReferenceRegistry.effectiveFrom),
      asc(ffdReferenceRegistry.code),
    );
}

export async function insertFfdReferenceEntryRepo(
  values: typeof ffdReferenceRegistry.$inferInsert,
  executor: DbExecutor,
) {
  const [row] = await executor.insert(ffdReferenceRegistry).values(values).returning();
  return row!;
}

export async function insertPreFiscalValidationLogRepo(
  values: typeof preFiscalValidationLogs.$inferInsert,
  executor: DbExecutor,
) {
  const [row] = await executor.insert(preFiscalValidationLogs).values(values).returning();
  return row!;
}

export async function getPreFiscalValidationLogByIdRepo(
  id: string,
  executor: DbExecutor = db,
) {
  const rows = await executor
    .select()
    .from(preFiscalValidationLogs)
    .where(eq(preFiscalValidationLogs.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function getPreFiscalValidationLogByIdempotencyKeyRepo(
  idempotencyKey: string,
  executor: DbExecutor = db,
) {
  const rows = await executor
    .select()
    .from(preFiscalValidationLogs)
    .where(eq(preFiscalValidationLogs.idempotencyKey, idempotencyKey))
    .limit(1);
  return rows[0] ?? null;
}

export async function listPreFiscalValidationLogsRepo(
  filters: { decision?: string; documentId?: string; limit?: number } = {},
  executor: DbExecutor = db,
) {
  const conditions = [];
  if (filters.decision) {
    conditions.push(eq(preFiscalValidationLogs.decision, filters.decision));
  }
  if (filters.documentId) {
    conditions.push(eq(preFiscalValidationLogs.documentId, filters.documentId));
  }

  const actorUsers = users;
  const rows = await executor
    .select({
      log: preFiscalValidationLogs,
      actorName: actorUsers.fullName,
    })
    .from(preFiscalValidationLogs)
    .leftJoin(actorUsers, eq(preFiscalValidationLogs.actorUserId, actorUsers.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(preFiscalValidationLogs.createdAt))
    .limit(filters.limit ?? 100);

  const overrideUserIds = Array.from(
    new Set(
      rows
        .map((r) => r.log.overriddenByUserId)
        .filter((id): id is string => typeof id === 'string'),
    ),
  );

  const overrideUserMap = new Map<string, string>();
  if (overrideUserIds.length > 0) {
    const overrideUsers = await executor
      .select({ id: users.id, fullName: users.fullName })
      .from(users)
      .where(inArray(users.id, overrideUserIds));
    for (const u of overrideUsers) {
      overrideUserMap.set(u.id, u.fullName);
    }
  }

  return rows.map((r) => ({
    log: r.log,
    actorName: r.actorName ?? null,
    overriddenByName: r.log.overriddenByUserId
      ? (overrideUserMap.get(r.log.overriddenByUserId) ?? null)
      : null,
  }));
}

export async function listTaxLookupWarehousesAndCategoriesRepo(executor: DbExecutor = db) {
  const [whs, cats] = await Promise.all([
    executor
      .select({ id: warehouses.id, code: warehouses.code, name: warehouses.name, address: warehouses.address })
      .from(warehouses)
      .where(eq(warehouses.isActive, true))
      .orderBy(asc(warehouses.name)),
    executor
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.isActive, true))
      .orderBy(asc(categories.name))
      .limit(200),
  ]);
  return { warehouses: whs, categories: cats };
}
