import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Layers, Plus, Star, Trash2, X } from 'lucide-react';
import type {
  BarcodeType,
  BrandItem,
  ManualPriceType,
  ProductAttributeItem,
  ProductAttributeValueInput,
  ProductKind,
  ProductOperationalProfile,
} from '../../../../shared/index.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  KeyValueRow,
  ListContainer,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';

function formatMoney(value: string | null | undefined): string {
  if (!value || value.trim() === '') return 'н/д';
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracRaw = ''] = unsigned.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const fracTwo = (fracRaw + '00').slice(0, 2);
  const sign = negative ? '−' : '';
  return fracTwo === '00' ? `${sign}${formattedInt} ₽` : `${sign}${formattedInt},${fracTwo} ₽`;
}

/* -------------------------------------------------------------------------- */
/* 1. Product Edit Form                                                       */
/* -------------------------------------------------------------------------- */

export function ProductEditForm({
  profile,
  categories,
  brands,
  onSaved,
  onCancel,
}: {
  profile: ProductOperationalProfile;
  categories: Array<{ id: string; label: string }>;
  brands: BrandItem[];
  onSaved: (updated: ProductOperationalProfile) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(profile.name);
  const [categoryId, setCategoryId] = useState(profile.category?.id ?? '');
  const [brandId, setBrandId] = useState(profile.brand?.id ?? '');
  const [productKind, setProductKind] = useState<ProductKind>(profile.productKind);
  const [sku, setSku] = useState(profile.sku ?? '');
  const [pluCode, setPluCode] = useState(profile.pluCode ?? '');
  const [unit, setUnit] = useState(profile.unit);
  const [weightKg, setWeightKg] = useState(profile.weightKg ?? '');
  const [description, setDescription] = useState(profile.description ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const updated = await apiClient.updateOperationalProduct(profile.id, {
        name: name.trim(),
        categoryId: categoryId || null,
        brandId: brandId || null,
        ...(profile.productKind !== 'variant' ? { productKind } : {}),
        sku: sku.trim() || null,
        pluCode: pluCode.trim() || null,
        unit: unit.trim() || 'pcs',
        weightKg: weightKg.trim() || null,
        description: description.trim() || null,
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обновить карточку товара');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SurfaceCard variant="elevated" className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-[14px] font-medium text-[var(--text-primary)]">
            Редактирование карточки товара
          </h3>
          {profile.source === 'cloudshop' && (
            <p className="text-[11.5px] text-[var(--text-muted)]">
              Изменённые поля будут добавлены в список ERP-управляемых (`erp_managed_fields`) и защищены от перезаписи в День X.
            </p>
          )}
        </div>
        <Button size="sm" variant="ghost" onClick={onCancel} aria-label="Отменить редактирование">
          <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
        </Button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2">
            <FieldInput
              id="edit-prod-name"
              size="sm"
              label="Название *"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={255}
            />
          </div>
          {profile.productKind !== 'variant' ? (
            <FieldSelect
              id="edit-prod-kind"
              size="sm"
              label="Тип карточки"
              value={productKind}
              onChange={(e) => setProductKind(e.target.value as ProductKind)}
            >
              <option value="simple">Обычный SKU</option>
              <option value="parent_template">Родительский шаблон</option>
            </FieldSelect>
          ) : (
            <FieldInput
              id="edit-prod-kind-ro"
              size="sm"
              label="Тип карточки"
              value="Модификация (variant)"
              disabled
            />
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <FieldSelect
            id="edit-prod-cat"
            size="sm"
            label="Категория"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">Без категории</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.label}
              </option>
            ))}
          </FieldSelect>
          <FieldSelect
            id="edit-prod-brand"
            size="sm"
            label="Бренд"
            value={brandId}
            onChange={(e) => setBrandId(e.target.value)}
          >
            <option value="">Без бренда</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
                {b.isActive ? '' : ' (архив)'}
              </option>
            ))}
          </FieldSelect>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <FieldInput
            id="edit-prod-sku"
            size="sm"
            label="Артикул (SKU)"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            maxLength={100}
          />
          <FieldInput
            id="edit-prod-plu"
            size="sm"
            label="PLU"
            value={pluCode}
            onChange={(e) => setPluCode(e.target.value)}
            maxLength={64}
          />
          <FieldInput
            id="edit-prod-unit"
            size="sm"
            label="Ед. изм."
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            maxLength={32}
          />
          <FieldInput
            id="edit-prod-weight"
            size="sm"
            label="Вес (кг)"
            value={weightKg}
            onChange={(e) => setWeightKg(e.target.value)}
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="edit-prod-desc" className="block text-[12px] text-[var(--text-secondary)]">
            Описание
          </label>
          <textarea
            id="edit-prod-desc"
            rows={3}
            maxLength={4000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:bg-[var(--input-focus-bg)] focus:outline-none"
          />
        </div>

        {error && <p className="text-[12px] text-[var(--status-error)]">{error}</p>}

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button size="sm" variant="secondary" type="button" onClick={onCancel}>
            Отмена
          </Button>
          <Button size="sm" variant="primary" type="submit" disabled={submitting || !name.trim()}>
            <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            <span>{submitting ? 'Сохранение...' : 'Сохранить изменения'}</span>
          </Button>
        </div>
      </form>
    </SurfaceCard>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Retail / Storefront Price Change Form                                   */
/* -------------------------------------------------------------------------- */

export function ProductPriceChangeForm({
  productId,
  currentRetailPrice,
  currentRetailDiscount,
  onUpdated,
}: {
  productId: string;
  currentRetailPrice: string;
  currentRetailDiscount: string;
  onUpdated: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [priceType, setPriceType] = useState<ManualPriceType>('retail');
  const [price, setPrice] = useState(currentRetailPrice);
  const [discount, setDiscount] = useState(currentRetailDiscount);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    setPrice(currentRetailPrice);
    setDiscount(currentRetailDiscount);
  }, [currentRetailPrice, currentRetailDiscount]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiClient.updateProductPrice(productId, {
        priceType,
        price: price.trim(),
        ...(priceType === 'retail' ? { retailDiscount: discount.trim() || '0.00' } : {}),
        reason: reason.trim(),
      });
      setReason('');
      setOpen(false);
      setSuccessMsg('Цена обновлена и зафиксирована в истории цен.');
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось изменить цену');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
        {successMsg ? (
          <span className="text-[12px] text-[var(--status-ok)]">{successMsg}</span>
        ) : (
          <span className="text-[11.5px] text-[var(--text-muted)]">
            Прошлые продажи и закупочная себестоимость при смене цены не переписываются.
          </span>
        )}
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setSuccessMsg(null);
            setError(null);
            setOpen(true);
          }}
        >
          Изменить цену
        </Button>
      </div>
    );
  }

  return (
    <SurfaceCard variant="subtle" padding="sm" className="mt-2 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-[var(--text-primary)]">
          Новое значение цены (ERP)
        </span>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)} aria-label="Скрыть форму цены">
          <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
        </Button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <FieldSelect
            id="price-type"
            size="sm"
            label="Тип цены"
            value={priceType}
            onChange={(e) => setPriceType(e.target.value as ManualPriceType)}
          >
            <option value="retail">Розничная (основная)</option>
            <option value="storefront">Витринная (сайт)</option>
          </FieldSelect>
          <FieldInput
            id="price-value"
            size="sm"
            label="Новая цена (₽) *"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            required
          />
          {priceType === 'retail' && (
            <FieldInput
              id="price-discount"
              size="sm"
              label="Скидка (₽)"
              value={discount}
              onChange={(e) => setDiscount(e.target.value)}
            />
          )}
        </div>

        <FieldInput
          id="price-reason"
          size="sm"
          label="Причина изменения (обязательно для истории и аудита) *"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
          maxLength={300}
          placeholder="Например, обновление прайса поставщика"
        />

        {error && <p className="text-[12px] text-[var(--status-error)]">{error}</p>}

        <div className="flex items-center justify-end gap-2">
          <Button size="sm" variant="secondary" type="button" onClick={() => setOpen(false)}>
            Отмена
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            disabled={submitting || !price.trim() || !reason.trim()}
          >
            <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            <span>{submitting ? 'Сохранение...' : 'Зафиксировать цену'}</span>
          </Button>
        </div>
      </form>
    </SurfaceCard>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Barcodes Manager                                                        */
