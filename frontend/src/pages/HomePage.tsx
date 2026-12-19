import React from 'react';
import { ArrowUpRight, Boxes, Database, FileText, Package, RefreshCw } from 'lucide-react';
import type { SystemOverviewResponse } from '../../../shared/types.ts';
import { useAuth } from '../app/AuthContext.tsx';
import {
  type AccentTone,
  Button,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
  PageHeader,
  SectionTitle,
  StatusText,
  SurfaceCard,
} from '../components/ui/Primitives.tsx';

interface HomePageProps {
  overview: SystemOverviewResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onNavigate: (path: string) => void;
}

const INT_FORMATTER = new Intl.NumberFormat('ru-RU');

function formatInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'н/д';
  return INT_FORMATTER.format(value);
}

function formatQty(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === '') return 'н/д';
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracRaw = ''] = unsigned.split('.');
  const fracClean = fracRaw.replace(/0+$/, '');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const sign = negative ? '−' : '';
  return fracClean ? `${sign}${formattedInt},${fracClean}` : `${sign}${formattedInt}`;
}

function formatDateTime(iso: string | null | undefined, timeZone = 'Europe/Samara'): string {
  if (!iso) return 'н/д';
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatDateOnly(iso: string | null | undefined, timeZone = 'Europe/Samara'): string {
  if (!iso) return 'н/д';
  try {
    return new Date(iso).toLocaleDateString('ru-RU', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

function formatAccountingMode(mode: string): string {
  if (mode === 'cloudshop_transition') return 'Переходный режим (CloudShop → ERP)';
  if (mode === 'erp_master') return 'ERP — мастер-система';
  return mode;
}

function formatSnapshotType(snapshotType: string): string {
  if (snapshotType === 'initial_cloudshop') return 'Начальный снимок CloudShop';
  if (snapshotType === 'transition_cutover') return 'Снимок переключения Cutover';
  if (snapshotType === 'periodic_checkpoint') return 'Периодический контрольный снимок';
  return snapshotType;
}

function resolveCloudShopTone(
  status: SystemOverviewResponse['cloudshop']['status'],
): 'ok' | 'warn' | 'neutral' {
  if (status === 'sync_enabled' || status === 'historical_readonly') return 'ok';
  if (status === 'not_configured') return 'warn';
  return 'neutral';
}

function renderWorkerStatus(worker: SystemOverviewResponse['worker']) {
  if (worker.mode === 'online') {
    return <StatusText tone="ok">Онлайн ({worker.activeWorkers})</StatusText>;
  }
  if (worker.mode === 'external_idle') {
    return (
      <StatusText tone="neutral">
        Отдельный процесс (встроенный отключён)
      </StatusText>
    );
  }
  return <StatusText tone="warn">Офлайн (ожидается встроенный воркер)</StatusText>;
}

export function HomePage({
  overview,
  loading,
  error,
  onRefresh,
  onNavigate,
}: HomePageProps) {
  const { user, hasPermission } = useAuth();
  const tz = overview?.storeTimezone ?? 'Europe/Samara';
  const canOpenIntegrations = hasPermission('settings.read');
  const canOpenSettings = hasPermission('settings.read');

  const summaryCards: Array<{
    key: string;
    title: string;
    primary: string;
    secondary: string;
    detail: string;
    path: string | null;
    tone: AccentTone;
    icon: React.ReactNode;
  }> = [];

  if (overview?.catalog) {
    const counterpartyBits: string[] = [];
    if (overview.catalog.customersCount !== null) {
      counterpartyBits.push(`покупателей ${formatInt(overview.catalog.customersCount)}`);
    }
    if (overview.catalog.suppliersCount !== null) {
      counterpartyBits.push(`поставщиков ${formatInt(overview.catalog.suppliersCount)}`);
    }
    summaryCards.push({
      key: 'catalog',
      title: 'Каталог товаров',
      primary: `${formatInt(overview.catalog.productsActive)} активных`,
      secondary: `всего ${formatInt(overview.catalog.productsTotal)} · архив ${formatInt(overview.catalog.productsArchived)}`,
      detail: [
        `категорий ${formatInt(overview.catalog.categoriesCount)}`,
        `тегов ${formatInt(overview.catalog.tagsCount)}`,
        ...counterpartyBits,
      ].join(' · '),
      path: hasPermission('products.read') ? '/products' : null,
      tone: 'blue',
      icon: <Package className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />,
    });
  }

  if (overview?.inventory) {
    summaryCards.push({
      key: 'inventory',
      title: 'Складской регистр',
      primary: `${formatQty(overview.inventory.physicalQtyTotal)} физ.`,
      secondary: `журнал ${formatQty(overview.inventory.ledgerQtyTotal)} · движений ${formatInt(overview.inventory.movementsCount)}`,
      detail: `неизвестно ${formatInt(overview.inventory.unknownStockCount)} · отриц. ${formatInt(overview.inventory.negativeStockCount)} · расхождений ${formatInt(overview.inventory.openDiscrepanciesCount)}`,
      path: hasPermission('inventory.read') ? '/inventory' : null,
      tone: 'green',
      icon: <Boxes className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />,
    });
  }

  if (overview?.documents) {
    const periodLabel =
      overview.documents.earliestDocumentAt && overview.documents.latestDocumentAt
        ? `${formatDateOnly(overview.documents.earliestDocumentAt, tz)} — ${formatDateOnly(overview.documents.latestDocumentAt, tz)}`
        : 'период н/д';
    summaryCards.push({
      key: 'documents',
      title: 'Документы ERP',
      primary: formatInt(overview.documents.totalCount),
      secondary: periodLabel,
      detail: `продаж ${formatInt(overview.documents.salesCount)} · поступл. ${formatInt(overview.documents.purchaseReceiptsCount)} · возвратов ${formatInt(overview.documents.returnsCount)} · корр. ${formatInt(overview.documents.stockAdjustmentsCount)}`,
      path: hasPermission('documents.read') ? '/documents' : null,
      tone: 'lavender',
      icon: <FileText className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />,
    });
  }

  if (overview) {
    const syncStateShort = overview.cloudshop.syncEnabled
      ? 'регулярный опрос включён'
      : 'регулярная синхронизация выкл.';
    summaryCards.push({
      key: 'cloudshop',
      title: 'Источник CloudShop',
      primary: 'READ ONLY',
      secondary: syncStateShort,
      detail: `raw ${formatInt(overview.cloudshop.rawRecordsCount)} · предупреждений ${formatInt(overview.cloudshop.importWarningsCount)} · ошибок ${formatInt(overview.cloudshop.importFailedCount)}`,
      path: canOpenIntegrations ? '/integrations' : null,
      tone: 'amber',
      icon: <Database className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />,
    });
  }

  const gridColsClass =
    summaryCards.length >= 4
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
      : summaryCards.length === 3
        ? 'grid-cols-1 sm:grid-cols-3'
        : summaryCards.length === 2
          ? 'grid-cols-1 sm:grid-cols-2'
          : 'grid-cols-1';

  return (
    <div className="space-y-7">
      <PageHeader
        title="Главная"
        meta={overview ? `${tz} · v${overview.version}` : undefined}
        description="Фактическое состояние GUNSLINGER ERP, загруженных данных PostgreSQL и системных контуров (READ ONLY)."
        action={
          <Button
            size="sm"
            variant="secondary"
            disabled={loading}
            onClick={() => void onRefresh()}
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              strokeWidth={ICON_STROKE}
            />
            <span>Обновить</span>
          </Button>
        }
      />

      {error && (
        <SurfaceCard className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <StatusText tone="error">Не удалось обновить системный обзор</StatusText>
            <p className="text-[12px] text-[var(--text-secondary)]">{error}</p>
          </div>
          <Button size="sm" variant="secondary" disabled={loading} onClick={() => void onRefresh()}>
            Повторить
          </Button>
        </SurfaceCard>
      )}

      <section className="space-y-3">
        <SectionTitle
          title="Сводка по загруженным данным"
          meta={
            overview
              ? `Обновлено ${formatDateTime(overview.generatedAt, tz)} · ${formatAccountingMode(overview.accountingMode)}`
              : 'Загрузка фактических показателей PostgreSQL...'
          }
        />

        {!overview && loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[0, 1, 2, 3].map((idx) => (
              <SurfaceCard key={idx} className="space-y-2.5 animate-pulse">
                <div className="h-3.5 w-28 rounded bg-[var(--bg-subtle)]" />
                <div className="h-6 w-32 rounded bg-[var(--bg-subtle)]" />
                <div className="h-3 w-40 rounded bg-[var(--bg-subtle)]" />
                <div className="h-3 w-full rounded bg-[var(--bg-subtle)]" />
              </SurfaceCard>
            ))}
          </div>
        ) : summaryCards.length > 0 ? (
          <div className={`grid ${gridColsClass} divide-y sm:divide-y-0 lg:divide-x divide-[var(--divider)]`}>
            {summaryCards.map((card) => {
              const body = (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0 text-[var(--text-secondary)]">
                      <span className="shrink-0" aria-hidden="true">{card.icon}</span>
                      <span className="text-[12px] font-medium text-[var(--text-secondary)] truncate">
                        {card.title}
                      </span>
                    </div>
                    {card.path && (
                      <ArrowUpRight
                        className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0"
                        strokeWidth={ICON_STROKE}
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <div className="text-[21px] leading-7 font-semibold tracking-[-0.02em] text-[var(--text-primary)] tabular-nums pt-0.5">
                    {card.primary}
                  </div>
                  <div className="text-[12px] text-[var(--text-body)] tabular-nums">
                    {card.secondary}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums leading-relaxed">
                    {card.detail}
                  </div>
                </div>
              );

              return card.path ? (
                <button
                  key={card.key}
                  type="button"
                  onClick={() => onNavigate(card.path!)}
                  className="w-full text-left px-4 py-3 lg:px-5 first:lg:pl-2 last:lg:pr-2 rounded-[var(--radius-sm)] hover:bg-[var(--bg-hover-subtle)] transition-colors duration-100 cursor-pointer"
                >
                  {body}
                </button>
              ) : (
                <div
                  key={card.key}
                  className="px-4 py-3 lg:px-5 first:lg:pl-2 last:lg:pr-2"
                >
                  {body}
                </div>
              );
            })}
          </div>
        ) : (
          <SurfaceCard>
            <p className="text-[12px] text-[var(--text-muted)]">
              Данные сводки недоступны. Нажмите «Обновить» для повторного запроса.
            </p>
          </SurfaceCard>
        )}
      </section>

      <section className="space-y-1">
        <SectionTitle
          title="Инфраструктура и интеграция"
          meta={overview ? `Среда: ${overview.environment} · v${overview.version}` : undefined}
          action={
            canOpenSettings ? (
              <Button size="sm" variant="ghost" onClick={() => onNavigate('/settings')}>
                <span>Настройки и очередь</span>
              </Button>
            ) : undefined
          }
        />
        <ListContainer>
          <KeyValueRow
            label="База данных"
            value={
              overview ? (
                overview.database.connected ? (
                  <StatusText tone="ok">PostgreSQL подключена</StatusText>
                ) : (
                  <StatusText tone="error">Нет подключения</StatusText>
                )
              ) : (
                <span className="text-[var(--text-muted)]">Проверка...</span>
              )
            }
            meta={
              overview
                ? [
                    overview.database.latencyMs !== null
                      ? `Отклик ${overview.database.latencyMs} мс`
                      : 'Отклик н/д',
                    `пользователей ${formatInt(overview.counts.users)}`,
                    `настроек ${formatInt(overview.counts.settings)}`,
                  ].join(' · ')
                : undefined
            }
          />

          <KeyValueRow
            label="Интеграция CloudShop"
            value={
              overview ? (
                <StatusText tone={resolveCloudShopTone(overview.cloudshop.status)}>
                  {overview.cloudshop.label}
                </StatusText>
              ) : (
                <span className="text-[var(--text-muted)]">Проверка...</span>
              )
            }
            meta={
              overview
                ? [
                    overview.cloudshop.mode,
                    `запусков ${formatInt(overview.cloudshop.syncRunsTotal)}`,
                    overview.cloudshop.cursorsTotal > 0
                      ? `курсоры ${formatInt(overview.cloudshop.cursorsTotal - overview.cloudshop.cursorsPending)}/${formatInt(overview.cloudshop.cursorsTotal)}`
                      : 'курсоров нет',
                    overview.cloudshop.lastSyncAt
                      ? `последний импорт ${formatDateTime(overview.cloudshop.lastSyncAt, tz)}`
                      : 'импорт не выполнялся',
                  ].join(' · ')
                : undefined
            }
          />

          <KeyValueRow
            label="Фоновый Worker"
            value={
              overview ? (
                renderWorkerStatus(overview.worker)
              ) : (
                <span className="text-[var(--text-muted)]">Проверка...</span>
              )
            }
            meta={
              overview
                ? [
                    `Очередь: ${formatInt(overview.worker.queuePending)} ожидают`,
                    `${formatInt(overview.worker.queueRunning)} в работе`,
                    `${formatInt(overview.worker.queueCompleted)} выполнено`,
                    `${formatInt(overview.worker.queueFailed)} ошибок`,
                    overview.worker.lastHeartbeatAt
                      ? `heartbeat ${formatDateTime(overview.worker.lastHeartbeatAt, tz)}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : undefined
            }
          />

          <KeyValueRow
            label="Файловое хранилище"
            value={
              <span>
                {overview ? overview.storage.label : 'Проверка...'}
              </span>
            }
            meta={
              overview
                ? [
                    `StorageAdapter (${overview.storage.driver})`,
                    `файлов ${formatInt(overview.storage.mediaFilesCount)}`,
                    `фото-ссылок ${formatInt(overview.storage.productImagesTotal)} (pending ${formatInt(overview.storage.productImagesPendingMirror)})`,
                    overview.cloudshop.mirrorImagesEnabled
                      ? 'зеркалирование вкл.'
                      : 'зеркалирование выкл.',
                  ].join(' · ')
                : undefined
            }
          />

          <KeyValueRow
            label="Пользователь"
            value={
              user ? (
                <span>
                  {user.fullName}{' '}
                  <span className="text-[var(--text-muted)]">· {user.email}</span>
                </span>
              ) : (
                'н/д'
              )
            }
            meta={
              user
                ? `${user.roles.map((r) => r.name).join(', ')} · вход ${formatDateTime(user.lastLoginAt, tz)}`
                : undefined
            }
          />
        </ListContainer>
      </section>

      {overview && (overview.inventory || overview.documents) && (
        <section className="space-y-1">
          <SectionTitle
            title="Контроль качества данных и сверка"
            meta="Неизвестные значения сохраняются как н/д / NULL без подмены нулями"
          />
          <ListContainer>
            {overview.inventory && (
              <>
                <KeyValueRow
                  label="Складской baseline"
                  value={
                    overview.inventory.activeBaseline ? (
                      <StatusText tone="ok">
                        {formatSnapshotType(overview.inventory.activeBaseline.snapshotType)}
                      </StatusText>
                    ) : (
                      <StatusText tone="warn">Активный baseline не установлен</StatusText>
                    )
                  }
                  meta={
                    overview.inventory.activeBaseline
                      ? [
                          `складов ${formatInt(overview.inventory.warehousesCount)}`,
                          `подтверждено ${formatInt(overview.inventory.activeBaseline.validItemsCount)}`,
                          `неизвестно ${formatInt(overview.inventory.activeBaseline.unknownStockItemsCount)}`,
                          overview.inventory.activeBaseline.completedAt
                            ? `зафиксирован ${formatDateTime(overview.inventory.activeBaseline.completedAt, tz)}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : `складов ${formatInt(overview.inventory.warehousesCount)}`
                  }
                />

                <KeyValueRow
                  label="Остатки и журнал"
                  value={
                    <span className="tabular-nums">
                      Физ. {formatQty(overview.inventory.physicalQtyTotal)} · Журнал{' '}
                      {formatQty(overview.inventory.ledgerQtyTotal)}
                    </span>
                  }
                  meta={`Позиций ${formatInt(overview.inventory.balancesCount)} · неизвестно ${formatInt(overview.inventory.unknownStockCount)} · отрицательных ${formatInt(overview.inventory.negativeStockCount)}`}
                />

                <KeyValueRow
                  label="Сверка движений"
                  value={
                    overview.inventory.lastReconciliationAt ? (
                      overview.inventory.openDiscrepanciesCount > 0 ? (
                        <StatusText tone="warn">
                          Выполнена · открыто {formatInt(overview.inventory.openDiscrepanciesCount)} расхождений
                        </StatusText>
                      ) : (
                        <StatusText tone="ok">Выполнена · расхождений нет</StatusText>
                      )
                    ) : (
                      <StatusText tone="neutral">Сверка ещё не запускалась</StatusText>
                    )
                  }
                  meta={[
                    `разрывы цепочек ${formatInt(overview.inventory.openChainGapsCount)}`,
                    `расхождения баланса ${formatInt(overview.inventory.openBalanceMismatchesCount)}`,
                    overview.inventory.lastReconciliationAt
                      ? `последняя сверка ${formatDateTime(overview.inventory.lastReconciliationAt, tz)}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                />
              </>
            )}

            {overview.documents && (
              <KeyValueRow
                label="Себестоимость продаж"
                value={
                  <span className="tabular-nums">
                    Полная {formatInt(overview.documents.salesCostFullCount)} · Частичная{' '}
                    {formatInt(overview.documents.salesCostPartialCount)} · Без себестоимости{' '}
                    {formatInt(overview.documents.salesCostMissingCount)}
                  </span>
                }
                meta={`Из ${formatInt(overview.documents.salesCount)} продаж · неизвестная себестоимость не приравнивается к 0`}
              />
            )}

            <KeyValueRow
              label="Журнал импорта CloudShop"
              value={
                <span className="tabular-nums">
                  Записей {formatInt(overview.cloudshop.importResultsTotal)} · предупреждений{' '}
                  {formatInt(overview.cloudshop.importWarningsCount)} · ошибок{' '}
                  {formatInt(overview.cloudshop.importFailedCount)}
                </span>
              }
              meta={
                overview.cloudshop.lastImportStatus
                  ? `Последний статус: ${overview.cloudshop.lastImportStatus}`
                  : 'Импорт не выполнялся'
              }
            />
          </ListContainer>
        </section>
      )}
    </div>
  );
}
