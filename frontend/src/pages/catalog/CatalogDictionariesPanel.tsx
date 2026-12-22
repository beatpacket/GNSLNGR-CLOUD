import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Check,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type {
  AttributeDataType,
  BrandItem,
  CatalogCategoryAdminItem,
  ProductAttributeItem,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';

function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const DATA_TYPE_LABELS: Record<AttributeDataType, string> = {
  string: 'Строка',
  number: 'Число',
  boolean: 'Да / Нет',
  enum: 'Список значений',
};

/* -------------------------------------------------------------------------- */
/* Brands Tab                                                                 */
/* -------------------------------------------------------------------------- */

export function BrandsTab({
  canWrite,
  onMutated,
}: {
  canWrite: boolean;
  onMutated?: () => void;
}) {
  const [items, setItems] = useState<BrandItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [country, setCountry] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [description, setDescription] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getCatalogBrands({
        q: search.trim() || undefined,
        includeInactive,
      });
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить бренды');
    } finally {
      setLoading(false);
    }
  }, [search, includeInactive]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 200);
    return () => window.clearTimeout(timer);
  }, [load]);

  const resetForm = () => {
    setCreating(false);
    setEditingId(null);
    setFormError(null);
    setName('');
    setSlug('');
    setCountry('');
    setWebsiteUrl('');
    setDescription('');
  };

  const startCreate = () => {
    resetForm();
    setCreating(true);
  };

  const startEdit = (item: BrandItem) => {
    setCreating(false);
    setEditingId(item.id);
    setFormError(null);
    setName(item.name);
    setSlug(item.slug);
    setCountry(item.country ?? '');
    setWebsiteUrl(item.websiteUrl ?? '');
    setDescription(item.description ?? '');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    try {
      if (editingId) {
        await apiClient.updateCatalogBrand(editingId, {
          name: name.trim(),
          slug: slug.trim() || undefined,
          country: country.trim() || null,
          websiteUrl: websiteUrl.trim() || null,
          description: description.trim() || null,
        });
      } else {
        await apiClient.createCatalogBrand({
          name: name.trim(),
          slug: slug.trim() || undefined,
          country: country.trim() || null,
          websiteUrl: websiteUrl.trim() || null,
          description: description.trim() || null,
        });
      }
      resetForm();
      await load();
      onMutated?.();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Не удалось сохранить бренд');
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async (id: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.archiveCatalogBrand(id);
      setConfirmArchiveId(null);
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось архивировать бренд');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRestore = async (id: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.updateCatalogBrand(id, { isActive: true });
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось восстановить бренд');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
          <div className="relative w-full sm:w-72">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
              strokeWidth={ICON_STROKE}
              aria-hidden="true"
            />
            <FieldInput
              size="sm"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск бренда по названию или slug..."
              aria-label="Поиск брендов"
              className="pl-8"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => setIncludeInactive(e.target.checked)}
              className="rounded border-[var(--border-subtle)]"
            />
            <span>Показывать архивные</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void load()}>
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              strokeWidth={ICON_STROKE}
            />
            <span>Обновить</span>
          </Button>
          {canWrite && (
            <Button size="sm" variant="primary" onClick={startCreate}>
              <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span>Новый бренд</span>
            </Button>
          )}
        </div>
      </div>

      {(creating || editingId) && canWrite && (
        <SurfaceCard variant="elevated" className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[14px] font-medium text-[var(--text-primary)]">
              {editingId ? 'Редактирование бренда' : 'Новый бренд'}
            </h3>
            <Button size="sm" variant="ghost" onClick={resetForm} aria-label="Закрыть форму">
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>

          <form onSubmit={handleSave} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <FieldInput
                id="brand-name"
                size="sm"
                label="Название *"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={120}
                placeholder="Например, Horhe Jäger"
              />
              <FieldInput
                id="brand-slug"
                size="sm"
                label="Slug (авто, если пусто)"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                maxLength={120}
                placeholder="horhe-jager"
              />
              <FieldInput
                id="brand-country"
                size="sm"
                label="Страна"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                maxLength={80}
                placeholder="Россия"
              />
              <FieldInput
                id="brand-website"
                size="sm"
                label="Сайт (http:// или https://)"
                type="url"
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                maxLength={300}
                placeholder="https://example.com"
              />
            </div>

            <FieldInput
              id="brand-desc"
              size="sm"
              label="Описание"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={1000}
              placeholder="Краткая заметка о производителе или бренде"
            />

            {formError && (
              <p className="text-[12px] text-[var(--status-error)]">{formError}</p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button size="sm" variant="secondary" type="button" onClick={resetForm}>
                Отмена
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={submitting || !name.trim()}>
                <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                <span>{submitting ? 'Сохранение...' : 'Сохранить'}</span>
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {error && (
        <SurfaceCard className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <StatusText tone="error">Ошибка справочника брендов</StatusText>
            <p className="text-[12px] text-[var(--text-secondary)]">{error}</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            Повторить
          </Button>
        </SurfaceCard>
      )}

      <section className="space-y-2">
        <SectionTitle
          title="Справочник брендов"
          meta={loading ? 'Загрузка...' : `${items.length} записей`}
        />

        <DataTable
          headers={
            <>
              <TableHeadCell>Бренд</TableHeadCell>
              <TableHeadCell>Slug</TableHeadCell>
              <TableHeadCell>Страна и сайт</TableHeadCell>
              <TableHeadCell align="right">Товаров</TableHeadCell>
              <TableHeadCell align="right">Статус</TableHeadCell>
              {canWrite && <TableHeadCell align="right">Действия</TableHeadCell>}
            </>
          }
        >
          {loading && items.length === 0 ? (
            [0, 1, 2].map((i) => (
              <TableRow key={i}>
                <td colSpan={canWrite ? 6 : 5} className="py-2">
                  <div className="h-5 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                </td>
              </TableRow>
            ))
          ) : items.length === 0 ? (
            <TableEmptyRow colSpan={canWrite ? 6 : 5}>
              Бренды пока не созданы. Справочник пуст до ручного наполнения менеджером.
            </TableEmptyRow>
          ) : (
            items.map((item) => (
              <TableRow key={item.id}>
                <TableCell emphasis>
                  <div>{item.name}</div>
                  {item.description && (
                    <div className="text-[11px] text-[var(--text-muted)] truncate max-w-[260px]">
                      {item.description}
                    </div>
                  )}
                </TableCell>
                <TableCell tone="muted" className="font-mono text-[12px]">
                  {item.slug}
                </TableCell>
                <TableCell tone="secondary">
                  <div className="flex items-center gap-2">
                    <span>{item.country ?? 'н/д'}</span>
                    {isSafeHttpUrl(item.websiteUrl) && (
                      <>
                        <span className="text-[var(--text-muted)]" aria-hidden="true">
                          ·
                        </span>
                        <a
                          href={item.websiteUrl!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[12px] text-[var(--status-info)] hover:underline"
                        >
                          <span>Сайт</span>
                          <ExternalLink className="w-3 h-3" strokeWidth={ICON_STROKE} />
                        </a>
                      </>
                    )}
                  </div>
                </TableCell>
                <TableCell align="right" tabular>
                  {item.productsCount}
                </TableCell>
                <TableCell align="right">
                  {item.isActive ? (
                    <StatusText tone="ok">Активен</StatusText>
                  ) : (
                    <StatusText tone="warn">Архив</StatusText>
                  )}
                </TableCell>
                {canWrite && (
                  <TableCell align="right">
                    <div className="inline-flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => startEdit(item)}
                        disabled={submitting}
                        title="Редактировать"
                      >
                        <Pencil className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      </Button>
                      {item.isActive ? (
                        confirmArchiveId === item.id ? (
                          <>
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={submitting}
                              onClick={() => void handleArchive(item.id)}
                            >
                              В архив
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmArchiveId(null)}
                            >
                              Отмена
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={submitting}
                            onClick={() => setConfirmArchiveId(item.id)}
                            title="Архивировать"
                          >
                            <Archive className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          </Button>
                        )
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={submitting}
                          onClick={() => void handleRestore(item.id)}
                          title="Восстановить"
                        >
                          <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))
          )}
        </DataTable>
      </section>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Categories Tab                                                             */
/* -------------------------------------------------------------------------- */

export function CategoriesTab({
  canWrite,
  onMutated,
}: {
  canWrite: boolean;
  onMutated?: () => void;
}) {
  const [items, setItems] = useState<CatalogCategoryAdminItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [slug, setSlug] = useState('');
  const [sortOrder, setSortOrder] = useState('0');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getCatalogCategoriesAdmin({
        q: search.trim() || undefined,
        includeInactive,
      });
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить категории');
    } finally {
      setLoading(false);
    }
  }, [search, includeInactive]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 200);
    return () => window.clearTimeout(timer);
  }, [load]);

  const parentCandidates = useMemo(
    () => items.filter((c) => c.id !== editingId),
    [items, editingId],
  );

  const resetForm = () => {
    setCreating(false);
    setEditingId(null);
    setFormError(null);
    setName('');
    setParentId('');
    setSlug('');
    setSortOrder('0');
  };

  const startCreate = () => {
    resetForm();
    setCreating(true);
  };

  const startEdit = (item: CatalogCategoryAdminItem) => {
    setCreating(false);
    setEditingId(item.id);
    setFormError(null);
    setName(item.name);
    setParentId(item.parentId ?? '');
    setSlug(item.slug ?? '');
    setSortOrder(String(item.sortOrder));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    const parsedOrder = Number.parseInt(sortOrder, 10);
    try {
      if (editingId) {
        await apiClient.updateCatalogCategory(editingId, {
          name: name.trim(),
          parentId: parentId || null,
          slug: slug.trim() || null,
          sortOrder: Number.isFinite(parsedOrder) ? parsedOrder : 0,
        });
      } else {
        await apiClient.createCatalogCategory({
          name: name.trim(),
          parentId: parentId || null,
          slug: slug.trim() || undefined,
          sortOrder: Number.isFinite(parsedOrder) ? parsedOrder : 0,
        });
      }
      resetForm();
      await load();
      onMutated?.();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Не удалось сохранить категорию');
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async (id: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.archiveCatalogCategory(id);
      setConfirmArchiveId(null);
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось архивировать категорию');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRestore = async (id: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.updateCatalogCategory(id, { isActive: true });
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось восстановить категорию');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
          <div className="relative w-full sm:w-72">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
              strokeWidth={ICON_STROKE}
              aria-hidden="true"
            />
            <FieldInput
              size="sm"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск категории по названию или slug..."
              aria-label="Поиск категорий"
              className="pl-8"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => setIncludeInactive(e.target.checked)}
              className="rounded border-[var(--border-subtle)]"
            />
            <span>Показывать архивные</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void load()}>
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              strokeWidth={ICON_STROKE}
            />
            <span>Обновить</span>
          </Button>
          {canWrite && (
            <Button size="sm" variant="primary" onClick={startCreate}>
              <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span>Новая категория</span>
            </Button>
          )}
        </div>
      </div>

      {(creating || editingId) && canWrite && (
        <SurfaceCard variant="elevated" className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[14px] font-medium text-[var(--text-primary)]">
              {editingId ? 'Редактирование категории' : 'Новая категория'}
            </h3>
            <Button size="sm" variant="ghost" onClick={resetForm} aria-label="Закрыть форму">
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>

          <form onSubmit={handleSave} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <FieldInput
                id="cat-name"
                size="sm"
                label="Название *"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={120}
              />
              <FieldSelect
                id="cat-parent"
                size="sm"
                label="Родительская категория"
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
              >
                <option value="">Корневая категория</option>
                {parentCandidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.parentName ? `${c.parentName} / ${c.name}` : c.name}
                  </option>
                ))}
              </FieldSelect>
              <FieldInput
                id="cat-slug"
                size="sm"
                label="Slug (авто, если пусто)"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                maxLength={120}
              />
              <FieldInput
                id="cat-order"
                size="sm"
                type="number"
                label="Порядок сортировки"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
              />
            </div>

            {formError && (
              <p className="text-[12px] text-[var(--status-error)]">{formError}</p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button size="sm" variant="secondary" type="button" onClick={resetForm}>
                Отмена
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={submitting || !name.trim()}>
                <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                <span>{submitting ? 'Сохранение...' : 'Сохранить'}</span>
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {error && (
        <SurfaceCard className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <StatusText tone="error">Ошибка справочника категорий</StatusText>
            <p className="text-[12px] text-[var(--text-secondary)]">{error}</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            Повторить
          </Button>
        </SurfaceCard>
      )}

      <section className="space-y-2">
        <SectionTitle
          title="Категории каталога"
          meta={loading ? 'Загрузка...' : `${items.length} записей`}
        />

        <DataTable
          headers={
            <>
              <TableHeadCell>Категория</TableHeadCell>
              <TableHeadCell>Родитель</TableHeadCell>
              <TableHeadCell>Источник / ERP-поля</TableHeadCell>
              <TableHeadCell align="right">Товаров</TableHeadCell>
              <TableHeadCell align="right">Подкат.</TableHeadCell>
              <TableHeadCell align="right">Статус</TableHeadCell>
              {canWrite && <TableHeadCell align="right">Действия</TableHeadCell>}
            </>
          }
        >
          {loading && items.length === 0 ? (
            [0, 1, 2].map((i) => (
              <TableRow key={i}>
                <td colSpan={canWrite ? 7 : 6} className="py-2">
                  <div className="h-5 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                </td>
              </TableRow>
            ))
          ) : items.length === 0 ? (
            <TableEmptyRow colSpan={canWrite ? 7 : 6}>
              Категории по заданному фильтру не найдены.
            </TableEmptyRow>
          ) : (
            items.map((item) => (
              <TableRow key={item.id}>
                <TableCell emphasis>
                  <div>{item.name}</div>
                  {item.slug && (
                    <div className="text-[11px] font-mono text-[var(--text-muted)]">{item.slug}</div>
                  )}
                </TableCell>
                <TableCell tone="secondary">{item.parentName ?? 'Корень'}</TableCell>
                <TableCell tone="muted">
                  <span>{item.source === 'erp' ? 'ERP' : 'CloudShop'}</span>
                  {item.erpManagedFields.length > 0 && (
                    <span className="ml-1.5 text-[11px]">
                      · защищено: {item.erpManagedFields.join(', ')}
                    </span>
                  )}
                </TableCell>
                <TableCell align="right" tabular>
                  {item.productsCount}
                </TableCell>
                <TableCell align="right" tabular tone="secondary">
                  {item.childrenCount}
                </TableCell>
                <TableCell align="right">
                  {item.isActive ? (
                    <StatusText tone="ok">Активна</StatusText>
                  ) : (
                    <StatusText tone="warn">Архив</StatusText>
                  )}
                </TableCell>
                {canWrite && (
                  <TableCell align="right">
                    <div className="inline-flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => startEdit(item)}
                        disabled={submitting}
                        title="Редактировать"
                      >
                        <Pencil className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      </Button>
                      {item.isActive ? (
                        confirmArchiveId === item.id ? (
                          <>
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={submitting}
                              onClick={() => void handleArchive(item.id)}
                            >
                              В архив
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmArchiveId(null)}
                            >
                              Отмена
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={submitting}
                            onClick={() => setConfirmArchiveId(item.id)}
                            title="Архивировать"
                          >
                            <Archive className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          </Button>
                        )
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={submitting}
                          onClick={() => void handleRestore(item.id)}
                          title="Восстановить"
                        >
                          <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))
          )}
        </DataTable>
      </section>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Attributes Constructor Tab                                                 */
/* -------------------------------------------------------------------------- */

export function AttributesTab({
  canWrite,
  categories,
  onMutated,
}: {
  canWrite: boolean;
  categories: Array<{ id: string; label: string }>;
  onMutated?: () => void;
}) {
  const [items, setItems] = useState<ProductAttributeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [onlyVariantAxes, setOnlyVariantAxes] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [dataType, setDataType] = useState<AttributeDataType>('string');
  const [unit, setUnit] = useState('');
  const [enumOptionsText, setEnumOptionsText] = useState('');
  const [isVariantAxis, setIsVariantAxis] = useState(false);
  const [isRequired, setIsRequired] = useState(false);
  const [isFilterable, setIsFilterable] = useState(true);
  const [sortOrder, setSortOrder] = useState('0');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getCatalogAttributes({
        categoryId: categoryFilter || undefined,
        includeGlobal: true,
        includeInactive,
        onlyVariantAxes,
      });
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить характеристики');
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, includeInactive, onlyVariantAxes]);

  useEffect(() => {
    void load();
  }, [load]);

  const resetForm = () => {
    setCreating(false);
    setEditingId(null);
    setFormError(null);
    setCode('');
    setName('');
    setCategoryId('');
    setDataType('string');
    setUnit('');
    setEnumOptionsText('');
    setIsVariantAxis(false);
    setIsRequired(false);
    setIsFilterable(true);
    setSortOrder('0');
  };

  const startCreate = () => {
    resetForm();
    setCreating(true);
  };

  const startEdit = (item: ProductAttributeItem) => {
    setCreating(false);
    setEditingId(item.id);
    setFormError(null);
    setCode(item.code);
    setName(item.name);
    setCategoryId(item.categoryId ?? '');
    setDataType(item.dataType);
    setUnit(item.unit ?? '');
    setEnumOptionsText(item.enumOptions ? item.enumOptions.join(', ') : '');
    setIsVariantAxis(item.isVariantAxis);
    setIsRequired(item.isRequired);
    setIsFilterable(item.isFilterable);
    setSortOrder(String(item.sortOrder));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);

    const parsedOrder = Number.parseInt(sortOrder, 10);
    const parsedEnum =
      dataType === 'enum'
        ? enumOptionsText
            .split(/[,;\n]/)
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
        : null;

    try {
      if (editingId) {
        await apiClient.updateCatalogAttribute(editingId, {
          name: name.trim(),
          categoryId: categoryId || null,
          unit: unit.trim() || null,
          enumOptions: dataType === 'enum' ? parsedEnum : undefined,
          isVariantAxis,
          isRequired,
          isFilterable,
          sortOrder: Number.isFinite(parsedOrder) ? parsedOrder : 0,
        });
      } else {
        await apiClient.createCatalogAttribute({
          code: code.trim().toLowerCase(),
          name: name.trim(),
          categoryId: categoryId || null,
          dataType,
          unit: unit.trim() || null,
          enumOptions: dataType === 'enum' ? parsedEnum : null,
          isVariantAxis,
          isRequired,
          isFilterable,
          sortOrder: Number.isFinite(parsedOrder) ? parsedOrder : 0,
        });
      }
      resetForm();
      await load();
      onMutated?.();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Не удалось сохранить характеристику');
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async (id: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.archiveCatalogAttribute(id);
      setConfirmArchiveId(null);
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось архивировать характеристику');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRestore = async (id: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.updateCatalogAttribute(id, { isActive: true });
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось восстановить характеристику');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
          <div className="w-full sm:w-64">
            <FieldSelect
              size="sm"
              aria-label="Фильтр характеристик по категории"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="">Все категории и общие</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.label}
                </option>
              ))}
            </FieldSelect>
          </div>
          <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyVariantAxes}
              onChange={(e) => setOnlyVariantAxes(e.target.checked)}
              className="rounded border-[var(--border-subtle)]"
            />
            <span>Только оси вариантов</span>
          </label>
          <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => setIncludeInactive(e.target.checked)}
              className="rounded border-[var(--border-subtle)]"
            />
            <span>Показывать архивные</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void load()}>
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              strokeWidth={ICON_STROKE}
            />
            <span>Обновить</span>
          </Button>
          {canWrite && (
            <Button size="sm" variant="primary" onClick={startCreate}>
              <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span>Новая характеристика</span>
            </Button>
          )}
        </div>
      </div>

      {(creating || editingId) && canWrite && (
        <SurfaceCard variant="elevated" className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[14px] font-medium text-[var(--text-primary)]">
              {editingId ? 'Редактирование характеристики' : 'Новая характеристика конструктора'}
            </h3>
            <Button size="sm" variant="ghost" onClick={resetForm} aria-label="Закрыть форму">
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>

          <form onSubmit={handleSave} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <FieldInput
                id="attr-code"
                size="sm"
                label="Код (a-z, 0-9, _) *"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
                disabled={Boolean(editingId)}
                maxLength={64}
                placeholder="caliber_mm"
              />
              <FieldInput
                id="attr-name"
                size="sm"
                label="Название *"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={120}
                placeholder="Калибр"
              />
              <FieldSelect
                id="attr-type"
                size="sm"
                label="Тип значения *"
                value={dataType}
                disabled={Boolean(editingId)}
                onChange={(e) => setDataType(e.target.value as AttributeDataType)}
              >
                <option value="string">Строка</option>
                <option value="number">Число</option>
                <option value="boolean">Да / Нет</option>
                <option value="enum">Список значений</option>
              </FieldSelect>
              <FieldSelect
                id="attr-category"
                size="sm"
                label="Область действия"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                <option value="">Общая для всех категорий</option>
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.label}
                  </option>
                ))}
              </FieldSelect>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <FieldInput
                id="attr-unit"
                size="sm"
                label="Единица измерения (опц.)"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                maxLength={32}
                placeholder="мм, г, бар..."
              />
              <FieldInput
                id="attr-order"
                size="sm"
                type="number"
                label="Порядок сортировки"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
              />
              {dataType === 'enum' && (
                <FieldInput
                  id="attr-enum"
                  size="sm"
                  label="Варианты (через запятую) *"
                  value={enumOptionsText}
                  onChange={(e) => setEnumOptionsText(e.target.value)}
                  placeholder="4.5, 5.5, 6.35"
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-5 pt-1 text-[12px] text-[var(--text-secondary)]">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={isVariantAxis}
                  onChange={(e) => setIsVariantAxis(e.target.checked)}
                />
                <span>Ось модификаций (вариантов)</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={isFilterable}
                  onChange={(e) => setIsFilterable(e.target.checked)}
                />
                <span>Доступна для фильтрации</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={isRequired}
                  onChange={(e) => setIsRequired(e.target.checked)}
                />
                <span>Обязательная при заполнении</span>
              </label>
            </div>

            {formError && (
              <p className="text-[12px] text-[var(--status-error)]">{formError}</p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button size="sm" variant="secondary" type="button" onClick={resetForm}>
                Отмена
              </Button>
              <Button
                size="sm"
                variant="primary"
                type="submit"
                disabled={submitting || !name.trim() || (!editingId && !code.trim())}
              >
                <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                <span>{submitting ? 'Сохранение...' : 'Сохранить'}</span>
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {error && (
        <SurfaceCard className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <StatusText tone="error">Ошибка справочника характеристик</StatusText>
            <p className="text-[12px] text-[var(--text-secondary)]">{error}</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            Повторить
          </Button>
        </SurfaceCard>
      )}

      <section className="space-y-2">
        <SectionTitle
          title="Конструктор характеристик"
          meta={loading ? 'Загрузка...' : `${items.length} определений`}
        />

        <DataTable
          headers={
            <>
              <TableHeadCell>Характеристика</TableHeadCell>
              <TableHeadCell>Тип и варианты</TableHeadCell>
              <TableHeadCell>Категория</TableHeadCell>
              <TableHeadCell>Назначение</TableHeadCell>
              <TableHeadCell align="right">Заполнено</TableHeadCell>
              <TableHeadCell align="right">Статус</TableHeadCell>
              {canWrite && <TableHeadCell align="right">Действия</TableHeadCell>}
            </>
          }
        >
          {loading && items.length === 0 ? (
            [0, 1, 2].map((i) => (
              <TableRow key={i}>
                <td colSpan={canWrite ? 7 : 6} className="py-2">
                  <div className="h-5 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                </td>
              </TableRow>
            ))
          ) : items.length === 0 ? (
            <TableEmptyRow colSpan={canWrite ? 7 : 6}>
              Характеристики ещё не определены. Добавьте нужные поля вручную по мере наполнения каталога.
            </TableEmptyRow>
          ) : (
            items.map((item) => (
              <TableRow key={item.id}>
                <TableCell emphasis>
                  <div>
                    {item.name}
                    {item.unit ? ` (${item.unit})` : ''}
                  </div>
                  <div className="text-[11px] font-mono text-[var(--text-muted)]">{item.code}</div>
                </TableCell>
                <TableCell tone="secondary">
                  <div>{DATA_TYPE_LABELS[item.dataType]}</div>
                  {item.enumOptions && item.enumOptions.length > 0 && (
                    <div className="text-[11px] text-[var(--text-muted)] truncate max-w-[220px]">
                      {item.enumOptions.join(' · ')}
                    </div>
                  )}
                </TableCell>
                <TableCell tone="secondary">{item.categoryName ?? 'Общая'}</TableCell>
                <TableCell tone="muted">
                  {[
                    item.isVariantAxis ? 'Ось вариантов' : null,
                    item.isRequired ? 'Обязательная' : null,
                    item.isFilterable ? 'Фильтр' : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Справочная'}
                </TableCell>
                <TableCell align="right" tabular>
                  {item.valuesCount}
                </TableCell>
                <TableCell align="right">
                  {item.isActive ? (
                    <StatusText tone="ok">Активна</StatusText>
                  ) : (
                    <StatusText tone="warn">Архив</StatusText>
                  )}
                </TableCell>
                {canWrite && (
                  <TableCell align="right">
                    <div className="inline-flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => startEdit(item)}
                        disabled={submitting}
                        title="Редактировать"
                      >
                        <Pencil className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      </Button>
                      {item.isActive ? (
                        confirmArchiveId === item.id ? (
                          <>
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={submitting}
                              onClick={() => void handleArchive(item.id)}
                            >
                              В архив
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmArchiveId(null)}
                            >
                              Отмена
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={submitting}
                            onClick={() => setConfirmArchiveId(item.id)}
                            title="Архивировать"
                          >
                            <Archive className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          </Button>
                        )
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={submitting}
                          onClick={() => void handleRestore(item.id)}
                          title="Восстановить"
                        >
                          <RotateCcw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))
          )}
        </DataTable>
      </section>
    </div>
  );
}
