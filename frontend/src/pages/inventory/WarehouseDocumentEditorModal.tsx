import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Plus, Search, Trash2, Warehouse, X } from 'lucide-react';
import type {
  NegativeStockShortageItemDto,
  OperationalAdjustmentKind,
  WarehouseDocumentDetailDto,
  WarehouseOperationKind,
  WarehouseProductSearchItemDto,
  WarehouseRecordDto,
  WarehouseSupplierOptionDto,
} from '../../../../shared/index.ts';
import { useAuth } from '../../app/AuthContext.tsx';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  StatusText,
  SurfaceCard,
  TableCell,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import {
  extractNegativeStockShortages,
  formatWhMoney,
  formatWhQty,
  formatWhSignedQty,
  formatWhUnit,
  makeClientIdempotencyKey,
  operationKindLabel,
} from './warehouse-ui-helpers.ts';

interface EditorLine {
  productId: string;
  productName: string;
  sku: string | null;
  unit: string;
  currentLedgerQty: string | null;
  isStockUnknown: boolean;
  qty: string;
  unitPrice: string;
  unknownCost: boolean;
  allocatedExtraCost: string;
  countedQty: string;
  note: string;
}

interface WarehouseDocumentEditorModalProps {
  operationKind: WarehouseOperationKind;
  existingDraft?: WarehouseDocumentDetailDto | null;
  warehouses: WarehouseRecordDto[];
  onWarehousesUpdated: (next: WarehouseRecordDto[]) => void;
  onClose: () => void;
  onSaved: (doc: WarehouseDocumentDetailDto) => void;
}

