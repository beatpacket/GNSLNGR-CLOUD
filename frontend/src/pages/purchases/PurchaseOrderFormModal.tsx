import React, { useEffect, useState } from 'react';
import { Plus, Search, Trash2, X } from 'lucide-react';
import type {
  PurchaseOrderDetailDto,
  WarehouseProductSearchItemDto,
  WarehouseRecordDto,
  WarehouseSupplierOptionDto,
} from '../../../../shared/index.ts';
import { Button, FieldInput, FieldSelect, ICON_STROKE } from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';

interface OrderLineDraft {
  key: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  orderedQty: string;
  unitPrice: string;
  supplierSku: string;
  note: string;
}

interface PurchaseOrderFormModalProps {
  mode: 'create' | 'edit';
  initial?: PurchaseOrderDetailDto | null;
  presetSupplierId?: string | null;
  warehouses: WarehouseRecordDto[];
  suppliers: WarehouseSupplierOptionDto[];
  onClose: () => void;
  onSaved: (saved: PurchaseOrderDetailDto) => void;
}

export function PurchaseOrderFormModal({
  mode,
  initial,
  presetSupplierId,
  warehouses,
  suppliers,
  onClose,
  onSaved,
}: PurchaseOrderFormModalProps) {
  const defaultWarehouseId = initial?.warehouseId ?? warehouses[0]?.id ?? '';
  const defaultSupplierId =
    initial?.supplierId ??
    presetSupplierId ??
    suppliers[0]?.id ??
    '';

  const [supplierId, setSupplierId] = useState(defaultSupplierId);
  const [warehouseId, setWarehouseId] = useState(defaultWarehouseId);
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState(
    initial?.expectedDeliveryAt ? initial.expectedDeliveryAt.slice(0, 10) : '',
  );
  const [comment, setComment] = useState(initial?.comment ?? '');
  const [lines, setLines] = useState<OrderLineDraft[]>(() =>
    initial
      ? initial.items.map((item) => ({
          key: item.id,
          productId: item.productId,
          productName: item.productName,
          productSku: item.productSku,
          productUnit: item.productUnit,
          orderedQty: item.orderedQty,
          unitPrice: item.unitPrice ?? '0.00',
          supplierSku: item.supplierSku ?? '',
          note: item.note ?? '',
        }))
      : [],
  );

  const [productQuery, setProductQuery] = useState('');
  const [productHits, setProductHits] = useState<WarehouseProductSearchItemDto[]>([]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!warehouseId || productQuery.trim().length < 2) {
      setProductHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiClient.searchWarehouseProducts({
          warehouseId,
          q: productQuery.trim(),
          limit: 12,
        });
        setProductHits(res.items);
      } catch {
        setProductHits([]);
      } finally {
        setSearching(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [warehouseId, productQuery]);

  const addProductLine = (prod: WarehouseProductSearchItemDto) => {
    setLines((prev) => {
      const existing = prev.find((l) => l.productId === prod.id);
      if (existing) {
        return prev.map((l) =>
          l.productId === prod.id
            ? {
                ...l,
                orderedQty: String((Number.parseFloat(l.orderedQty) || 0) + 1),
              }
            : l,
        );
      }
      return [
        ...prev,
        {
          key: `${prod.id}-${Date.now()}`,
          productId: prod.id,
          productName: prod.name,
          productSku: prod.sku,
          productUnit: prod.unit,
          orderedQty: '1',
          unitPrice: prod.purchasePrice ?? '0.00',
          supplierSku: '',
          note: '',
        },
      ];
    });
    setProductQuery('');
    setProductHits([]);
  };

  const updateLine = (key: string, patch: Partial<OrderLineDraft>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const removeLine = (key: string) => {
    setLines((prev) => prev.filter((l) => l.key !== key));
  };

  const estimatedTotal = lines.reduce((sum, l) => {
    const q = Number.parseFloat(l.orderedQty);
    const p = Number.parseFloat(l.unitPrice);
    if (!Number.isFinite(q) || !Number.isFinite(p)) return sum;
    return sum + q * p;
  }, 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!supplierId) {
      setError('Выберите поставщика.');
      return;
    }
    if (!warehouseId) {
      setError('Выберите склад приёмки.');
      return;
    }
    if (lines.length === 0) {
      setError('Добавьте хотя бы одну позицию в заказ.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        supplierId,
        warehouseId,
        expectedDeliveryAt: expectedDeliveryDate ? `${expectedDeliveryDate}T12:00:00.000Z` : null,
        comment: comment.trim() || null,
        items: lines.map((l) => ({
          productId: l.productId,
          orderedQty: l.orderedQty.trim(),
          unitPrice: l.unitPrice.trim() || '0.00',
          supplierSku: l.supplierSku.trim() || null,
          note: l.note.trim() || null,
        })),
      };

      const saved =
        mode === 'create'
          ? await apiClient.createPurchaseOrder(payload)
          : await apiClient.updatePurchaseOrder(initial!.id, payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить заказ поставщику');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="po-modal-title"
    >
      <div className="w-full max-w-4xl max-h-[92vh] flex flex-col rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--divider)]">
          <h2 id="po-modal-title" className="text-[15px] font-medium text-[var(--text-primary)]">
            {mode === 'create'
              ? 'Новый заказ поставщику (черновик)'
              : `Редактирование заказа ${initial?.orderNumber ?? ''}`}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover-subtle)] text-[var(--text-muted)] cursor-pointer"
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] px-3 py-2 text-[12px] text-[var(--status-error)]">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <FieldSelect
              label="Поставщик *"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              <option value="">Выберите поставщика...</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </FieldSelect>

            <FieldSelect
              label="Склад приёмки *"
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </FieldSelect>

            <FieldInput
              label="Ожидаемая дата поставки"
              type="date"
              value={expectedDeliveryDate}
              onChange={(e) => setExpectedDeliveryDate(e.target.value)}
            />
          </div>

          <FieldInput
            label="Комментарий к заказу"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Номер счёта, условия доставки, пометка для склада..."
          />

          {/* Product Search Picker */}
          <div className="space-y-2 pt-2 border-t border-[var(--divider)]">
            <div className="text-[12px] font-medium text-[var(--text-secondary)]">
              Добавить товар в заказ
            </div>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                size="sm"
                className="pl-8"
                value={productQuery}
                onChange={(e) => setProductQuery(e.target.value)}
                placeholder="Поиск товара по названию, артикулу или штрихкоду (от 2 символов)..."
              />
              {(searching || productHits.length > 0) && (
                <div className="absolute z-20 left-0 right-0 mt-1 max-h-60 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-lg divide-y divide-[var(--divider)]">
                  {searching ? (
                    <div className="px-3 py-2 text-[12px] text-[var(--text-muted)]">Поиск...</div>
                  ) : (
                    productHits.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addProductLine(p)}
                        className="w-full text-left px-3 py-2 hover:bg-[var(--bg-hover-subtle)] flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-[13px] text-[var(--text-primary)] truncate">
                            {p.name}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {p.sku ? `Арт. ${p.sku} · ` : ''}
                            Остаток: {p.currentPhysicalQty ?? '0'} {p.unit}
                            {p.purchasePrice ? ` · Посл. закуп: ${p.purchasePrice} ₽` : ''}
                          </div>
                        </div>
                        <Plus className="w-4 h-4 text-[var(--text-muted)] shrink-0" strokeWidth={ICON_STROKE} />
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Order Lines Table */}
          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-[var(--divider)] bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                  <th className="py-2 px-3 font-medium">Товар</th>
                  <th className="py-2 px-2 font-medium w-[110px]">Кол-во</th>
                  <th className="py-2 px-2 font-medium w-[130px]">Цена за ед. (₽)</th>
                  <th className="py-2 px-2 font-medium w-[120px]">Арт. поставщ.</th>
                  <th className="py-2 px-2 font-medium text-right w-[110px]">Сумма</th>
                  <th className="py-2 px-2 w-[36px]" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--divider)]">
                {lines.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-[var(--text-muted)]">
                      Воспользуйтесь поиском выше, чтобы добавить позиции в заказ.
                    </td>
                  </tr>
                ) : (
                  lines.map((line) => {
                    const lineSum =
                      (Number.parseFloat(line.orderedQty) || 0) *
                      (Number.parseFloat(line.unitPrice) || 0);
                    return (
                      <tr key={line.key}>
                        <td className="py-2 px-3">
                          <div className="font-medium text-[var(--text-primary)]">{line.productName}</div>
                          {line.productSku && (
                            <div className="text-[11px] text-[var(--text-muted)]">{line.productSku}</div>
                          )}
                        </td>
                        <td className="py-2 px-2">
                          <FieldInput
                            size="sm"
                            value={line.orderedQty}
                            onChange={(e) => updateLine(line.key, { orderedQty: e.target.value })}
                          />
                        </td>
                        <td className="py-2 px-2">
                          <FieldInput
                            size="sm"
                            value={line.unitPrice}
                            onChange={(e) => updateLine(line.key, { unitPrice: e.target.value })}
                          />
                        </td>
                        <td className="py-2 px-2">
                          <FieldInput
                            size="sm"
                            value={line.supplierSku}
                            onChange={(e) => updateLine(line.key, { supplierSku: e.target.value })}
                            placeholder="Необяз."
                          />
                        </td>
                        <td className="py-2 px-2 text-right font-medium tabular-nums">
                          {lineSum.toLocaleString('ru-RU', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}{' '}
                          ₽
                        </td>
                        <td className="py-2 px-2 text-right">
                          <button
                            type="button"
                            onClick={() => removeLine(line.key)}
                            className="p-1 rounded hover:bg-[var(--accent-rose-bg)] text-[var(--text-muted)] hover:text-[var(--status-error)] cursor-pointer"
                            aria-label="Удалить строку"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--divider)]">
            <div className="text-[13px] text-[var(--text-secondary)]">
              Позиций: <span className="font-medium text-[var(--text-primary)] tabular-nums">{lines.length}</span> · Итого по заказу:{' '}
              <span className="font-medium text-[var(--text-primary)] tabular-nums">
                {estimatedTotal.toLocaleString('ru-RU', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}{' '}
                ₽
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
                Отмена
              </Button>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting
                  ? 'Сохранение...'
                  : mode === 'create'
                    ? 'Создать заказ'
                    : 'Сохранить черновик'}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
