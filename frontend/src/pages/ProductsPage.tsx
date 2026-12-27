import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { UNMET_DEMAND_WRITE_ROLES } from '../../../shared/analytics-stage2b46.ts';
import type {
  BrandItem,
  CatalogCategoryOption,
  CatalogFiltersResponse,
  CatalogPhotoFilter,
  CatalogProductDetailResponse,
  CatalogProductImageItem,
  CatalogProductListItem,
  CatalogProductsListResponse,
  CatalogSortBy,
  CatalogStatusFilter,
  ProductKind,
  ProductOperationalProfile,
  SortDirection,
} from '../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
  PageHeader,
  SectionTitle,
  SegmentedTabs,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../components/ui/Primitives.tsx';
import { useAuth } from '../app/AuthContext.tsx';
import { apiClient } from '../services/api.ts';
import { AttributesTab, BrandsTab, CategoriesTab } from './catalog/CatalogDictionariesPanel.tsx';
import { ProductCreateModal } from './catalog/ProductCreateModal.tsx';
import {
  ProductAttributesManager,
  ProductBarcodesManager,
  ProductEditForm,
  ProductPriceChangeForm,
  ProductVariantsSection,
} from './catalog/ProductOperationalSections.tsx';

const INT_FORMATTER = new Intl.NumberFormat('ru-RU');
const STORE_TZ = 'Europe/Samara';

function formatInt(value: number): string {
  return INT_FORMATTER.format(value);
}

function formatMoney(value: string | null | undefined, currency = 'RUB'): string {
  if (value === null || value === undefined || value.trim() === '') return 'н/д';
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracRaw = ''] = unsigned.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const fracTwo = (fracRaw + '00').slice(0, 2);
  const sign = negative ? '−' : '';
  const suffix = currency === 'RUB' ? ' ₽' : ` ${currency}`;
  return fracTwo === '00'
    ? `${sign}${formattedInt}${suffix}`
    : `${sign}${formattedInt},${fracTwo}${suffix}`;
}