/* -------------------------------------------------------------------------- */

export function ProductBarcodesManager({
  productId,
  barcodes,
  primaryBarcodeFallback,
  canWrite,
  formatSource,
  onChanged,
}: {
  productId: string;
  barcodes: Array<{
    id: string;
    barcode: string;
    barcodeType: string | null;
    isPrimary: boolean;
    source: string;
  }>;
  primaryBarcodeFallback: string | null;
  canWrite: boolean;
  formatSource: (src: string) => string;
  onChanged: () => Promise<void>;
}) {
  const [newBarcode, setNewBarcode] = useState('');
  const [barcodeType, setBarcodeType] = useState<BarcodeType>('EAN13');
  const [isPrimary, setIsPrimary] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBarcode.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.addProductBarcode(productId, {
        barcode: newBarcode.trim(),
        barcodeType,
        isPrimary: barcodes.length === 0 ? true : isPrimary,
      });
      setNewBarcode('');
      setIsPrimary(false);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось добавить штрихкод');
    } finally {
      setBusy(false);
    }
  };

  const handleSetPrimary = async (barcodeId: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.setPrimaryProductBarcode(productId, barcodeId);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось назначить основной штрихкод');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (barcodeId: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.deleteProductBarcode(productId, barcodeId);
      setConfirmDeleteId(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось удалить штрихкод');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-2">
      <SectionTitle
        title="Штрихкоды"
        meta={
          barcodes.length > 0
            ? `${barcodes.length} записей`
            : primaryBarcodeFallback
              ? '1 основной'
              : 'отсутствуют'
        }
      />

      {barcodes.length > 0 ? (
        <DataTable
          headers={
            <>
              <TableHeadCell>Штрихкод</TableHeadCell>
              <TableHeadCell>Тип</TableHeadCell>
              <TableHeadCell>Статус</TableHeadCell>
              <TableHeadCell>Источник</TableHeadCell>
              {canWrite && <TableHeadCell align="right">Действия</TableHeadCell>}
            </>
          }
        >
          {barcodes.map((bc) => (
            <TableRow key={bc.id}>
              <TableCell tabular emphasis>
                {bc.barcode}
              </TableCell>
              <TableCell tone="secondary">{bc.barcodeType ?? 'н/д'}</TableCell>
              <TableCell tone="secondary">
                {bc.isPrimary ? 'Основной' : 'Дополнительный'}
              </TableCell>
              <TableCell tone="muted">{formatSource(bc.source)}</TableCell>
              {canWrite && (
                <TableCell align="right">
                  <div className="inline-flex items-center gap-1">
                    {!bc.isPrimary && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void handleSetPrimary(bc.id)}
                        title="Сделать основным"
                      >
                        <Star className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      </Button>
                    )}
                    {confirmDeleteId === bc.id ? (
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy}
                          onClick={() => void handleDelete(bc.id)}
                        >
                          Удалить
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Отмена
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(bc.id)}
                        title="Удалить штрихкод"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      </Button>
                    )}
                  </div>
                </TableCell>
              )}
            </TableRow>
          ))}
        </DataTable>
      ) : primaryBarcodeFallback ? (
        <ListContainer>
          <KeyValueRow
            label="Основной штрихкод"
            value={<span className="tabular-nums font-medium">{primaryBarcodeFallback}</span>}
          />
        </ListContainer>
      ) : (
        <p className="py-1 text-[12px] text-[var(--text-muted)]">
          Штрихкоды для этого товара не зафиксированы в базе данных.
        </p>
      )}

      {error && <p className="text-[12px] text-[var(--status-error)]">{error}</p>}

      {canWrite && (
        <form
          onSubmit={handleAdd}
          className="flex flex-wrap items-end gap-2 pt-2 border-t border-[var(--divider)]"
        >
          <div className="w-full sm:w-52">
            <FieldInput
              size="sm"
              label="Новый штрихкод"
              value={newBarcode}
              onChange={(e) => setNewBarcode(e.target.value)}
              placeholder="4600000000000"
              maxLength={64}
            />
          </div>
          <div className="w-32">
            <FieldSelect
              size="sm"
              label="Тип"
              value={barcodeType}
              onChange={(e) => setBarcodeType(e.target.value as BarcodeType)}
            >
              <option value="EAN13">EAN13</option>
              <option value="EAN8">EAN8</option>
              <option value="UPC">UPC</option>
              <option value="CODE128">CODE128</option>
              <option value="QR">QR</option>
              <option value="INTERNAL">INTERNAL</option>
              <option value="OTHER">OTHER</option>
            </FieldSelect>
          </div>
          <label className="inline-flex items-center gap-1.5 h-[var(--control-height-sm)] text-[12px] text-[var(--text-secondary)] cursor-pointer select-none px-1">
            <input
              type="checkbox"
              checked={isPrimary}
              onChange={(e) => setIsPrimary(e.target.checked)}
            />
            <span>Основной</span>
          </label>
          <Button size="sm" variant="secondary" type="submit" disabled={busy || !newBarcode.trim()}>
            <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            <span>Добавить</span>
          </Button>
        </form>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Typed Product Attributes Manager                                        */
/* -------------------------------------------------------------------------- */

export function ProductAttributesManager({
  profile,
  canWrite,
  onSaved,
}: {
  profile: ProductOperationalProfile;
  canWrite: boolean;
  onSaved: (updated: ProductOperationalProfile) => void;
}) {
  const [definitions, setDefinitions] = useState<ProductAttributeItem[]>([]);
  const [loadingDefs, setLoadingDefs] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDefinitions = useCallback(async () => {
    setLoadingDefs(true);
    setError(null);
    try {
      const res = await apiClient.getCatalogAttributes({
        categoryId: profile.category?.id ?? undefined,
        includeGlobal: true,
        includeInactive: false,
      });
      setDefinitions(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить справочник характеристик');
    } finally {
      setLoadingDefs(false);
    }
  }, [profile.category?.id]);

  const openEditor = async () => {
    setEditing(true);
    await loadDefinitions();
    const initial: Record<string, string> = {};
    for (const val of profile.attributeValues) {
      if (val.dataType === 'number') {
        initial[val.attributeId] = val.valueNumber ?? '';
      } else if (val.dataType === 'boolean') {
        initial[val.attributeId] =
          val.valueBoolean === true ? 'true' : val.valueBoolean === false ? 'false' : '';
      } else {
        initial[val.attributeId] = val.valueText ?? '';
      }
    }
    setDraft(initial);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const payload: ProductAttributeValueInput[] = [];
      for (const def of definitions) {
        const raw = (draft[def.id] ?? '').trim();
        if (raw === '') {
          // Clear previously assigned value if emptied
          if (profile.attributeValues.some((v) => v.attributeId === def.id)) {
            payload.push({ attributeId: def.id, value: null });
          }
          continue;
        }
        if (def.dataType === 'number') {
          const parsed = Number(raw.replace(',', '.'));
          if (!Number.isFinite(parsed)) {
            setError(`Характеристика «${def.name}» ожидает числовое значение`);
            setSaving(false);
            return;
          }
          payload.push({ attributeId: def.id, value: parsed });
        } else if (def.dataType === 'boolean') {
          payload.push({ attributeId: def.id, value: raw === 'true' });
        } else {
          payload.push({ attributeId: def.id, value: raw });
        }
      }

      const updated = await apiClient.setProductAttributeValues(profile.id, payload);
      setEditing(false);
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить характеристики');
    } finally {
      setSaving(false);
    }
  };

  const formatAttrDisplay = (item: ProductOperationalProfile['attributeValues'][number]) => {
    if (item.dataType === 'boolean') {
      return item.valueBoolean === true ? 'Да' : item.valueBoolean === false ? 'Нет' : 'н/д';
    }
    if (item.dataType === 'number') {
      if (item.valueNumber === null) return 'н/д';
      return item.unit ? `${item.valueNumber} ${item.unit}` : item.valueNumber;
    }
    if (item.valueText === null) return 'н/д';
    return item.unit ? `${item.valueText} ${item.unit}` : item.valueText;
  };

  return (
    <section className="space-y-2">
      <SectionTitle
        title="Типизированные характеристики ERP"
        meta={
          profile.attributeValues.length > 0
            ? `${profile.attributeValues.length} заполнено`
            : 'не заданы'
        }
        action={
          canWrite && !editing ? (
            <Button size="sm" variant="secondary" onClick={() => void openEditor()}>
              Редактировать характеристики
            </Button>
          ) : undefined
        }
      />

      {!editing ? (
        profile.attributeValues.length > 0 ? (
          <ListContainer>
            {profile.attributeValues.map((av) => (
              <KeyValueRow
                key={av.id}
                label={av.name}
                value={<span className="tabular-nums">{formatAttrDisplay(av)}</span>}
                meta={av.code}
              />
            ))}
          </ListContainer>
        ) : (
          <p className="py-1 text-[12px] text-[var(--text-muted)]">
            Типизированные характеристики для этого товара не заполнены.
          </p>
        )
      ) : (
        <SurfaceCard variant="subtle" padding="sm" className="space-y-3">
          {loadingDefs ? (
            <div className="h-16 rounded bg-[var(--bg-elevated)] animate-pulse" />
          ) : definitions.length === 0 ? (
            <div className="space-y-2">
              <p className="text-[12px] text-[var(--text-secondary)]">
                Для этой категории и в общих настройках ещё не создано ни одной характеристики. Добавьте нужные поля на вкладке «Характеристики».
              </p>
              <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>
                Закрыть
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSave} className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {definitions.map((def) => {
                  const val = draft[def.id] ?? '';
                  const label = `${def.name}${def.unit ? ` (${def.unit})` : ''}${def.isRequired ? ' *' : ''}`;
                  if (def.dataType === 'enum') {
                    return (
                      <FieldSelect
                        key={def.id}
                        size="sm"
                        label={label}
                        value={val}
                        onChange={(e) => setDraft((prev) => ({ ...prev, [def.id]: e.target.value }))}
                      >
                        <option value="">Не задано</option>
                        {(def.enumOptions ?? []).map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </FieldSelect>
                    );
                  }
                  if (def.dataType === 'boolean') {
                    return (
                      <FieldSelect
                        key={def.id}
                        size="sm"
                        label={label}
                        value={val}
                        onChange={(e) => setDraft((prev) => ({ ...prev, [def.id]: e.target.value }))}
                      >
                        <option value="">Не задано</option>
                        <option value="true">Да</option>
                        <option value="false">Нет</option>
                      </FieldSelect>
                    );
                  }
                  return (
                    <FieldInput
                      key={def.id}
                      size="sm"
                      type={def.dataType === 'number' ? 'text' : 'text'}
                      inputMode={def.dataType === 'number' ? 'decimal' : undefined}
                      label={label}
                      value={val}
                      onChange={(e) => setDraft((prev) => ({ ...prev, [def.id]: e.target.value }))}
                      placeholder={def.dataType === 'number' ? 'Число' : 'Значение'}
                    />
                  );
                })}
              </div>

              {error && <p className="text-[12px] text-[var(--status-error)]">{error}</p>}

              <div className="flex items-center justify-end gap-2">
                <Button size="sm" variant="secondary" type="button" onClick={() => setEditing(false)}>
                  Отмена
                </Button>
                <Button size="sm" variant="primary" type="submit" disabled={saving}>
                  <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  <span>{saving ? 'Сохранение...' : 'Сохранить характеристики'}</span>
                </Button>
              </div>
            </form>
          )}
        </SurfaceCard>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. Parent Template & Variants Manager                                      */
/* -------------------------------------------------------------------------- */

export function ProductVariantsSection({
  profile,
  canWrite,
  onOpenProduct,
  onVariantCreated,
}: {
  profile: ProductOperationalProfile;
  canWrite: boolean;
  onOpenProduct: (id: string) => void;
  onVariantCreated: () => Promise<void>;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [variantAxes, setVariantAxes] = useState<ProductAttributeItem[]>([]);
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [retailPrice, setRetailPrice] = useState(profile.retailPrice);
  const [axisValues, setAxisValues] = useState<Record<string, string>>({});
  const [customAxisKey, setCustomAxisKey] = useState('');
  const [customAxisVal, setCustomAxisVal] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!showCreate) return;
    void apiClient
      .getCatalogAttributes({
        categoryId: profile.category?.id ?? undefined,
        includeGlobal: true,
        onlyVariantAxes: true,
      })
      .then((res) => setVariantAxes(res.items))
      .catch(() => setVariantAxes([]));
  }, [showCreate, profile.category?.id]);

  const variantAttrsList = useMemo(() => {
    if (!profile.variantAttributes) return [];
    return Object.entries(profile.variantAttributes);
  }, [profile.variantAttributes]);

  if (profile.productKind === 'simple' && !profile.parentProduct && profile.variants.length === 0) {
    return null;
  }

  if (profile.productKind === 'variant') {
    return (
      <section className="space-y-2">
        <SectionTitle title="Принадлежность к родительскому товару" />
        <ListContainer>
          <KeyValueRow
            label="Родительский шаблон"
            value={
              profile.parentProduct ? (
                <button
                  type="button"
                  onClick={() => onOpenProduct(profile.parentProduct!.id)}
                  className="text-[var(--status-info)] hover:underline font-medium cursor-pointer"
                >
                  {profile.parentProduct.name}
                </button>
              ) : (
                'Не указан'
              )
            }
            meta={profile.parentProduct?.sku ? `SKU ${profile.parentProduct.sku}` : undefined}
          />
          {variantAttrsList.length > 0 && (
            <KeyValueRow
              label="Параметры модификации"
              value={variantAttrsList.map(([k, v]) => `${k}: ${v}`).join(' · ')}
            />
          )}
        </ListContainer>
      </section>
    );
  }

  const handleCreateVariant = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const mergedAxes: Record<string, string> = {};
    for (const [k, v] of Object.entries(axisValues)) {
      const trimmed = v.trim();
      if (trimmed) mergedAxes[k] = trimmed;
    }
    if (customAxisKey.trim() && customAxisVal.trim()) {
      mergedAxes[customAxisKey.trim().toLowerCase()] = customAxisVal.trim();
    }

    try {
      await apiClient.createProductVariant(profile.id, {
        name: name.trim(),
        sku: sku.trim() || null,
        primaryBarcode: barcode.trim() || null,
        retailPrice: retailPrice.trim() || profile.retailPrice,
        variantAttributes: Object.keys(mergedAxes).length > 0 ? mergedAxes : null,
      });
      setName('');
      setSku('');
      setBarcode('');
      setAxisValues({});
      setCustomAxisKey('');
      setCustomAxisVal('');
      setShowCreate(false);
      await onVariantCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать модификацию');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="space-y-2">
      <SectionTitle
        title="Модификации (варианты)"
        meta={`${profile.variants.length} шт. · родительская карточка не участвует в складских остатках`}
        icon={<Layers className="w-4 h-4 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />}
        action={
          canWrite && profile.productKind === 'parent_template' && !showCreate ? (
            <Button size="sm" variant="primary" onClick={() => setShowCreate(true)}>
              <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span>Добавить вариант</span>
            </Button>
          ) : undefined
        }
      />

      {showCreate && canWrite && (
        <SurfaceCard variant="subtle" padding="sm" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[var(--text-primary)]">
              Новая модификация (физический SKU)
            </span>
            <Button size="sm" variant="ghost" onClick={() => setShowCreate(false)}>
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </Button>
          </div>

          <form onSubmit={handleCreateVariant} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <FieldInput
                size="sm"
                label="Название варианта *"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                placeholder={`${profile.name} — 5.5 мм`}
              />
              <FieldInput
                size="sm"
                label="Розничная цена (₽)"
                value={retailPrice}
                onChange={(e) => setRetailPrice(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <FieldInput
                size="sm"
                label="Артикул (SKU)"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
              />
              <FieldInput
                size="sm"
                label="Основной штрихкод"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
              />
            </div>

            {variantAxes.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {variantAxes.map((axis) =>
                  axis.dataType === 'enum' && axis.enumOptions ? (
                    <FieldSelect
                      key={axis.id}
                      size="sm"
                      label={`Ось: ${axis.name}`}
                      value={axisValues[axis.code] ?? ''}
                      onChange={(e) =>
                        setAxisValues((prev) => ({ ...prev, [axis.code]: e.target.value }))
                      }
                    >
                      <option value="">Не задано</option>
                      {axis.enumOptions.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </FieldSelect>
                  ) : (
                    <FieldInput
                      key={axis.id}
                      size="sm"
                      label={`Ось: ${axis.name}`}
                      value={axisValues[axis.code] ?? ''}
                      onChange={(e) =>
                        setAxisValues((prev) => ({ ...prev, [axis.code]: e.target.value }))
                      }
                    />
                  ),
                )}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <FieldInput
                size="sm"
                label="Произвольная ось (код a-z, 0-9, _)"
                value={customAxisKey}
                onChange={(e) => setCustomAxisKey(e.target.value)}
                placeholder="color"
              />
              <FieldInput
                size="sm"
                label="Значение оси"
                value={customAxisVal}
                onChange={(e) => setCustomAxisVal(e.target.value)}
                placeholder="Чёрный"
              />
            </div>

            {error && <p className="text-[12px] text-[var(--status-error)]">{error}</p>}

            <div className="flex items-center justify-end gap-2">
              <Button size="sm" variant="secondary" type="button" onClick={() => setShowCreate(false)}>
                Отмена
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={submitting || !name.trim()}>
                <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                <span>{submitting ? 'Создание...' : 'Создать вариант'}</span>
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      <DataTable
        headers={
          <>
            <TableHeadCell>Вариант</TableHeadCell>
            <TableHeadCell>Атрибуты модификации</TableHeadCell>
            <TableHeadCell>SKU / Штрихкод</TableHeadCell>
            <TableHeadCell align="right">Розница</TableHeadCell>
            <TableHeadCell align="right">Статус</TableHeadCell>
          </>
        }
      >
        {profile.variants.length === 0 ? (
          <TableEmptyRow colSpan={5}>
            Модификации пока не добавлены. Добавьте первый физический SKU для этого шаблона.
          </TableEmptyRow>
        ) : (
          profile.variants.map((v) => (
            <TableRow key={v.id} className="cursor-pointer">
              <TableCell emphasis>
                <button
                  type="button"
                  onClick={() => onOpenProduct(v.id)}
                  className="text-left text-[var(--text-primary)] hover:underline cursor-pointer"
                >
                  {v.name}
                </button>
              </TableCell>
              <TableCell tone="secondary">
                {v.variantAttributes && Object.keys(v.variantAttributes).length > 0
                  ? Object.entries(v.variantAttributes)
                      .map(([k, val]) => `${k}: ${val}`)
                      .join(' · ')
                  : 'н/д'}
              </TableCell>
              <TableCell tabular tone="muted">
                {[v.sku ? `SKU ${v.sku}` : null, v.primaryBarcode].filter(Boolean).join(' · ') || 'н/д'}
              </TableCell>
              <TableCell align="right" tabular emphasis>
                {formatMoney(v.retailPrice)}
              </TableCell>
              <TableCell align="right">
                {v.isActive ? (
                  <StatusText tone="ok">Активен</StatusText>
                ) : (
                  <StatusText tone="warn">Архив</StatusText>
                )}
              </TableCell>
            </TableRow>
          ))
        )}
      </DataTable>
    </section>
  );
}
