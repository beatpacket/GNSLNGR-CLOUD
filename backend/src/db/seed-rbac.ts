import { pathToFileURL } from 'node:url';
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
import { closePool, db, type DbExecutor } from '../infrastructure/database/pool.ts';
import { logger } from '../infrastructure/logging/logger.ts';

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

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  ensureSystemRbacAndSettings()
    .then(async () => {
      logger.info('System roles, permissions, and default settings ensured');
      await closePool();
      process.exit(0);
    })
    .catch(async (error) => {
      logger.error('Failed to seed RBAC and settings', { error });
      await closePool();
      process.exit(1);
    });
}