export function WarehouseDocumentEditorModal({
  operationKind,
  existingDraft = null,
  warehouses,
  onWarehousesUpdated,
  onClose,
  onSaved,
}: WarehouseDocumentEditorModalProps) {
  const { hasPermission } = useAuth();
  const defaultWh = warehouses.find((w) => w.isDefault) ?? warehouses[0];
  const secondWh = warehouses.find((w) => w.id !== defaultWh?.id) ?? null;

  const canPost =
    operationKind === 'receipt' ? hasPermission('purchases.post') : hasPermission('inventory.post');
  const canCreateWarehouse = hasPermission('inventory.write');

  // Header state
  const [warehouseId, setWarehouseId] = useState(
    existingDraft?.warehouseId ?? defaultWh?.id ?? '',
  );
  const [toWarehouseId, setToWarehouseId] = useState(
    existingDraft?.toWarehouseId ?? secondWh?.id ?? '',
  );
  const [supplierId, setSupplierId] = useState(existingDraft?.supplierId ?? '');
  const [adjustmentKind, setAdjustmentKind] = useState<OperationalAdjustmentKind>(() => {
    if (existingDraft?.adjustmentKind === 'write_off') return 'write_off';
    if (existingDraft?.adjustmentKind === 'surplus') return 'surplus';
    if (existingDraft?.adjustmentKind === 'correction') return 'correction';
    return operationKind === 'write_off' ? 'write_off' : 'correction';
  });
  const [externalReference, setExternalReference] = useState(
    existingDraft?.externalReference ?? '',
  );
  const [extraCostsAmount, setExtraCostsAmount] = useState(
    existingDraft?.extraCostsAmount ?? '0.00',
  );
  const [reason, setReason] = useState(existingDraft?.reason ?? '');
  const [note, setNote] = useState(existingDraft?.note ?? '');

  // Lines state
  const [lines, setLines] = useState<EditorLine[]>(() => {
    if (!existingDraft) return [];
    return existingDraft.items.map((item) => {
      let qtyVal = item.qty ?? '1';
      if (existingDraft.docType === 'stock_adjustment' && item.qtyDelta !== null) {
        qtyVal =
          existingDraft.adjustmentKind === 'write_off'
            ? String(Math.abs(Number(item.qtyDelta)))
            : item.qtyDelta;
      }
      return {
        productId: item.productId,
        productName: item.productName,
        sku: item.sku,
        unit: item.unit,
        currentLedgerQty: item.expectedQty ?? item.currentLedgerQty,
        isStockUnknown: item.expectedIsUnknown || item.currentStockUnknown,
        qty: qtyVal,
        unitPrice: item.unitCost ?? '',
        unknownCost: item.costSource === 'unknown' || item.unitCost === null,
        allocatedExtraCost: item.allocatedExtraCost ?? '0.00',
        countedQty: item.countedQty ?? '',
        note: item.note ?? '',
      };
    });
  });

  // Suppliers list for receipts
  const [suppliers, setSuppliers] = useState<WarehouseSupplierOptionDto[]>([]);
  useEffect(() => {
    if (operationKind !== 'receipt') return;
    apiClient
      .getWarehouseSuppliers()
      .then((res) => setSuppliers(res.items))
      .catch(() => setSuppliers([]));
  }, [operationKind]);

  // Inline create warehouse mini-form (especially useful for Transfers!)
  const [showNewWhForm, setShowNewWhForm] = useState(false);
  const [newWhCode, setNewWhCode] = useState('');
  const [newWhName, setNewWhName] = useState('');
  const [newWhAddress, setNewWhAddress] = useState('');
  const [creatingWh, setCreatingWh] = useState(false);

  // Product search
  const [productQuery, setProductQuery] = useState('');
  const [productResults, setProductResults] = useState<WarehouseProductSearchItemDto[]>([]);
  const [searchingProducts, setSearchingProducts] = useState(false);

  // Inventory count populate options
  const [popIncludeZero, setPopIncludeZero] = useState(false);
  const [popIncludeUnknown, setPopIncludeUnknown] = useState(true);
  const [populating, setPopulating] = useState(false);

  // Save/Post state & BR-022 shortage confirmation
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingPostDoc, setPendingPostDoc] = useState<WarehouseDocumentDetailDto | null>(null);
  const [br022Shortages, setBr022Shortages] = useState<NegativeStockShortageItemDto[] | null>(null);
  const [br022Confirmed, setBr022Confirmed] = useState(false);

  const [draftId, setDraftId] = useState<string | null>(existingDraft?.id ?? null);
  const createIdempotencyKey = useMemo(
    () => makeClientIdempotencyKey(`create-${operationKind}`),
    [operationKind],
  );

  const searchProducts = useCallback(
    async (q: string) => {
      if (!warehouseId) return;
      setSearchingProducts(true);
      try {
        const res = await apiClient.searchWarehouseProducts({
          warehouseId,
          q: q.trim() || undefined,
          limit: 15,
        });
        setProductResults(res.items);
      } catch {
        setProductResults([]);
      } finally {
        setSearchingProducts(false);
      }
    },
    [warehouseId],
  );

  useEffect(() => {
    const t = window.setTimeout(() => {
      if (productQuery.trim().length >= 1) {
        void searchProducts(productQuery);
      } else {
        setProductResults([]);
      }
    }, 240);
    return () => window.clearTimeout(t);
  }, [productQuery, searchProducts]);

  const handleAddProduct = (p: WarehouseProductSearchItemDto) => {
    if (lines.some((l) => l.productId === p.id)) {
      setError(`Товар «${p.name}» уже добавлен в документ.`);
      return;
    }
    setError(null);
    setLines((prev) => [
      ...prev,
      {
        productId: p.id,
        productName: p.name,
        sku: p.sku,
        unit: p.unit,
        currentLedgerQty: p.currentLedgerQty,
        isStockUnknown: p.isStockUnknown,
        qty: operationKind === 'adjustment' && adjustmentKind === 'correction' ? '1' : '1',
        unitPrice: p.purchasePrice ?? '',
        unknownCost: operationKind === 'receipt' ? !p.purchasePrice : true,
        allocatedExtraCost: '0.00',
        countedQty: '',
        note: '',
      },
    ]);
    setProductQuery('');
    setProductResults([]);
  };

  const handleRemoveLine = (productId: string) => {
    setLines((prev) => prev.filter((l) => l.productId !== productId));
  };

  const updateLine = (productId: string, patch: Partial<EditorLine>) => {
    setLines((prev) => prev.map((l) => (l.productId === productId ? { ...l, ...patch } : l)));
  };

  const handleCreateWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingWh(true);
    setError(null);
    try {
      const created = await apiClient.createWarehouse({
        code: newWhCode.trim(),
        name: newWhName.trim(),
        address: newWhAddress.trim() || null,
      });
      const updatedList = [...warehouses, created];
      onWarehousesUpdated(updatedList);
      if (operationKind === 'transfer') {
        setToWarehouseId(created.id);
      } else {
        setWarehouseId(created.id);
      }
      setShowNewWhForm(false);
      setNewWhCode('');
      setNewWhName('');
      setNewWhAddress('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать склад');
    } finally {
      setCreatingWh(false);
    }
  };

  const persistDraft = async (): Promise<WarehouseDocumentDetailDto> => {
    if (!warehouseId) {
      throw new Error('Выберите склад.');
    }

    if (operationKind === 'receipt') {
      if (lines.length === 0) throw new Error('Добавьте хотя бы одну позицию в приёмку.');
      const items = lines.map((l) => ({
        productId: l.productId,
        qty: l.qty.trim(),
        unitPrice: l.unknownCost ? null : l.unitPrice.trim(),
        allocatedExtraCost: l.allocatedExtraCost.trim() || '0.00',
        costSource: (l.unknownCost ? 'unknown' : 'purchase_doc') as 'unknown' | 'purchase_doc',
        note: l.note.trim() || null,
      }));
      const base = {
        warehouseId,
        supplierId: supplierId || null,
        currency: 'RUB',
        extraCostsAmount: extraCostsAmount.trim() || '0.00',
        reason: reason.trim() || null,
        externalReference: externalReference.trim() || null,
        note: note.trim() || null,
        items,
      };
      return draftId
        ? apiClient.updateWarehouseReceipt(draftId, base)
        : apiClient.createWarehouseReceipt({ ...base, idempotencyKey: createIdempotencyKey });
    }

    if (operationKind === 'write_off' || operationKind === 'adjustment') {
      if (lines.length === 0) throw new Error('Добавьте хотя бы одну позицию.');
      if (reason.trim().length < 2) throw new Error('Укажите причину операции.');
      const items = lines.map((l) => {
        const rawNum = Number(l.qty.trim().replace(',', '.'));
        if (!Number.isFinite(rawNum) || rawNum === 0) {
          throw new Error(`Некорректное количество для товара «${l.productName}».`);
        }
        const signedDelta =
          adjustmentKind === 'write_off'
            ? -Math.abs(rawNum)
            : adjustmentKind === 'surplus'
              ? Math.abs(rawNum)
              : rawNum;
        const hasPositiveCost = signedDelta > 0 && !l.unknownCost && l.unitPrice.trim() !== '';
        return {
          productId: l.productId,
          qtyDelta: String(signedDelta),
          unitCost: hasPositiveCost ? l.unitPrice.trim() : null,
          costSource: signedDelta > 0 ? ((hasPositiveCost ? 'estimated' : 'unknown') as 'estimated' | 'unknown') : undefined,
          note: l.note.trim() || null,
        };
      });
      const base = {
        warehouseId,
        adjustmentKind,
        reason: reason.trim(),
        note: note.trim() || null,
        items,
      };
      return draftId
        ? apiClient.updateWarehouseAdjustment(draftId, base)
        : apiClient.createWarehouseAdjustment({ ...base, idempotencyKey: createIdempotencyKey });
    }

    if (operationKind === 'transfer') {
      if (!toWarehouseId) throw new Error('Выберите склад-получатель.');
      if (warehouseId === toWarehouseId) {
        throw new Error('Склад-отправитель и склад-получатель должны различаться.');
      }
      if (lines.length === 0) throw new Error('Добавьте хотя бы одну позицию для перемещения.');
      const items = lines.map((l) => ({
        productId: l.productId,
        qty: l.qty.trim(),
        note: l.note.trim() || null,
      }));
      const base = {
        fromWarehouseId: warehouseId,
        toWarehouseId,
        reason: reason.trim() || null,
        note: note.trim() || null,
        items,
      };
      return draftId
        ? apiClient.updateWarehouseTransfer(draftId, base)
        : apiClient.createWarehouseTransfer({ ...base, idempotencyKey: createIdempotencyKey });
    }

    // Inventory count
    const items = lines.map((l) => {
      const hasCount = l.countedQty.trim() !== '';
      const hasCost = !l.unknownCost && l.unitPrice.trim() !== '';
      return {
        productId: l.productId,
        countedQty: hasCount ? l.countedQty.trim() : null,
        unitCost: hasCost ? l.unitPrice.trim() : null,
        costSource: hasCost ? ('estimated' as const) : undefined,
        note: l.note.trim() || null,
      };
    });
    const base = {
      warehouseId,
      reason: reason.trim() || null,
      note: note.trim() || null,
      items,
    };
    return draftId
      ? apiClient.updateWarehouseInventoryCount(draftId, base)
      : apiClient.createWarehouseInventoryCount({ ...base, idempotencyKey: createIdempotencyKey });
  };

  const handlePopulateInventoryCount = async () => {
    if (operationKind !== 'inventory_count') return;
    setPopulating(true);
    setError(null);
    try {
      const saved = await persistDraft();
      setDraftId(saved.id);
      const pop = await apiClient.populateWarehouseInventoryCount(saved.id, {
        includeZeroStock: popIncludeZero,
        includeUnknownStock: popIncludeUnknown,
        limit: 150,
      });
      setLines(
        pop.document.items.map((item) => ({
          productId: item.productId,
          productName: item.productName,
          sku: item.sku,
          unit: item.unit,
          currentLedgerQty: item.expectedQty,
          isStockUnknown: item.expectedIsUnknown,
          qty: '0',
          unitPrice: item.unitCost ?? '',
          unknownCost: item.unitCost === null,
          allocatedExtraCost: '0.00',
          countedQty: item.countedQty ?? '',
          note: item.note ?? '',
        })),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось заполнить ведомость остатками');
    } finally {
      setPopulating(false);
    }
  };

  const handleSave = async (andPost: boolean, confirmNegativeStock = false) => {
    setBusy(true);
    setError(null);
    try {
      let doc = pendingPostDoc;
      if (!doc || !confirmNegativeStock) {
        doc = await persistDraft();
        setDraftId(doc.id);
      }

      if (!andPost) {
        onSaved(doc);
        return;
      }

      try {
        const posted = await apiClient.postWarehouseDocument(doc.docType, doc.id, {
          confirmNegativeStock,
          idempotencyKey: makeClientIdempotencyKey(`post-${doc.id.slice(0, 8)}`),
        });
        onSaved(posted.document);
      } catch (postErr) {
        const shortages = extractNegativeStockShortages(postErr);
        if (shortages && shortages.length > 0) {
          setPendingPostDoc(doc);
          setBr022Shortages(shortages);
          setBr022Confirmed(false);
          return;
        }
        setError(
          `Черновик ${doc.documentNumber} сохранён, но проведение отклонено: ${
            postErr instanceof Error ? postErr.message : 'ошибка проведения'
          }`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить документ');
    } finally {
      setBusy(false);
    }
  };

  const receiptTotalEstimate = useMemo(() => {
    if (operationKind !== 'receipt') return null;
    let sum = 0;
    let hasUnknown = false;
    for (const l of lines) {
      if (l.unknownCost || !l.unitPrice.trim()) {
        hasUnknown = true;
      } else {
        const q = Number(l.qty.replace(',', '.'));
        const p = Number(l.unitPrice.replace(',', '.'));
        if (Number.isFinite(q) && Number.isFinite(p)) sum += q * p;
      }
    }
    const extra = Number(extraCostsAmount.replace(',', '.'));
    if (Number.isFinite(extra)) sum += extra;
    return { sum: sum.toFixed(2), hasUnknown };
  }, [operationKind, lines, extraCostsAmount]);

  const modalTitle = existingDraft
    ? `Редактирование черновика № ${existingDraft.documentNumber}`
    : `Новый документ: ${operationKindLabel(operationKind)}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
    >
      <SurfaceCard
        variant="elevated"
        className="w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl p-0"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--divider)]">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">{modalTitle}</h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              {operationKind === 'receipt'
                ? 'Укажите закупочные цены или явно отметьте «Себестоимость неизвестна» — нулевая цена не подставляется автоматически.'
                : operationKind === 'inventory_count'
                  ? 'Позиции со статусом stock_unknown требуют явного ввода фактического количества (не обнуляются автоматически).'
                  : operationKind === 'transfer'
                    ? 'Перемещение переносит партии FIFO с сохранением исходной себестоимости между складами.'
                    : 'После проведения формируются неизменяемые движения в Stock Ledger и расчёт FIFO.'}
            </p>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Закрыть">
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </Button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Header fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <FieldSelect
              id="wh-ed-warehouse"
              label={operationKind === 'transfer' ? 'Склад-отправитель' : 'Склад'}
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.code})
                </option>
              ))}
            </FieldSelect>

            {operationKind === 'transfer' && (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="wh-ed-to-wh" className="text-[12px] text-[var(--text-secondary)]">
                    Склад-получатель
                  </label>
                  {canCreateWarehouse && (
                    <button
                      type="button"
                      onClick={() => setShowNewWhForm((prev) => !prev)}
                      className="text-[11px] text-[var(--accent-blue-text)] hover:underline cursor-pointer inline-flex items-center gap-1"
                    >
                      <Warehouse className="w-3 h-3" strokeWidth={ICON_STROKE} />
                      Новый склад
                    </button>
                  )}
                </div>
                <FieldSelect
                  id="wh-ed-to-wh"
                  value={toWarehouseId}
                  onChange={(e) => setToWarehouseId(e.target.value)}
                >
                  <option value="">Выберите склад-получатель...</option>
                  {warehouses
                    .filter((w) => w.id !== warehouseId)
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.code})
                      </option>
                    ))}
                </FieldSelect>
              </div>
            )}

            {operationKind === 'receipt' && (
              <FieldSelect
                id="wh-ed-supplier"
                label="Поставщик"
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
              >
                <option value="">Без поставщика</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.inn ? ` (ИНН ${s.inn})` : ''}
                  </option>
                ))}
              </FieldSelect>
            )}

            {(operationKind === 'write_off' || operationKind === 'adjustment') && (
              <FieldSelect
                id="wh-ed-adj-kind"
                label="Вид операции"
                value={adjustmentKind}
                onChange={(e) => setAdjustmentKind(e.target.value as OperationalAdjustmentKind)}
              >
                <option value="write_off">Списание (уменьшение остатка)</option>
                <option value="surplus">Оприходование (излишек +)</option>
                <option value="correction">Корректировка (+ / −)</option>
              </FieldSelect>
            )}

            {operationKind === 'receipt' && (
              <FieldInput
                id="wh-ed-ext-ref"
                label="Номер накладной поставщика"
                placeholder="Напр. УПД-4821"
                value={externalReference}
                onChange={(e) => setExternalReference(e.target.value)}
              />
            )}

            {operationKind === 'receipt' && (
              <FieldInput
                id="wh-ed-extra"
                label="Доп. расходы (доставка и т.п.), ₽"
                value={extraCostsAmount}
                onChange={(e) => setExtraCostsAmount(e.target.value)}
              />
            )}

            <FieldInput
              id="wh-ed-reason"
              label={
                operationKind === 'write_off' || operationKind === 'adjustment'
                  ? 'Причина операции (обязательно)'
                  : 'Основание / причина'
              }
              placeholder={
                operationKind === 'write_off'
                  ? 'Напр. Брак при приёмке, бой, порча'
                  : 'Комментарий к основанию'
              }
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />

            <FieldInput
              id="wh-ed-note"
              label="Примечание"
              placeholder="Дополнительные детали..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>

          {/* Inline Create Warehouse Sub-panel */}
          {showNewWhForm && (
            <SurfaceCard padding="sm" variant="subtle" className="space-y-2.5 border border-[var(--border-subtle)]">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium text-[var(--text-primary)]">
                  Создать новый склад ERP
                </span>
                <button
                  type="button"
                  onClick={() => setShowNewWhForm(false)}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Скрыть
                </button>
              </div>
              <form onSubmit={handleCreateWarehouse} className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                <FieldInput
                  size="sm"
                  label="Код (латиница)"
                  placeholder="WH_MSK_02"
                  value={newWhCode}
                  onChange={(e) => setNewWhCode(e.target.value)}
                  required
                />
                <FieldInput
                  size="sm"
                  label="Название"
                  placeholder="Склад шоурум"
                  value={newWhName}
                  onChange={(e) => setNewWhName(e.target.value)}
                  required
                />
                <FieldInput
                  size="sm"
                  label="Адрес (опционально)"
                  placeholder="ул. ..."
                  value={newWhAddress}
                  onChange={(e) => setNewWhAddress(e.target.value)}
                />
                <Button type="submit" size="sm" variant="primary" disabled={creatingWh}>
                  {creatingWh ? 'Создание...' : 'Создать склад'}
                </Button>
              </form>
            </SurfaceCard>
          )}

          {/* Inventory Count Populate Strip */}
          {operationKind === 'inventory_count' && (
            <SurfaceCard padding="sm" variant="subtle">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-4 text-[12px] text-[var(--text-secondary)]">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={popIncludeUnknown}
                      onChange={(e) => setPopIncludeUnknown(e.target.checked)}
                    />
                    Включать неизвестные (stock_unknown)
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={popIncludeZero}
                      onChange={(e) => setPopIncludeZero(e.target.checked)}
                    />
                    Включать нулевые остатки
                  </label>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handlePopulateInventoryCount}
                  disabled={populating || busy}
                >
                  {populating ? 'Заполнение...' : 'Заполнить остатками склада'}
                </Button>
              </div>
            </SurfaceCard>
          )}

          {/* Product Search Picker */}
          <div className="space-y-1.5">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                aria-label="Добавить товар по названию, артикулу или штрихкоду"
                placeholder="Найти и добавить товар по названию, артикулу или штрихкоду (шаблоны parent_template исключены)..."
                value={productQuery}
                onChange={(e) => setProductQuery(e.target.value)}
                className="pl-8 pr-8"
              />
              {productQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setProductQuery('');
                    setProductResults([]);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                </button>
              )}
            </div>

            {searchingProducts && (
              <div className="text-[12px] text-[var(--text-muted)] px-1">Поиск товаров...</div>
            )}

            {productResults.length > 0 && (
              <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] max-h-48 overflow-y-auto divide-y divide-[var(--divider)]">
                {productResults.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleAddProduct(p)}
                    className="w-full px-3 py-2 text-left flex items-center justify-between gap-3 hover:bg-[var(--bg-hover-subtle)] cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                        {p.name}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                        {[
                          p.sku ? `арт. ${p.sku}` : null,
                          p.barcode ? `ШК ${p.barcode}` : null,
                          p.costVisible && p.purchasePrice ? `зак. ${formatWhMoney(p.purchasePrice)}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-[12px] tabular-nums">
                      {p.isStockUnknown ? (
                        <StatusText tone="warn">неизвестно</StatusText>
                      ) : (
                        <span className="text-[var(--text-secondary)]">
                          Ост: {formatWhQty(p.currentLedgerQty, formatWhUnit(p.unit))}
                        </span>
                      )}
                      <Plus className="w-3.5 h-3.5 text-[var(--text-primary)]" strokeWidth={ICON_STROKE} />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Document Lines Table */}
          <DataTable
            headers={
              <>
                <TableHeadCell>Товар</TableHeadCell>
                <TableHeadCell align="right">Ост. на складе</TableHeadCell>
                {operationKind === 'inventory_count' ? (
                  <>
                    <TableHeadCell align="right">Факт</TableHeadCell>
                    <TableHeadCell align="right">Отклонение</TableHeadCell>
                    <TableHeadCell>Цена излишка (опц.)</TableHeadCell>
                  </>
                ) : (
                  <>
                    <TableHeadCell align="right">
                      {operationKind === 'write_off' || adjustmentKind === 'write_off'
                        ? 'Списать (кол-во)'
                        : operationKind === 'adjustment' && adjustmentKind === 'correction'
                          ? 'Дельта (+ / −)'
                          : 'Количество'}
                    </TableHeadCell>
                    {operationKind === 'receipt' && (
                      <>
                        <TableHeadCell>Цена закупки, ₽</TableHeadCell>
                        <TableHeadCell>Себест. неизвестна</TableHeadCell>
                      </>
                    )}
                    {operationKind === 'adjustment' && adjustmentKind !== 'write_off' && (
                      <TableHeadCell>Себест. прихода (опц.)</TableHeadCell>
                    )}
                  </>
                )}
                <TableHeadCell>Примечание</TableHeadCell>
                <TableHeadCell align="right"> </TableHeadCell>
              </>
            }
          >
            {lines.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-6 text-center text-[12px] text-[var(--text-muted)]">
                  Добавьте позиции через поиск выше
                  {operationKind === 'inventory_count'
                    ? ' или нажмите «Заполнить остатками склада».'
                    : '.'}
                </td>
              </tr>
            ) : (
              lines.map((line) => {
                const unit = formatWhUnit(line.unit);
                const countDiff =
                  operationKind === 'inventory_count' && line.countedQty.trim() !== ''
                    ? Number(line.countedQty.replace(',', '.')) -
                      (line.isStockUnknown ? 0 : Number(line.currentLedgerQty ?? 0))
                    : null;

                return (
                  <TableRow key={line.productId}>
                    <td className="py-2 px-2 max-w-[240px]">
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                        {line.productName}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        {line.sku ? `арт. ${line.sku}` : 'Без артикула'} · {unit}
                      </div>
                    </td>
                    <TableCell align="right" tabular tone="secondary">
                      {line.isStockUnknown ? (
                        <StatusText tone="warn">неизвестно</StatusText>
                      ) : (
                        formatWhQty(line.currentLedgerQty, unit)
                      )}
                    </TableCell>

                    {operationKind === 'inventory_count' ? (
                      <>
                        <TableCell align="right">
                          <FieldInput
                            size="sm"
                            aria-label="Фактическое количество"
                            placeholder="введите факт"
                            value={line.countedQty}
                            onChange={(e) =>
                              updateLine(line.productId, { countedQty: e.target.value })
                            }
                            className="w-28 text-right tabular-nums ml-auto"
                          />
                        </TableCell>
                        <TableCell align="right" tabular emphasis>
                          {countDiff !== null && Number.isFinite(countDiff) ? (
                            <span
                              className={
                                countDiff > 0
                                  ? 'text-[var(--status-ok)]'
                                  : countDiff < 0
                                    ? 'text-[var(--status-error)]'
                                    : 'text-[var(--text-muted)]'
                              }
                            >
                              {formatWhSignedQty(countDiff.toFixed(3), unit)}
                            </span>
                          ) : (
                            <span className="text-[var(--text-muted)]">—</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <FieldInput
                            size="sm"
                            placeholder="unknown"
                            value={line.unitPrice}
                            onChange={(e) =>
                              updateLine(line.productId, {
                                unitPrice: e.target.value,
                                unknownCost: e.target.value.trim() === '',
                              })
                            }
                            className="w-24 tabular-nums"
                          />
                        </TableCell>
                      </>
                    ) : (
                      <>
                        <TableCell align="right">
                          <FieldInput
                            size="sm"
                            aria-label="Количество"
                            value={line.qty}
                            onChange={(e) => updateLine(line.productId, { qty: e.target.value })}
                            className="w-24 text-right tabular-nums ml-auto"
                          />
                        </TableCell>
                        {operationKind === 'receipt' && (
                          <>
                            <TableCell>
                              <FieldInput
                                size="sm"
                                disabled={line.unknownCost}
                                placeholder={line.unknownCost ? 'неизвестна' : '0.00'}
                                value={line.unknownCost ? '' : line.unitPrice}
                                onChange={(e) =>
                                  updateLine(line.productId, { unitPrice: e.target.value })
                                }
                                className="w-28 tabular-nums"
                              />
                            </TableCell>
                            <TableCell>
                              <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={line.unknownCost}
                                  onChange={(e) =>
                                    updateLine(line.productId, {
                                      unknownCost: e.target.checked,
                                      unitPrice: e.target.checked ? '' : line.unitPrice,
                                    })
                                  }
                                />
                                unknown
                              </label>
                            </TableCell>
                          </>
                        )}
                        {operationKind === 'adjustment' && adjustmentKind !== 'write_off' && (
                          <TableCell>
                            <FieldInput
                              size="sm"
                              placeholder="unknown"
                              value={line.unitPrice}
                              onChange={(e) =>
                                updateLine(line.productId, {
                                  unitPrice: e.target.value,
                                  unknownCost: e.target.value.trim() === '',
                                })
                              }
                              className="w-24 tabular-nums"
                            />
                          </TableCell>
                        )}
                      </>
                    )}

                    <TableCell>
                      <FieldInput
                        size="sm"
                        placeholder="Комментарий"
                        value={line.note}
                        onChange={(e) => updateLine(line.productId, { note: e.target.value })}
                        className="w-32"
                      />
                    </TableCell>
                    <TableCell align="right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleRemoveLine(line.productId)}
                        aria-label="Удалить строку"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={ICON_STROKE} />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </DataTable>

          {/* BR-022 Negative Stock Confirmation inside Editor */}
          {br022Shortages && br022Shortages.length > 0 && (
            <SurfaceCard padding="sm" tone="amber" className="space-y-2.5 border border-[var(--status-warn)]/40">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
                <div className="text-[12.5px] text-[var(--text-primary)]">
                  <strong>Недостаточно остатка на складе (BR-022).</strong> Черновик уже сохранён (№{' '}
                  {pendingPostDoc?.documentNumber}). Подтвердите проведение в минус по{' '}
                  {br022Shortages.length} поз.:
                </div>
              </div>
              <div className="text-[12px] space-y-1 pl-6 tabular-nums">
                {br022Shortages.map((s) => (
                  <div key={s.productId}>
                    {s.productName}: остаток {s.isStockUnknown ? 'неизвестно' : formatWhQty(s.currentQty)},
                    расход {formatWhQty(s.requestedOutflowQty)} → станет{' '}
                    <span className="text-[var(--status-error)] font-medium">
                      {formatWhQty(s.projectedQty)}
                    </span>
                  </div>
                ))}
              </div>
              <label className="flex items-center gap-2 text-[12px] pl-6 cursor-pointer">
                <input
                  type="checkbox"
                  checked={br022Confirmed}
                  onChange={(e) => setBr022Confirmed(e.target.checked)}
                />
                Подтверждаю уход остатка в минус (запись будет зафиксирована в аудите)
              </label>
              <div className="flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    if (pendingPostDoc) onSaved(pendingPostDoc);
                  }}
                >
                  Оставить черновиком
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!br022Confirmed || busy}
                  onClick={() => void handleSave(true, true)}
                >
                  {busy ? 'Проведение...' : 'Подтвердить и провести в минус'}
                </Button>
              </div>
            </SurfaceCard>
          )}

          {error && <div className="text-[12.5px] text-[var(--status-error)]">{error}</div>}
        </div>

        {/* Modal Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-t border-[var(--divider)] bg-[var(--bg-subtle)]/50">
          <div className="text-[12px] text-[var(--text-secondary)] tabular-nums">
            Позиций: <strong>{lines.length}</strong>
            {receiptTotalEstimate && (
              <>
                {' · '}Итого по известным ценам: <strong>{formatWhMoney(receiptTotalEstimate.sum)}</strong>
                {receiptTotalEstimate.hasUnknown && (
                  <span className="text-[var(--status-warn)]"> (есть строки без цены)</span>
                )}
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={onClose} disabled={busy}>
              Отмена
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void handleSave(false)}
              disabled={busy}
            >
              {busy ? 'Сохранение...' : 'Сохранить черновик'}
            </Button>
            {canPost && (
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handleSave(true, false)}
                disabled={busy}
              >
                {busy ? 'Проведение...' : 'Сохранить и провести'}
              </Button>
            )}
          </div>
        </div>
      </SurfaceCard>
    </div>
  );
}
