import React, { useEffect, useState } from 'react';
import { Calculator, Plus, Search, Trash2, X } from 'lucide-react';
import type {
  ExpenseAllocationMethod,
  ExpenseAllocationPreviewDto,
  ExpenseCounterpartyType,
  PurchaseExpenseType,
  PurchaseOrderDetailDto,
  PurchaseReceiptDetailDto,
  WarehouseProductSearchItemDto,
  WarehouseRecordDto,
  WarehouseSupplierOptionDto,
} from '../../../../shared/index.ts';
import {
  Button,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  StatusText,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';

interface ReceiptLineDraft {
  key: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  purchaseOrderItemId: string | null;
  orderedQtySnapshot: string | null;
  qty: string;
  unitPrice: string;
  costSource: 'purchase_doc' | 'estimated' | 'unknown';
  manualAllocatedExtraCost: string;
  isExtraToOrder: boolean;
  note: string;
}

interface ExpenseLineDraft {
  key: string;
  expenseType: PurchaseExpenseType;
  description: string;
  amount: string;
  counterpartyType: ExpenseCounterpartyType;
  carrierName: string;
  includeInSupplierPayable: boolean;
}

interface PurchaseReceiptFormModalProps {
  mode: 'create' | 'edit';
  initial?: PurchaseReceiptDetailDto | null;
  fromOrder?: PurchaseOrderDetailDto | null;
  warehouses: WarehouseRecordDto[];
  suppliers: WarehouseSupplierOptionDto[];
  onClose: () => void;
  onSaved: (saved: PurchaseReceiptDetailDto) => void;
}

const EXPENSE_TYPE_LABELS: Record<PurchaseExpenseType, string> = {
  delivery: 'Доставка',
  transport: 'Транспорт / ТК',
  packaging: 'Упаковка / тара',
  customs: 'Таможня / сборы',
  other: 'Прочие расходы',
};

function fmtMoney(val: string | null | undefined): string {
  if (!val) return '—';
  const n = Number.parseFloat(val);
  if (!Number.isFinite(n)) return val;
  return `${n.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;
}

export function PurchaseReceiptFormModal({
  mode,
  initial,
  fromOrder,
  warehouses,
  suppliers,
  onClose,
  onSaved,
}: PurchaseReceiptFormModalProps) {
  const linkedOrderId = initial?.purchaseOrderId ?? fromOrder?.id ?? null;
  const linkedOrderNumber = initial?.purchaseOrderNumber ?? fromOrder?.orderNumber ?? null;

  const [supplierId, setSupplierId] = useState(
    initial?.supplierId ?? fromOrder?.supplierId ?? '',
  );
  const [warehouseId, setWarehouseId] = useState(
    initial?.warehouseId ?? fromOrder?.warehouseId ?? warehouses[0]?.id ?? '',
  );
  const [invoiceNumber, setInvoiceNumber] = useState(initial?.invoiceNumber ?? '');
  const [invoiceDate, setInvoiceDate] = useState(initial?.invoiceDate ?? '');
  const [discountAmount, setDiscountAmount] = useState(initial?.discountAmount ?? '0.00');
  const [allocationMethod, setAllocationMethod] = useState<ExpenseAllocationMethod>(
    initial?.expenseAllocationMethod ?? 'by_value',
  );
  const [note, setNote] = useState(initial?.note ?? '');

  const [lines, setLines] = useState<ReceiptLineDraft[]>(() => {
    if (initial) {
      return initial.items.map((item) => ({
        key: item.id,
        productId: item.productId,
        productName: item.productName,
        productSku: item.productSku,
        productUnit: item.productUnit,
        purchaseOrderItemId: item.purchaseOrderItemId,
        orderedQtySnapshot: item.orderedQtySnapshot,
        qty: item.qty,
        unitPrice: item.unitPrice ?? '',
        costSource: item.costSource,
        manualAllocatedExtraCost: item.allocatedExtraCost ?? '0.00',
        isExtraToOrder: item.isExtraToOrder,
        note: item.note ?? '',
      }));
    }
    if (fromOrder) {
      return fromOrder.items
        .filter((i) => Number.parseFloat(i.remainingQty) > 0)
        .map((i) => ({
          key: `po-${i.id}`,
          productId: i.productId,
          productName: i.productName,
          productSku: i.productSku,
          productUnit: i.productUnit,
          purchaseOrderItemId: i.id,
          orderedQtySnapshot: i.orderedQty,
          qty: i.remainingQty,
          unitPrice: i.unitPrice ?? '0.00',
          costSource: 'purchase_doc',
          manualAllocatedExtraCost: '0.00',
          isExtraToOrder: false,
          note: '',
        }));
    }
    return [];
  });

  const [expenses, setExpenses] = useState<ExpenseLineDraft[]>(() =>
    initial
      ? initial.expenses.map((e) => ({
          key: e.id,
          expenseType: e.expenseType,
          description: e.description ?? '',
          amount: e.amount,
          counterpartyType: e.counterpartyType,
          carrierName: e.carrierName ?? '',
          includeInSupplierPayable: e.includeInSupplierPayable,
        }))
      : [],
  );

  const [productQuery, setProductQuery] = useState('');
  const [productHits, setProductHits] = useState<WarehouseProductSearchItemDto[]>([]);
  const [searching, setSearching] = useState(false);

  const [preview, setPreview] = useState<ExpenseAllocationPreviewDto | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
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

  // Live exact BR-029 server-side allocation preview
  useEffect(() => {
    if (lines.length === 0) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    const validItems = lines.every(
      (l) => /^\d+(\.\d{1,3})?$/.test(l.qty.trim()) && Number.parseFloat(l.qty.trim()) > 0,
    );
    const validExpenses = expenses.every(
      (e) => /^\d+(\.\d{1,2})?$/.test(e.amount.trim()) && Number.parseFloat(e.amount.trim()) >= 0,
    );
    if (!validItems || !validExpenses) {
      setPreview(null);
      return;
    }

    const timer = window.setTimeout(async () => {
      try {
        const res = await apiClient.previewPurchaseExpenseAllocation({
          allocationMethod,
          discountAmount: discountAmount.trim() || '0.00',
          expenses: expenses.map((e) => ({
            expenseType: e.expenseType,
            description: e.description.trim() || null,
            amount: e.amount.trim() || '0.00',
            counterpartyType: e.counterpartyType,
            carrierName: e.carrierName.trim() || null,
            includeInSupplierPayable:
              e.counterpartyType === 'goods_supplier' ? e.includeInSupplierPayable : false,
          })),
          items: lines.map((l) => ({
            productId: l.productId,
            qty: l.qty.trim(),
            unitPrice: l.costSource === 'unknown' ? null : l.unitPrice.trim() || '0.00',
            manualAllocatedExtraCost:
              allocationMethod === 'manual' ? l.manualAllocatedExtraCost.trim() || '0.00' : null,
          })),
        });
        setPreview(res);
        setPreviewError(null);
      } catch (err) {
        setPreview(null);
        setPreviewError(err instanceof Error ? err.message : 'Ошибка расчёта распределения');
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [lines, expenses, allocationMethod, discountAmount]);

  const addProductLine = (prod: WarehouseProductSearchItemDto) => {
    setLines((prev) => [
      ...prev,
      {
        key: `${prod.id}-${Date.now()}`,
        productId: prod.id,
        productName: prod.name,
        productSku: prod.sku,
        productUnit: prod.unit,
        purchaseOrderItemId: null,
        orderedQtySnapshot: null,
        qty: '1',
        unitPrice: prod.purchasePrice ?? '0.00',
        costSource: 'purchase_doc',
        manualAllocatedExtraCost: '0.00',
        isExtraToOrder: Boolean(linkedOrderId),
        note: '',
      },
    ]);
    setProductQuery('');
    setProductHits([]);
  };

  const addExpenseLine = () => {
    setExpenses((prev) => [
      ...prev,
      {
        key: `exp-${Date.now()}-${Math.random()}`,
        expenseType: 'delivery',
        description: '',
        amount: '0.00',
        counterpartyType: 'separate_carrier',
        carrierName: '',
        includeInSupplierPayable: false,
      },
    ]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!warehouseId) {
      setError('Выберите склад приёмки.');
      return;
    }
    if (lines.length === 0) {
      setError('Добавьте хотя бы одну позицию в поступление.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        supplierId: supplierId || null,
        purchaseOrderId: linkedOrderId,
        warehouseId,
        invoiceNumber: invoiceNumber.trim() || null,
        invoiceDate: invoiceDate.trim() || null,
        discountAmount: discountAmount.trim() || '0.00',
        expenseAllocationMethod: allocationMethod,
        note: note.trim() || null,
        expenses: expenses.map((ex) => ({
          expenseType: ex.expenseType,
          description: ex.description.trim() || null,
          amount: ex.amount.trim() || '0.00',
          counterpartyType: ex.counterpartyType,
          carrierName: ex.counterpartyType !== 'goods_supplier' ? ex.carrierName.trim() || null : null,
          includeInSupplierPayable:
            ex.counterpartyType === 'goods_supplier' ? ex.includeInSupplierPayable : false,
        })),
        items: lines.map((l) => ({
          productId: l.productId,
          purchaseOrderItemId: l.purchaseOrderItemId,
          qty: l.qty.trim(),
          unitPrice: l.costSource === 'unknown' ? null : l.unitPrice.trim() || '0.00',
          costSource: l.costSource,
          manualAllocatedExtraCost:
            allocationMethod === 'manual' ? l.manualAllocatedExtraCost.trim() || '0.00' : null,
          isExtraToOrder: l.isExtraToOrder,
          note: l.note.trim() || null,
        })),
      };

      const saved =
        mode === 'create'
          ? await apiClient.createPurchaseReceipt(payload)
          : await apiClient.updatePurchaseReceipt(initial!.id, payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить поступление');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
    >
      <div className="w-full max-w-5xl max-h-[94vh] flex flex-col rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--divider)]">
          <div>
            <h2 id="receipt-modal-title" className="text-[15px] font-medium text-[var(--text-primary)]">
              {mode === 'create'
                ? linkedOrderNumber
                  ? `Новое поступление по заказу ${linkedOrderNumber}`
                  : 'Новое прямое поступление без заказа (BR-024)'
                : `Редактирование поступления ${initial?.receiptNumber ?? ''}`}
            </h2>
            {linkedOrderNumber && (
              <div className="text-[11px] text-[var(--text-muted)]">
                Связь с заказом {linkedOrderNumber} · Позиции вне заказа автоматически помечаются флагом
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover-subtle)] text-[var(--text-muted)] cursor-pointer"
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] px-3 py-2 text-[12px] text-[var(--status-error)]">
              {error}
            </div>
          )}

          {/* Header fields */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <FieldSelect
              label="Поставщик"
              value={supplierId}
              disabled={Boolean(linkedOrderId)}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              <option value="">Без поставщика</option>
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
              label="Номер накладной / УПД"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              placeholder="УПД-00142"
            />

            <FieldInput
              label="Дата накладной"
              type="date"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <FieldSelect
              label="Метод распределения доп. расходов (BR-029)"
              value={allocationMethod}
              onChange={(e) => setAllocationMethod(e.target.value as ExpenseAllocationMethod)}
            >
              <option value="by_value">Пропорционально стоимости товаров (по умолчанию)</option>
              <option value="by_quantity">Пропорционально количеству</option>
              <option value="manual">Ручное распределение (строгий контроль суммы)</option>
            </FieldSelect>

            <FieldInput
              label="Скидка по документу (₽)"
              value={discountAmount}
              onChange={(e) => setDiscountAmount(e.target.value)}
            />

            <FieldInput
              label="Примечание"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Комментарий кладовщика или закупщика"
            />
          </div>

          {/* Additional Expenses Section */}
          <div className="space-y-2.5 pt-3 border-t border-[var(--divider)]">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  Дополнительные расходы (доставка, логистика, упаковка)
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  Включаются в полную FIFO-себестоимость партий. Расходы отдельного перевозчика не увеличивают долг перед поставщиком товара.
                </div>
              </div>
              <Button type="button" size="sm" variant="secondary" onClick={addExpenseLine}>
                <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                Добавить расход
              </Button>
            </div>

            {expenses.length > 0 && (
              <div className="space-y-2">
                {expenses.map((exp) => (
                  <div
                    key={exp.key}
                    className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5"
                  >
                    <div className="md:col-span-2">
                      <FieldSelect
                        size="sm"
                        label="Вид расхода"
                        value={exp.expenseType}
                        onChange={(e) =>
                          setExpenses((prev) =>
                            prev.map((x) =>
                              x.key === exp.key
                                ? { ...x, expenseType: e.target.value as PurchaseExpenseType }
                                : x,
                            ),
                          )
                        }
                      >
                        {(Object.keys(EXPENSE_TYPE_LABELS) as PurchaseExpenseType[]).map((k) => (
                          <option key={k} value={k}>
                            {EXPENSE_TYPE_LABELS[k]}
                          </option>
                        ))}
                      </FieldSelect>
                    </div>
                    <div className="md:col-span-2">
                      <FieldInput
                        size="sm"
                        label="Сумма (₽)"
                        value={exp.amount}
                        onChange={(e) =>
                          setExpenses((prev) =>
                            prev.map((x) =>
                              x.key === exp.key ? { ...x, amount: e.target.value } : x,
                            ),
                          )
                        }
                      />
                    </div>
                    <div className="md:col-span-3">
                      <FieldSelect
                        size="sm"
                        label="Контрагент расхода"
                        value={exp.counterpartyType}
                        onChange={(e) => {
                          const nextType = e.target.value as ExpenseCounterpartyType;
                          setExpenses((prev) =>
                            prev.map((x) =>
                              x.key === exp.key
                                ? {
                                    ...x,
                                    counterpartyType: nextType,
                                    includeInSupplierPayable: nextType === 'goods_supplier',
                                  }
                                : x,
                            ),
                          );
                        }}
                      >
                        <option value="separate_carrier">Отдельный перевозчик / ТК</option>
                        <option value="goods_supplier">Поставщик товара (в счёте)</option>
                        <option value="other">Прочий контрагент</option>
                      </FieldSelect>
                    </div>
                    <div className="md:col-span-2">
                      <FieldInput
                        size="sm"
                        label={exp.counterpartyType === 'goods_supplier' ? 'Описание' : 'Перевозчик / ТК'}
                        value={
                          exp.counterpartyType === 'goods_supplier'
                            ? exp.description
                            : exp.carrierName
                        }
                        onChange={(e) =>
                          setExpenses((prev) =>
                            prev.map((x) =>
                              x.key === exp.key
                                ? exp.counterpartyType === 'goods_supplier'
                                  ? { ...x, description: e.target.value }
                                  : { ...x, carrierName: e.target.value }
                                : x,
                            ),
                          )
                        }
                        placeholder={
                          exp.counterpartyType === 'goods_supplier' ? 'Упаковка' : 'СДЭК / Деловые линии'
                        }
                      />
                    </div>
                    <div className="md:col-span-2">
                      <FieldInput
                        size="sm"
                        label="Комментарий"
                        value={exp.description}
                        onChange={(e) =>
                          setExpenses((prev) =>
                            prev.map((x) =>
                              x.key === exp.key ? { ...x, description: e.target.value } : x,
                            ),
                          )
                        }
                        placeholder="ТТН / детали"
                      />
                    </div>
                    <div className="md:col-span-1 flex justify-end pb-0.5">
                      <button
                        type="button"
                        onClick={() => setExpenses((prev) => prev.filter((x) => x.key !== exp.key))}
                        className="p-1.5 rounded hover:bg-[var(--accent-rose-bg)] text-[var(--text-muted)] hover:text-[var(--status-error)] cursor-pointer"
                        aria-label="Удалить расход"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Product Search */}
          <div className="space-y-2 pt-3 border-t border-[var(--divider)]">
            <div className="text-[12px] font-medium text-[var(--text-secondary)]">
              Добавить позицию в поступление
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
                <div className="absolute z-20 left-0 right-0 mt-1 max-h-56 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-lg divide-y divide-[var(--divider)]">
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

          {/* Lines Table with Live BR-029 Landed Cost Preview */}
          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-[var(--divider)] bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                  <th className="py-2 px-3 font-medium">Товар</th>
                  <th className="py-2 px-2 font-medium w-[92px]">Кол-во</th>
                  <th className="py-2 px-2 font-medium w-[112px]">Баз. цена (₽)</th>
                  {allocationMethod === 'manual' && (
                    <th className="py-2 px-2 font-medium w-[116px]">Доп. расход (₽)</th>
                  )}
                  <th className="py-2 px-2 font-medium text-right w-[105px]">Доля расх.</th>
                  <th className="py-2 px-2 font-medium text-right w-[115px]">FIFO за ед.</th>
                  <th className="py-2 px-2 w-[36px]" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--divider)]">
                {lines.length === 0 ? (
                  <tr>
                    <td
                      colSpan={allocationMethod === 'manual' ? 7 : 6}
                      className="py-6 text-center text-[var(--text-muted)]"
                    >
                      Добавьте товары в поступление.
                    </td>
                  </tr>
                ) : (
                  lines.map((line, idx) => {
                    const prevLine = preview?.lines[idx];
                    return (
                      <tr key={line.key}>
                        <td className="py-2 px-3">
                          <div className="font-medium text-[var(--text-primary)]">{line.productName}</div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
                            {line.productSku && <span>{line.productSku}</span>}
                            {line.orderedQtySnapshot && (
                              <span>Заказано: {line.orderedQtySnapshot}</span>
                            )}
                            {line.isExtraToOrder && (
                              <StatusText tone="warn">Вне заказа</StatusText>
                            )}
                          </div>
                        </td>
                        <td className="py-2 px-2">
                          <FieldInput
                            size="sm"
                            value={line.qty}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((x) =>
                                  x.key === line.key ? { ...x, qty: e.target.value } : x,
                                ),
                              )
                            }
                          />
                        </td>
                        <td className="py-2 px-2">
                          <FieldInput
                            size="sm"
                            value={line.unitPrice}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((x) =>
                                  x.key === line.key
                                    ? {
                                        ...x,
                                        unitPrice: e.target.value,
                                        costSource:
                                          e.target.value.trim() === '' ? 'unknown' : 'purchase_doc',
                                      }
                                    : x,
                                ),
                              )
                            }
                            placeholder="0.00"
                          />
                        </td>
                        {allocationMethod === 'manual' && (
                          <td className="py-2 px-2">
                            <FieldInput
                              size="sm"
                              value={line.manualAllocatedExtraCost}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((x) =>
                                    x.key === line.key
                                      ? { ...x, manualAllocatedExtraCost: e.target.value }
                                      : x,
                                  ),
                                )
                              }
                            />
                          </td>
                        )}
                        <td className="py-2 px-2 text-right tabular-nums text-[var(--text-secondary)]">
                          {prevLine ? (
                            <div>
                              <div>{fmtMoney(prevLine.allocatedExtraCost)}</div>
                              <div className="text-[10px] text-[var(--text-muted)]">
                                +{fmtMoney(prevLine.allocatedExtraUnitCost)}/ед.
                              </div>
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-2 px-2 text-right font-medium tabular-nums text-[var(--text-primary)]">
                          {prevLine ? fmtMoney(prevLine.landedUnitCost) : '—'}
                        </td>
                        <td className="py-2 px-2 text-right">
                          <button
                            type="button"
                            onClick={() => setLines((prev) => prev.filter((x) => x.key !== line.key))}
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

          {/* Exact BR-029 Live Breakdown */}
          {previewError && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-warn)]/30 bg-[var(--accent-amber-bg)] px-3 py-2 text-[12px] text-[var(--text-primary)]">
              Расчёт BR-029: {previewError}
            </div>
          )}

          {preview && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 grid grid-cols-2 md:grid-cols-5 gap-3 text-[12px]">
              <div>
                <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1">
                  <Calculator className="w-3 h-3" strokeWidth={ICON_STROKE} />
                  Товары (база)
                </div>
                <div className="font-medium tabular-nums mt-0.5">{fmtMoney(preview.subtotalAmount)}</div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">Доп. расходы (всего)</div>
                <div className="font-medium tabular-nums mt-0.5">{fmtMoney(preview.extraCostsAmount)}</div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">Полная FIFO-сумма</div>
                <div className="font-medium text-[var(--text-primary)] tabular-nums mt-0.5">
                  {fmtMoney(preview.totalAmount)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">К оплате поставщику</div>
                <div className="font-medium tabular-nums mt-0.5">
                  {fmtMoney(preview.supplierPayableAmount)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">Отдельному перевозчику</div>
                <div className="font-medium tabular-nums mt-0.5">
                  {fmtMoney(preview.separateCarrierExpensesAmount)}
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--divider)]">
            <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
              Отмена
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting
                ? 'Сохранение...'
                : mode === 'create'
                  ? 'Сохранить черновик поступления'
                  : 'Сохранить изменения'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