function formatDecimal(value: string | null | undefined, unitSuffix = ''): string {
  if (value === null || value === undefined || value.trim() === '') return 'н/д';
  const trimmed = value.trim();
  const [intPart = '0', fracRaw = ''] = trimmed.split('.');
  const fracClean = fracRaw.replace(/0+$/, '');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const body = fracClean ? `${formattedInt},${fracClean}` : formattedInt;
  return unitSuffix ? `${body} ${unitSuffix}` : body;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'н/д';
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      timeZone: STORE_TZ,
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

function formatUnit(unit: string): string {
  const normalized = unit.trim().toLowerCase();
  if (normalized === 'pcs' || normalized === 'шт' || normalized === 'шт.') return 'шт.';
  if (normalized === 'kg' || normalized === 'кг') return 'кг';
  if (normalized === 'l' || normalized === 'л') return 'л';
  if (normalized === 'm' || normalized === 'м') return 'м';
  return unit;
}

function formatSource(source: string): string {
  if (source === 'cloudshop') return 'CloudShop';
  if (source === 'erp') return 'ERP';
  if (source === 'cloudshop_catalog') return 'Каталог CloudShop';
  if (source === 'cloudshop_purchase') return 'Поступление CloudShop';
  if (source === 'cloudshop_movement') return 'Движение CloudShop';
  if (source === 'erp_manual') return 'Вручную в ERP';
  if (source === 'erp_doc') return 'Документ ERP';
  return source;
}

function formatPriceType(type: CatalogProductDetailResponse['priceHistory'][number]['priceType']): string {
  if (type === 'retail') return 'Розничная';
  if (type === 'storefront') return 'Витринная';
  if (type === 'purchase') return 'Закупочная';
  if (type === 'cost') return 'Себестоимость';
  return type;
}

function formatProductKind(kind: ProductKind): string {
  if (kind === 'parent_template') return 'Родительский шаблон';
  if (kind === 'variant') return 'Модификация (вариант)';
  return 'Обычный SKU';
}

function formatMirrorStatus(status: CatalogProductImageItem['mirrorStatus']): string {
  if (status === 'pending') return 'Ожидает зеркалирования (ссылка CloudShop)';
  if (status === 'synced') return 'Зеркалировано в хранилище ERP';
  if (status === 'failed') return 'Ошибка зеркалирования';
  if (status === 'local_only') return 'Локальный файл ERP';
  return status;
}

function isPositiveDecimal(value: string | null | undefined): boolean {
  if (!value) return false;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0;
}

function buildCategoryLabels(categories: CatalogCategoryOption[]): Map<string, string> {
  const byId = new Map<string, CatalogCategoryOption>();
  for (const cat of categories) {
    byId.set(cat.id, cat);
  }
  const labels = new Map<string, string>();
  for (const cat of categories) {
    const chain: string[] = [cat.name];
    let currentParentId = cat.parentId;
    let guard = 0;
    while (currentParentId && guard < 8) {
      const parent = byId.get(currentParentId);
      if (!parent) break;
      chain.unshift(parent.name);
      currentParentId = parent.parentId;
      guard++;
    }
    labels.set(cat.id, chain.join(' / '));
  }
  return labels;
}

function ProductThumb({
  url,
  alt,
  size = 'sm',
}: {
  url: string | null;
  alt: string;
  size?: 'sm' | 'lg';
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  const dimClass =
    size === 'lg'
      ? 'w-full aspect-square max-h-72 rounded-[var(--radius-md)]'
      : 'w-9 h-9 rounded-[var(--radius-sm)] shrink-0';

  if (!url || failed) {
    return (
      <div
        className={`${dimClass} bg-[var(--bg-subtle)] flex flex-col items-center justify-center gap-1.5 text-[var(--text-muted)]`}
        aria-label={failed ? 'Изображение недоступно' : 'Нет фото'}
      >
        {failed ? (
          <ImageOff className={size === 'lg' ? 'w-6 h-6' : 'w-4 h-4'} strokeWidth={ICON_STROKE} />
        ) : (
          <Package className={size === 'lg' ? 'w-6 h-6' : 'w-4 h-4'} strokeWidth={ICON_STROKE} />
        )}
        {size === 'lg' && (
          <span className="text-[12px] text-[var(--text-muted)]">
            {failed ? 'Изображение по внешней ссылке недоступно' : 'Изображения отсутствуют'}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className={`${dimClass} bg-[var(--bg-subtle)] overflow-hidden flex items-center justify-center`}
    >
      <img
        src={url}
        alt={alt}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        className="w-full h-full object-contain"
      />
    </div>
  );
}

function ProductDetailView({
  productId,
  categories,
  brands,
  canWrite,
  onBack,
  onOpenProduct,
  onMutated,
  onNavigate,
}: {
  productId: string;
  categories: Array<{ id: string; label: string }>;
  brands: BrandItem[];
  canWrite: boolean;
  onBack: () => void;
  onOpenProduct: (id: string) => void;
  onMutated: () => void;
  onNavigate?: (path: string) => void;
}) {
  const { user } = useAuth();
  const canCreateMissedDemand = Boolean(
    user?.roles.some((r) => UNMET_DEMAND_WRITE_ROLES.includes(r.code)),
  );
  const [detail, setDetail] = useState<CatalogProductDetailResponse | null>(null);
  const [profile, setProfile] = useState<ProductOperationalProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [detailRes, profileRes] = await Promise.all([
        apiClient.getCatalogProductDetail(productId),
        apiClient.getProductOperationalProfile(productId).catch(() => null),
      ]);
      setDetail(detailRes);
      setProfile(profileRes);
      setActiveImageIdx(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить карточку товара');
    } finally {
      setLoading(false);
    }
  }, [productId]);

  useEffect(() => {
    setEditing(false);
    setConfirmArchive(false);
    setActionError(null);
    void loadDetail();
  }, [loadDetail]);

  const handleArchiveToggle = async (archive: boolean) => {
    setStatusBusy(true);
    setActionError(null);
    try {
      if (archive) {
        await apiClient.archiveOperationalProduct(productId);
      } else {
        await apiClient.restoreOperationalProduct(productId);
      }
      setConfirmArchive(false);
      await loadDetail();
      onMutated();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : archive
            ? 'Не удалось архивировать товар'
            : 'Не удалось восстановить товар',
      );
    } finally {
      setStatusBusy(false);
    }
  };

  const isArchived = detail ? !detail.isActive || detail.isDeletedExternally : false;
  const activeImage = detail?.images[activeImageIdx] ?? null;
  const activeImageUrl = activeImage ? (activeImage.publicUrl ?? activeImage.sourceUrl) : null;
  const operationalReady = Boolean(profile);

  const characteristicRows = useMemo(() => {
    if (!detail) return [];
    const rows: Array<{ label: string; value: string }> = [
      { label: 'Единица измерения', value: formatUnit(detail.unit) },
      { label: 'Вес', value: formatDecimal(detail.weightKg, 'кг') },
    ];

    if (detail.dimensionsCm && Object.keys(detail.dimensionsCm).length > 0) {
      const parts = Object.entries(detail.dimensionsCm)
        .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
        .map(([k, v]) => `${k}: ${String(v)}`);
      rows.push({
        label: 'Габариты (см)',
        value: parts.length > 0 ? parts.join(' · ') : 'н/д',
      });
    } else {
      rows.push({ label: 'Габариты (см)', value: 'н/д' });
    }

    if (detail.externalMeta) {
      const isVariable = detail.externalMeta['is_variable'];
      if (typeof isVariable === 'boolean') {
        rows.push({
          label: 'Вариативный товар (CloudShop)',
          value: isVariable ? 'Да' : 'Нет',
        });
      }
      const packs = detail.externalMeta['packs'];
      if (Array.isArray(packs) && packs.length > 0) {
        rows.push({
          label: 'Упаковки / фасовки',
          value: `${packs.length} шт.`,
        });
      }
    }

    rows.push({ label: 'Источник карточки', value: formatSource(detail.source) });
    return rows;
  }, [detail]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button size="sm" variant="secondary" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
          <span>К списку товаров</span>
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {detail && onNavigate && canCreateMissedDemand && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                const qs = new URLSearchParams({ productId: detail.id });
                if (detail.category?.id) qs.set('categoryId', detail.category.id);
                onNavigate(`/missed-demand?${qs.toString()}`);
              }}
            >
              <AlertCircle className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span>Зафиксировать упущенный спрос</span>
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void loadDetail()}>
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              strokeWidth={ICON_STROKE}
            />
            <span>Обновить</span>
          </Button>
        </div>
      </div>

      {loading && !detail && (
        <SurfaceCard className="space-y-3 animate-pulse">
          <div className="h-5 w-72 rounded bg-[var(--bg-subtle)]" />
          <div className="h-3.5 w-48 rounded bg-[var(--bg-subtle)]" />
          <div className="h-36 w-full rounded bg-[var(--bg-subtle)]" />
        </SurfaceCard>
      )}

      {error && (
        <SurfaceCard className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <StatusText tone="error">Ошибка загрузки карточки товара</StatusText>
            <p className="text-[12px] text-[var(--text-secondary)]">{error}</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void loadDetail()}>
            Повторить
          </Button>
        </SurfaceCard>
      )}

      {detail && (
        <>
          <PageHeader
            title={detail.name}
            meta={[
              profile ? formatProductKind(profile.productKind) : null,
              formatSource(detail.source),
              canWrite ? 'Редактирование доступно' : 'Только просмотр',
            ]
              .filter(Boolean)
              .join(' · ')}
            description={[
              detail.category ? detail.category.path.join(' / ') : 'Без категории',
              profile?.brand ? `Бренд ${profile.brand.name}` : null,
              detail.externalCode ? `Код ${detail.externalCode}` : null,
              detail.sku ? `SKU ${detail.sku}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            action={
              canWrite && operationalReady ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={statusBusy}
                    onClick={() => {
                      setActionError(null);
                      setEditing((prev) => !prev);
                    }}
                  >
                    <Pencil className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                    <span>{editing ? 'Скрыть форму' : 'Редактировать'}</span>
                  </Button>
                  {isArchived ? (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={statusBusy}
                      onClick={() => void handleArchiveToggle(false)}
                    >
                      <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      <span>{statusBusy ? 'Восстановление...' : 'Восстановить'}</span>
                    </Button>
                  ) : confirmArchive ? (
                    <>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={statusBusy}
                        onClick={() => void handleArchiveToggle(true)}
                      >
                        <Archive className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        <span>Подтвердить архив</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={statusBusy}
                        onClick={() => setConfirmArchive(false)}
                      >
                        Отмена
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={statusBusy}
                      onClick={() => setConfirmArchive(true)}
                    >
                      <Archive className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      <span>В архив</span>
                    </Button>
                  )}
                </div>
              ) : undefined
            }
          />

          {actionError && (
            <SurfaceCard className="space-y-0.5">
              <StatusText tone="error">Ошибка операции с карточкой</StatusText>
              <p className="text-[12px] text-[var(--text-secondary)]">{actionError}</p>
            </SurfaceCard>
          )}

          {canWrite && !operationalReady && !loading && (
            <SurfaceCard className="space-y-1">
              <StatusText tone="info">Операционный профиль недоступен в текущей схеме БД</StatusText>
              <p className="text-[12px] text-[var(--text-secondary)]">
                Карточка открыта в режиме чтения. Для редактирования, брендов, характеристик, вариантов и ERP-управления ценами примените миграцию 0011 (SQL_ADMIN_USER=... npm run db:migrate).
              </p>
            </SurfaceCard>
          )}

          {editing && profile && canWrite && (
            <ProductEditForm
              profile={profile}
              categories={categories}
              brands={brands}
              onCancel={() => setEditing(false)}
              onSaved={() => {
                setEditing(false);
                void loadDetail();
                onMutated();
              }}
            />
          )}

          {isArchived && (
            <SurfaceCard className="space-y-1">
              <StatusText tone="warn">
                {detail.isDeletedExternally
                  ? 'Архивный товар · удалён в источнике CloudShop'
                  : 'Архивный товар · неактивен в каталоге'}
              </StatusText>
              <p className="text-[12px] text-[var(--text-secondary)] tabular-nums">
                Архивирован: {formatDateTime(detail.archivedAt)} · последнее изменение в источнике:{' '}
                {formatDateTime(detail.externalUpdatedAt)}. Карточка сохранена для целостности
                исторических документов и складского журнала.
              </p>
            </SurfaceCard>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-4 space-y-3">
              <SectionTitle
                title="Фотографии"
                meta={detail.images.length > 0 ? `${detail.images.length} шт.` : 'нет фото'}
              />
              <ProductThumb url={activeImageUrl} alt={detail.name} size="lg" />

              {detail.images.length > 1 && (
                <div className="flex flex-wrap gap-2">
                  {detail.images.map((img, idx) => {
                    const thumbUrl = img.publicUrl ?? img.sourceUrl;
                    const active = idx === activeImageIdx;
                    return (
                      <button
                        key={img.id}
                        type="button"
                        onClick={() => setActiveImageIdx(idx)}
                        className={`p-0.5 rounded-[var(--radius-sm)] border transition-colors cursor-pointer ${
                          active
                            ? 'border-[var(--border-strong)] bg-[var(--bg-active)]'
                            : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                        }`}
                        title={`Фото ${idx + 1}`}
                      >
                        <ProductThumb url={thumbUrl} alt={`${detail.name} — фото ${idx + 1}`} size="sm" />
                      </button>
                    );
                  })}
                </div>
              )}

              {detail.images.length > 0 && (
                <ListContainer>
                  {detail.images.map((img, idx) => (
                    <div key={img.id} className="py-2 space-y-0.5 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--text-primary)] font-medium">
                          Фото {idx + 1}
                          {img.isPrimary ? ' · основное' : ''}
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {formatMirrorStatus(img.mirrorStatus)}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)] break-all font-mono">
                        {img.publicUrl ?? img.sourceUrl ?? 'URL отсутствует'}
                      </p>
                      {img.mirrorError && (
                        <p className="text-[11px] text-[var(--status-error)]">{img.mirrorError}</p>
                      )}
                    </div>
                  ))}
                </ListContainer>
              )}
            </div>

            <div className="lg:col-span-8 space-y-7">
              <section className="space-y-1">
                <SectionTitle
                  title="Цены"
                  meta={
                    detail.costVisible
                      ? 'Фактические значения карточки в PostgreSQL'
                      : 'Закупочные цены и себестоимость скрыты по правам роли'
                  }
                />
                <ListContainer>
                  <KeyValueRow
                    label="Розничная цена"
                    value={
                      <span className="font-medium tabular-nums">
                        {formatMoney(detail.retailPrice)}
                      </span>
                    }
                    meta={
                      isPositiveDecimal(detail.retailDiscount)
                        ? `Скидка: ${formatMoney(detail.retailDiscount)}`
                        : 'Без скидки'
                    }
                  />
                  {detail.costVisible && (
                    <>
                      <KeyValueRow
                        label="Последняя закупка"
                        value={
                          <span className="tabular-nums">
                            {formatMoney(detail.lastPurchasePrice)}
                          </span>
                        }
                        meta={detail.lastPurchasePrice ? 'Из импортированных поступлений' : 'Нет данных в источнике'}
                      />
                      <KeyValueRow
                        label="Последняя себестоимость"
                        value={
                          <span className="tabular-nums">{formatMoney(detail.lastCost)}</span>
                        }
                        meta={detail.lastCost ? 'Из движений CloudShop' : 'Нет данных в источнике'}
                      />
                    </>
                  )}
                </ListContainer>
                {canWrite && operationalReady && (
                  <ProductPriceChangeForm
                    productId={detail.id}
                    currentRetailPrice={profile?.retailPrice ?? detail.retailPrice}
                    currentRetailDiscount={profile?.retailDiscount ?? detail.retailDiscount}
                    onUpdated={async () => {
                      await loadDetail();
                      onMutated();
                    }}
                  />
                )}
              </section>

              <section className="space-y-1">
                <SectionTitle title="Артикулы, коды и статус" />
                <ListContainer>
                  <KeyValueRow
                    label="Статус"
                    value={
                      isArchived ? (
                        <StatusText tone="warn">
                          {detail.isDeletedExternally ? 'Архив (удалён в CloudShop)' : 'Архив'}
                        </StatusText>
                      ) : (
                        <StatusText tone="ok">Активный товар</StatusText>
                      )
                    }
                    meta={
                      detail.archivedAt
                        ? `Архивирован ${formatDateTime(detail.archivedAt)}`
                        : `Обновлён ${formatDateTime(detail.updatedAt)}`
                    }
                  />
                  <KeyValueRow
                    label="Артикул (SKU)"
                    value={<span className="tabular-nums">{detail.sku ?? 'н/д'}</span>}
                    meta={detail.pluCode ? `PLU ${detail.pluCode}` : 'PLU н/д'}
                  />
                  <KeyValueRow
                    label="Код CloudShop"
                    value={<span className="tabular-nums">{detail.externalCode ?? 'н/д'}</span>}
                    meta={
                      detail.externalLinks.length > 0
                        ? detail.externalLinks
                            .map((l) => `${formatSource(l.source)}: ${l.externalId}`)
                            .join(' · ')
                        : 'Внешние привязки отсутствуют'
                    }
                  />
                  <KeyValueRow
                    label="Категория"
                    value={
                      <span>
                        {detail.category ? detail.category.path.join(' / ') : 'Без категории'}
                      </span>
                    }
                  />
                  {profile && (
                    <>
                      <KeyValueRow
                        label="Тип карточки"
                        value={<span>{formatProductKind(profile.productKind)}</span>}
                        meta={
                          profile.productKind === 'parent_template'
                            ? 'Не участвует в складских остатках'
                            : undefined
                        }
                      />
                      <KeyValueRow
                        label="Бренд"
                        value={<span>{profile.brand?.name ?? 'Не указан'}</span>}
                      />
                      {profile.erpManagedFields.length > 0 && (
                        <KeyValueRow
                          label="ERP-управляемые поля"
                          value={
                            <span className="font-mono text-[12px]">
                              {profile.erpManagedFields.join(', ')}
                            </span>
                          }
                          meta="Защищены от перезаписи в День X"
                        />
                      )}
                    </>
                  )}
                  <KeyValueRow
                    label="Теги"
                    value={
                      <span>
                        {detail.tags.length > 0
                          ? detail.tags.map((t) => t.name).join(' · ')
                          : 'Нет тегов'}
                      </span>
                    }
                    meta={detail.tags.length > 0 ? `${detail.tags.length} шт.` : undefined}
                  />
                </ListContainer>
              </section>

              {profile && (
                <ProductVariantsSection
                  profile={profile}
                  canWrite={canWrite}
                  onOpenProduct={onOpenProduct}
                  onVariantCreated={async () => {
                    await loadDetail();
                    onMutated();
                  }}
                />
              )}

              <ProductBarcodesManager
                productId={detail.id}
                barcodes={profile?.barcodes ?? detail.barcodes}
                primaryBarcodeFallback={detail.primaryBarcode}
                canWrite={canWrite && operationalReady}
                formatSource={formatSource}
                onChanged={async () => {
                  await loadDetail();
                  onMutated();
                }}
              />

              {profile && (
                <ProductAttributesManager
                  profile={profile}
                  canWrite={canWrite}
                  onSaved={(updated) => {
                    setProfile(updated);
                    void loadDetail();
                  }}
                />
              )}

              <section className="space-y-1">
                <SectionTitle title="Характеристики и описание" />
                <ListContainer>
                  {characteristicRows.map((row) => (
                    <KeyValueRow key={row.label} label={row.label} value={row.value} />
                  ))}
                  <KeyValueRow
                    label="Описание"
                    value={
                      detail.description ? (
                        <span className="whitespace-pre-wrap">{detail.description}</span>
                      ) : (
                        <span className="text-[var(--text-muted)]">Описание отсутствует</span>
                      )
                    }
                  />
                  <KeyValueRow
                    label="Синхронизация записи"
                    value={
                      <span className="tabular-nums">
                        Обновлено в ERP {formatDateTime(detail.updatedAt)}
                      </span>
                    }
                    meta={`В источнике: ${formatDateTime(detail.externalUpdatedAt)}`}
                  />
                </ListContainer>
              </section>

              <section className="space-y-1">
                <SectionTitle
                  title="История цен"
                  meta={
                    detail.priceHistoryTotal > 0
                      ? `Показано ${detail.priceHistory.length} из ${formatInt(detail.priceHistoryTotal)} (Europe/Samara)`
                      : 'Записей нет'
                  }
                />
                <DataTable
                  headers={
                    <>
                      <TableHeadCell>Дата</TableHeadCell>
                      <TableHeadCell>Тип цены</TableHeadCell>
                      <TableHeadCell align="right">Цена</TableHeadCell>
                      <TableHeadCell>Источник</TableHeadCell>
                    </>
                  }
                >
                  {(profile?.priceHistory ?? detail.priceHistory).length === 0 ? (
                    <TableEmptyRow colSpan={4}>
                      Подтверждённые записи истории цен для этого товара в PostgreSQL отсутствуют.
                    </TableEmptyRow>
                  ) : (
                    (profile?.priceHistory ?? detail.priceHistory).map((entry) => {
                      const reason =
                        'reason' in entry && typeof entry.reason === 'string'
                          ? entry.reason
                          : null;
                      const changedBy =
                        'changedByName' in entry && typeof entry.changedByName === 'string'
                          ? entry.changedByName
                          : null;
                      return (
                        <TableRow key={entry.id}>
                          <TableCell tabular tone="secondary">
                            {formatDateTime(entry.effectiveFrom)}
                          </TableCell>
                          <TableCell>{formatPriceType(entry.priceType)}</TableCell>
                          <TableCell align="right" tabular emphasis>
                            {formatMoney(entry.price, entry.currency)}
                          </TableCell>
                          <TableCell tone="muted">
                            <div>{formatSource(entry.source)}</div>
                            {(reason || changedBy) && (
                              <div className="text-[11px] text-[var(--text-muted)] truncate max-w-[260px]">
                                {[reason, changedBy].filter(Boolean).join(' · ')}
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </DataTable>
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function readProductIdFromUrl(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const val = params.get('product')?.trim();
    return val || null;
  } catch {
    return null;
  }
}

function readCategoryIdFromUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('categoryId')?.trim() || '';
  } catch {
    return '';
  }
}

function readPhotoFilterFromUrl(): CatalogPhotoFilter {
  try {
    const val = new URLSearchParams(window.location.search).get('photo')?.trim();
    if (val === 'missing' || val === 'with_photo') return val;
    return 'all';
  } catch {
    return 'all';
  }
}

type CatalogTopTab = 'products' | 'brands' | 'categories' | 'attributes';

function readTabFromUrl(): CatalogTopTab {
  try {
    const params = new URLSearchParams(window.location.search);
    const val = params.get('tab')?.trim();
    if (val === 'brands' || val === 'categories' || val === 'attributes') return val;
    return 'products';
  } catch {
    return 'products';
  }
}

export function ProductsPage({
  onNavigate,
}: {
  onNavigate?: (path: string) => void;
} = {}) {
  const { hasPermission } = useAuth();
  const canWriteProducts = hasPermission('products.write');

  const [activeTab, setActiveTab] = useState<CatalogTopTab>(() => readTabFromUrl());
  const [selectedProductId, setSelectedProductId] = useState<string | null>(() =>
    readProductIdFromUrl(),
  );
  const [createModalOpen, setCreateModalOpen] = useState<boolean>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('action') === 'new' && canWriteProducts;
  });

  // Filter / query state
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [status, setStatus] = useState<CatalogStatusFilter>('active');
  const [categoryId, setCategoryId] = useState<string>(() => readCategoryIdFromUrl());
  const [tagId, setTagId] = useState('');
  const [photoFilter, setPhotoFilter] = useState<CatalogPhotoFilter>(() => readPhotoFilterFromUrl());
  const [sortBy, setSortBy] = useState<CatalogSortBy>(() =>
    readPhotoFilterFromUrl() === 'missing' ? 'photo_priority' : 'name',
  );
  const [sortDir, setSortDir] = useState<SortDirection>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  // Server data
  const [filters, setFilters] = useState<CatalogFiltersResponse | null>(null);
  const [brands, setBrands] = useState<BrandItem[]>([]);
  const [listData, setListData] = useState<CatalogProductsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const clearActionQueryParam = useCallback(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('action')) return;
    url.searchParams.delete('action');
    const search = url.searchParams.toString();
    window.history.replaceState({}, '', `${url.pathname}${search ? `?${search}` : ''}${url.hash}`);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('action') === 'new') {
      if (canWriteProducts) setCreateModalOpen(true);
      clearActionQueryParam();
    }
  }, [canWriteProducts, clearActionQueryParam]);

  // Sync browser Back/Forward for ?product=<id>, ?categoryId=<id>, ?tab=<tab>, ?photo=<filter>, ?action=new
  useEffect(() => {
    const onPopState = () => {
      setSelectedProductId(readProductIdFromUrl());
      setCategoryId(readCategoryIdFromUrl());
      setActiveTab(readTabFromUrl());
      const nextPhoto = readPhotoFilterFromUrl();
      setPhotoFilter(nextPhoto);
      if (nextPhoto === 'missing') setSortBy('photo_priority');
      const params = new URLSearchParams(window.location.search);
      if (params.get('action') === 'new') {
        if (canWriteProducts) setCreateModalOpen(true);
        clearActionQueryParam();
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [canWriteProducts, clearActionQueryParam]);

  // Debounce search input (300ms)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = searchInput.trim();
      setDebouncedQuery((prev) => {
        if (prev !== next) setPage(1);
        return next;
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadFilters = useCallback(async () => {
    try {
      const [filtersRes, brandsRes] = await Promise.all([
        apiClient.getCatalogFilters(),
        apiClient.getCatalogBrands({ includeInactive: true }).catch(() => ({ items: [] as BrandItem[] })),
      ]);
      setFilters(filtersRes);
      setBrands(brandsRes.items);
    } catch {
      // Non-fatal: list request surfaces primary errors cleanly
    }
  }, []);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getCatalogProducts({
        q: debouncedQuery || undefined,
        status,
        categoryId: categoryId || undefined,
        tagId: tagId || undefined,
        photo: photoFilter,
        sortBy,
        sortDir,
        page,
        pageSize,
      });
      setListData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить каталог товаров');
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery, status, categoryId, tagId, photoFilter, sortBy, sortDir, page, pageSize]);

  useEffect(() => {
    void loadFilters();
  }, [loadFilters]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const changeTopTab = useCallback((next: CatalogTopTab) => {
    const url = new URL(window.location.href);
    if (next === 'products') {
      url.searchParams.delete('tab');
    } else {
      url.searchParams.set('tab', next);
    }
    url.searchParams.delete('product');
    window.history.pushState({}, '', `${url.pathname}${url.search}`);
    setSelectedProductId(null);
    setActiveTab(next);
  }, []);

  const openProduct = useCallback((id: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('product', id);
    url.searchParams.delete('tab');
    window.history.pushState({}, '', `${url.pathname}${url.search}`);
    setActiveTab('products');
    setSelectedProductId(id);
  }, []);

  const closeProduct = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.delete('product');
    window.history.pushState({}, '', `${url.pathname}${url.search}`);
    setSelectedProductId(null);
  }, []);

  const categoryLabels = useMemo(
    () => (filters ? buildCategoryLabels(filters.categories) : new Map<string, string>()),
    [filters],
  );

  const sortedCategories = useMemo(() => {
    if (!filters) return [];
    return [...filters.categories].sort((a, b) =>
      (categoryLabels.get(a.id) ?? a.name).localeCompare(
        categoryLabels.get(b.id) ?? b.name,
        'ru',
      ),
    );
  }, [filters, categoryLabels]);

  const hasActiveFilters = Boolean(
    searchInput.trim() || categoryId || tagId || status !== 'active' || sortBy !== 'name' || sortDir !== 'asc',
  );

  const handleResetFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setStatus('active');
    setCategoryId('');
    setTagId('');
    setSortBy('name');
    setSortDir('asc');
    setPage(1);
  };

  const categorySelectOptions = useMemo(
    () =>
      sortedCategories.map((cat) => ({
        id: cat.id,
        label: categoryLabels.get(cat.id) ?? cat.name,
      })),
    [sortedCategories, categoryLabels],
  );

  if (selectedProductId) {
    return (
      <ProductDetailView
        productId={selectedProductId}
        categories={categorySelectOptions}
        brands={brands}
        canWrite={canWriteProducts}
        onBack={closeProduct}
        onOpenProduct={openProduct}
        onMutated={() => {
          void loadFilters();
          void loadProducts();
        }}
        onNavigate={onNavigate}
      />
    );
  }

  const total = listData?.pagination.total ?? 0;
  const totalPages = listData?.pagination.totalPages ?? 0;
  const currentPage = listData?.pagination.page ?? page;
  const rangeStart = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const rangeEnd = Math.min(currentPage * pageSize, total);
  const costVisible = listData?.costVisible ?? false;

  const statusTabs: Array<{ id: CatalogStatusFilter; label: string }> = [
    {
      id: 'active',
      label: filters ? `Активные (${formatInt(filters.counts.active)})` : 'Активные',
    },
    {
      id: 'archived',
      label: filters ? `Архивные (${formatInt(filters.counts.archived)})` : 'Архивные',
    },
    {
      id: 'all',
      label: filters ? `Все (${formatInt(filters.counts.total)})` : 'Все',
    },
  ];

  const renderProductCodes = (item: CatalogProductListItem) => {
    const parts: string[] = [];
    if (item.sku) parts.push(`SKU ${item.sku}`);
    if (item.externalCode) parts.push(`Код ${item.externalCode}`);
    if (item.primaryBarcode) parts.push(item.primaryBarcode);
    if (parts.length === 0) {
      return <span className="text-[var(--text-muted)]">н/д</span>;
    }
    return (
      <div className="space-y-0.5 tabular-nums">
        <div className="text-[12px] text-[var(--text-primary)]">{parts[0]}</div>
        {parts.length > 1 && (
          <div className="text-[11px] text-[var(--text-muted)]">{parts.slice(1).join(' · ')}</div>
        )}
      </div>
    );
  };

  const topTabs: Array<{ id: CatalogTopTab; label: string }> = [
    { id: 'products', label: 'Товары' },
    { id: 'brands', label: 'Бренды' },
    { id: 'categories', label: 'Категории' },
    { id: 'attributes', label: 'Характеристики' },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Товары"
        meta={
          filters
            ? `${formatInt(filters.counts.active)} активных · ${formatInt(filters.counts.archived)} в архиве`
            : undefined
        }
        action={
          <div className="flex items-center gap-2">
            {activeTab === 'products' && (
              <Button
                size="md"
                variant="secondary"
                disabled={loading}
                title="Обновить список"
                aria-label="Обновить список"
                onClick={() => {
                  void loadFilters();
                  void loadProducts();
                }}
              >
                <RefreshCw
                  className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                  strokeWidth={ICON_STROKE}
                />
              </Button>
            )}
            {canWriteProducts && (
              <Button size="md" variant="primary" onClick={() => setCreateModalOpen(true)}>
                <Plus className="w-4 h-4" strokeWidth={2} />
                <span>Добавить товар</span>
              </Button>
            )}
          </div>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs options={topTabs} value={activeTab} onChange={changeTopTab} />

        {activeTab === 'products' && (
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              size="sm"
              options={statusTabs}
              value={status}
              onChange={(next) => {
                setStatus(next);
                setPage(1);
              }}
            />
            {hasActiveFilters && (
              <Button size="sm" variant="ghost" onClick={handleResetFilters}>
                <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                <span>Сбросить</span>
              </Button>
            )}
          </div>
        )}
      </div>

      <ProductCreateModal
        open={createModalOpen}
        categories={categorySelectOptions}
        brands={brands}
        onClose={() => setCreateModalOpen(false)}
        onCreated={(created) => {
          setCreateModalOpen(false);
          void loadFilters();
          void loadProducts();
          openProduct(created.id);
        }}
      />

      {activeTab === 'brands' ? (
        <BrandsTab canWrite={canWriteProducts} onMutated={() => void loadFilters()} />
      ) : activeTab === 'categories' ? (
        <CategoriesTab canWrite={canWriteProducts} onMutated={() => void loadFilters()} />
      ) : activeTab === 'attributes' ? (
        <AttributesTab
          canWrite={canWriteProducts}
          categories={categorySelectOptions}
          onMutated={() => void loadFilters()}
        />
      ) : (
        <>
          <div className="space-y-3">

        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
          <div className="md:col-span-4 relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
              strokeWidth={ICON_STROKE}
              aria-hidden="true"
            />
            <FieldInput
              size="sm"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Поиск: название, SKU, код, штрихкод..."
              aria-label="Поиск по каталогу товаров"
              className="pl-8"
            />
          </div>

          <div className="md:col-span-3">
            <FieldSelect
              size="sm"
              aria-label="Фильтр по категории"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Все категории</option>
              <option value="uncategorized">
                Без категории
                {filters ? ` (${formatInt(filters.counts.uncategorized)})` : ''}
              </option>
              {sortedCategories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {categoryLabels.get(cat.id) ?? cat.name} ({formatInt(cat.productsTotal)})
                </option>
              ))}
            </FieldSelect>
          </div>

          <div className="md:col-span-2">
            <FieldSelect
              size="sm"
              aria-label="Фильтр по тегу"
              value={tagId}
              onChange={(e) => {
                setTagId(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Все теги</option>
              {(filters?.tags ?? []).map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name} ({formatInt(tag.productsTotal)})
                </option>
              ))}
            </FieldSelect>
          </div>

          <div className="md:col-span-3 flex items-center gap-1.5">
            <div className="flex-1 min-w-0">
              <FieldSelect
                size="sm"
                aria-label="Поле сортировки"
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as CatalogSortBy);
                  setPage(1);
                }}
              >
                <option value="name">По названию</option>
                <option value="photo_priority">Сначала в наличии и A/B</option>
                <option value="retail_price">По розничной цене</option>
                <option value="external_code">По коду CloudShop</option>
                <option value="sku">По артикулу (SKU)</option>
                <option value="updated_at">По дате обновления</option>
              </FieldSelect>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
                setPage(1);
              }}
              title={sortDir === 'asc' ? 'По возрастанию' : 'По убыванию'}
              aria-label={sortDir === 'asc' ? 'Сортировка по возрастанию' : 'Сортировка по убыванию'}
            >
              {sortDir === 'asc' ? (
                <ArrowUp className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              ) : (
                <ArrowDown className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              )}
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <div className="w-44">
            <FieldSelect
              size="sm"
              aria-label="Фильтр по фотографиям"
              value={photoFilter}
              onChange={(e) => {
                const next = e.target.value as CatalogPhotoFilter;
                setPhotoFilter(next);
                if (next === 'missing') setSortBy('photo_priority');
                setPage(1);
                const url = new URL(window.location.href);
                if (next === 'all') url.searchParams.delete('photo');
                else url.searchParams.set('photo', next);
                window.history.replaceState({}, '', `${url.pathname}${url.search}`);
              }}
            >
              <option value="all">Все товары (фото)</option>
              <option value="missing">Нет фотографий</option>
              <option value="with_photo">Есть фото</option>
            </FieldSelect>
          </div>
          {photoFilter === 'missing' && (
            <span className="text-[11.5px] text-[var(--text-muted)]">
              Показаны товары без локального файла и без рабочей внешней ссылки (либо с ошибкой загрузки).
            </span>
          )}
        </div>
      </div>

      {error && (
        <SurfaceCard className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <StatusText tone="error">Ошибка загрузки каталога</StatusText>
            <p className="text-[12px] text-[var(--text-secondary)]">{error}</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void loadProducts()}>
            Повторить
          </Button>
        </SurfaceCard>
      )}

      <section className="space-y-2">
        <SectionTitle
          title="Список товаров"
          meta={
            loading && !listData
              ? 'Загрузка...'
              : `Показано ${formatInt(rangeStart)}–${formatInt(rangeEnd)} из ${formatInt(total)}`
          }
        />

        <DataTable
          headers={
            <>
              <TableHeadCell>Товар</TableHeadCell>
              <TableHeadCell>Коды и штрихкод</TableHeadCell>
              <TableHeadCell>Категория</TableHeadCell>
              <TableHeadCell align="right">Розница</TableHeadCell>
              {costVisible && <TableHeadCell align="right">Закупка / себест.</TableHeadCell>}
              <TableHeadCell align="right">Статус</TableHeadCell>
            </>
          }
        >
          {loading && !listData ? (
            [0, 1, 2, 3, 4, 5].map((idx) => (
              <TableRow key={idx}>
                <td colSpan={costVisible ? 6 : 5} className="py-2">
                  <div className="h-5 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                </td>
              </TableRow>
            ))
          ) : !listData || listData.items.length === 0 ? (
            <TableEmptyRow colSpan={costVisible ? 6 : 5}>
              По выбранным условиям товары не найдены.
            </TableEmptyRow>
          ) : (
            listData.items.map((item) => {
              const itemArchived = !item.isActive || item.isDeletedExternally;
              return (
                <TableRow
                  key={item.id}
                  className="cursor-pointer"
                >
                  <td
                    className="py-2 pr-4 max-w-[380px]"
                    onClick={() => openProduct(item.id)}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openProduct(item.id);
                      }}
                      className="flex items-center gap-2.5 text-left w-full group cursor-pointer"
                    >
                      <ProductThumb url={item.primaryImageUrl} alt={item.name} size="sm" />
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-[13px] text-[var(--text-primary)] font-medium truncate group-hover:underline">
                          {item.name}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] truncate">
                          {[
                            formatUnit(item.unit),
                            item.tags.length > 0
                              ? item.tags.slice(0, 3).map((t) => t.name).join(' · ')
                              : null,
                            item.imagesCount > 0 ? `фото ${item.imagesCount}` : 'без фото',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                    </button>
                  </td>

                  <td
                    className="py-2 pr-4 whitespace-nowrap cursor-pointer"
                    onClick={() => openProduct(item.id)}
                  >
                    {renderProductCodes(item)}
                  </td>

                  <TableCell
                    tone="secondary"
                    className="max-w-[200px] truncate cursor-pointer"
                  >
                    <span onClick={() => openProduct(item.id)}>
                      {item.categoryName ?? 'Без категории'}
                    </span>
                  </TableCell>

                  <td
                    className="py-2 pl-4 text-right whitespace-nowrap tabular-nums cursor-pointer"
                    onClick={() => openProduct(item.id)}
                  >
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">
                      {formatMoney(item.retailPrice)}
                    </div>
                    {isPositiveDecimal(item.retailDiscount) && (
                      <div className="text-[11px] text-[var(--text-muted)]">
                        скидка {formatMoney(item.retailDiscount)}
                      </div>
                    )}
                  </td>

                  {costVisible && (
                    <td
                      className="py-2 pl-4 text-right whitespace-nowrap tabular-nums cursor-pointer"
                      onClick={() => openProduct(item.id)}
                    >
                      <div className="text-[12px] text-[var(--text-secondary)]">
                        {formatMoney(item.lastPurchasePrice)}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        себ. {formatMoney(item.lastCost)}
                      </div>
                    </td>
                  )}

                  <td
                    className="py-2 pl-4 text-right whitespace-nowrap cursor-pointer"
                    onClick={() => openProduct(item.id)}
                  >
                    {itemArchived ? (
                      <StatusText tone="warn">
                        {item.isDeletedExternally ? 'Архив · удалён' : 'Архив'}
                      </StatusText>
                    ) : (
                      <StatusText tone="ok">Активен</StatusText>
                    )}
                  </td>
                </TableRow>
              );
            })
          )}
        </DataTable>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--divider)]">
          <div className="flex items-center gap-2 text-[12px] text-[var(--text-muted)] tabular-nums">
            <span>Строк на странице:</span>
            <div className="w-20">
              <FieldSelect
                size="sm"
                aria-label="Количество строк на странице"
                value={String(pageSize)}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
              >
                <option value="25">25</option>
                <option value="50">50</option>
                <option value="100">100</option>
              </FieldSelect>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[12px] text-[var(--text-secondary)] tabular-nums">
              {totalPages > 0
                ? `Страница ${formatInt(currentPage)} из ${formatInt(totalPages)}`
                : 'Страница 0 из 0'}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={loading || currentPage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span>Назад</span>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={loading || totalPages === 0 || currentPage >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              <span>Вперёд</span>
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>
        </div>
      </section>
        </>
      )}
    </div>
  );
}
