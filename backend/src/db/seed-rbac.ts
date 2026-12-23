import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import {
  DEFAULT_ROLE_PERMISSIONS,
  SYSTEM_PERMISSIONS,
  SYSTEM_ROLES,
} from '../../../shared/rbac.ts';
import {
  permissions,
  rolePermissions,
  roles,
  systemSettings,
} from './schema/index.ts';
import { appConfig } from '../infrastructure/config/env.ts';
import { closePool, db, type DbExecutor } from '../infrastructure/database/pool.ts';
import { buildPostgresSslOption } from '../infrastructure/database/ssl.ts';
import { logger } from '../infrastructure/logging/logger.ts';
import {
  evaluateNeonCliConfigGuard,
  runNeonLivePreflight,
} from './neon-cli-guard.ts';

const DEFAULT_SYSTEM_SETTINGS: Array<{
  key: string;
  value: unknown;
  description: string;
}> = [
  {
    key: 'store_timezone',
    value: 'Europe/Samara',
    description: 'Часовой пояс магазина для суточных и аналитических срезов (UTC+4)',
  },
  {
    key: 'erp_accounting_mode',
    value: 'cloudshop_transition',
    description: 'Текущий режим источника истины (cloudshop_transition | erp_master)',
  },
  {
    key: 'default_currency',
    value: 'RUB',
    description: 'Основная валюта учёта',
  },
  {
    key: 'reservation_ttl_minutes',
    value: 60,
    description: 'Срок действия неоплаченного онлайн-резерва по умолчанию (минуты)',
  },
  {
    key: 'stock_freshness_threshold_minutes',
    value: 15,
    description: 'Порог свежести остатков для онлайн-резервирования (минуты)',
  },
  {
    key: 'cloudshop_sync_enabled',
    value: false,
    description: 'Включена ли фоновая READ ONLY синхронизация с CloudShop (на старте выключена)',
  },
  {
    key: 'cloudshop_mirror_images_enabled',
    value: false,
    description: 'Включено ли фоновое зеркалирование изображений товаров из CloudShop в хранилище ERP',
  },
  {
    key: 'cloudshop_warehouse_allowlist',
    value: ['5d29ab510bd70c0fae06f8eb'],
    description: 'Белый список external_id активных физических складов CloudShop (финансовые счета и кассы исключены)',
  },
  {
    key: 'cloudshop_payment_account_map',
    value: {},
    description: 'Карта соответствия _store финансовых счетов CloudShop способам оплаты ERP (настраивается вручную в UI)',
  },
  {
    key: 'cloudshop_system_customer_ids',
    value: ['5d29ab510bd70c0fae06f8ed'],
    description: 'Список системных external_id обезличенного покупателя CloudShop (например, Розничный покупатель)',
  },
];

export async function ensureSystemRbacAndSettings(executor: DbExecutor = db): Promise<void> {
  for (const roleDef of SYSTEM_ROLES) {
    await executor
      .insert(roles)
      .values({
        code: roleDef.code,
        name: roleDef.name,
        isSystem: roleDef.isSystem,
      })
      .onConflictDoNothing({ target: roles.code });
  }

  for (const permDef of SYSTEM_PERMISSIONS) {
    await executor
      .insert(permissions)
      .values({
        code: permDef.code,
        module: permDef.module,
        description: permDef.description,
      })
      .onConflictDoNothing({ target: permissions.code });
  }

  const [allRoles, allPermissions] = await Promise.all([
    executor.select({ id: roles.id, code: roles.code }).from(roles),
    executor.select({ id: permissions.id, code: permissions.code }).from(permissions),
  ]);

  const roleIdByCode = new Map(allRoles.map((r) => [r.code, r.id]));
  const permIdByCode = new Map(allPermissions.map((p) => [p.code, p.id]));

  for (const [roleCode, permCodes] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    const roleId = roleIdByCode.get(roleCode);
    if (!roleId) continue;

    for (const permCode of permCodes) {
      const permissionId = permIdByCode.get(permCode);
      if (!permissionId) continue;

      await executor
        .insert(rolePermissions)
        .values({ roleId, permissionId })
        .onConflictDoNothing();
    }
  }

  for (const setting of DEFAULT_SYSTEM_SETTINGS) {
    await executor
      .insert(systemSettings)
      .values({
        key: setting.key,
        value: setting.value,
        description: setting.description,
      })
      .onConflictDoNothing({ target: systemSettings.key });
  }
}

async function runSeedRbacCli(): Promise<void> {
  const dryRun =
    process.argv.includes('--dry-run') || process.env['SEED_DRY_RUN'] === 'true';

  const configCheck = evaluateNeonCliConfigGuard(appConfig, 'seed-rbac');
  if (!configCheck.passed) {
    logger.error('Fail-closed Neon CLI guard blocked db:seed-rbac before connecting', {
      dryRun,
      hostMasked: configCheck.hostMasked,
      database: configCheck.database,
      sslMode: configCheck.sslMode,
      checks: configCheck.checks,
      failures: configCheck.failures,
    });
    throw new Error(
      `db:seed-rbac заблокирован fail-closed защитой Neon:\n- ${configCheck.failures.join('\n- ')}`,
    );
  }

  const pool = new Pool({
    host: appConfig.db.host,
    ...(appConfig.db.port && Number.isFinite(appConfig.db.port) ? { port: appConfig.db.port } : {}),
    database: appConfig.db.database,
    user: appConfig.db.user,
    password: appConfig.db.password,
    ssl: buildPostgresSslOption(appConfig.db.ssl),
    max: 2,
    connectionTimeoutMillis: 15000,
  });

  const client = await pool.connect();
  try {
    const preflight = await runNeonLivePreflight(client, appConfig, 'seed-rbac', dryRun);
    logger.info('Neon CLI pre-flight check result (db:seed-rbac)', {
      passed: preflight.passed,
      dryRun,
      hostMasked: preflight.hostMasked,
      sslMode: preflight.sslMode,
      checks: preflight.checks,
      liveChecks: preflight.liveChecks,
      expectedRolesCount: SYSTEM_ROLES.length,
      expectedPermissionsCount: SYSTEM_PERMISSIONS.length,
      failures: preflight.failures,
    });

    if (!preflight.passed) {
      throw new Error(
        `db:seed-rbac остановлен live pre-flight защитой Neon:\n- ${preflight.failures.join('\n- ')}`,
      );
    }

    if (dryRun) {
      logger.info('db:seed-rbac --dry-run completed with ZERO database changes');
      return;
    }
  } finally {
    client.release();
    await pool.end();
  }

  await ensureSystemRbacAndSettings();
  logger.info('System roles, permissions, and default settings ensured');
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  runSeedRbacCli()
    .then(async () => {
      await closePool();
      process.exit(0);
    })
    .catch(async (error) => {
      logger.error('Failed to seed RBAC and settings', { error });
      await closePool();
      process.exit(1);
    });
}
