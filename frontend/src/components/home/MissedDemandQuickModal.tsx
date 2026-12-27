import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { apiClient } from '../../services/api.ts';
import { ICON_STROKE } from '../ui/Primitives.tsx';

interface MissedDemandQuickModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

const REASON_OPTIONS = [
  { value: 'out_of_stock', label: 'Нет в наличии' },
  { value: 'not_in_assortment', label: 'Нет в ассортименте' },
  { value: 'price_too_high', label: 'Не устроила цена' },
  { value: 'wrong_specs', label: 'Не подошли характеристики' },
  { value: 'waiting_delivery', label: 'Ожидание поставки' },
  { value: 'other', label: 'Другое' },
] as const;

export function MissedDemandQuickModal({
  open,
  onClose,
  onSaved,
}: MissedDemandQuickModalProps) {
  const [query, setQuery] = useState('');
  const [qty, setQty] = useState('1');
  const [reasonCode, setReasonCode] = useState<(typeof REASON_OPTIONS)[number]['value']>('out_of_stock');
  const [estimatedPrice, setEstimatedPrice] = useState('');
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const qtyNum = qty.trim() ? Number(qty.replace(',', '.')) : undefined;
      const priceNum = estimatedPrice.trim() ? Number(estimatedPrice.replace(',', '.')) : undefined;
      await apiClient.createMissedDemandEntry({
        warehouseId: null,
        productId: null,
        categoryId: null,
        freeTextQuery: query.trim() || null,
        requestedQty: qtyNum && Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : null,
        reasonCode,
        analogOutcome: null,
        offeredProductId: null,
        channel: 'retail_store',
        estimatedUnitPrice:
          priceNum && Number.isFinite(priceNum) && priceNum > 0 ? priceNum : null,
        comment: comment.trim() || null,
      });
      setQuery('');
      setQty('1');
      setEstimatedPrice('');
      setComment('');
      onSaved();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось сохранить запись упущенного спроса',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-[var(--bg-backdrop)]"
        onClick={onClose}
        aria-hidden="true"
      />
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="missed-demand-modal-title"
        className="relative z-10 w-full max-w-[440px] rounded-[12px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#181b21] shadow-[var(--shadow-popover)] p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-3">
          <h3
            id="missed-demand-modal-title"
            className="text-[15px] font-semibold text-[#1f2326] dark:text-[#eef0f3]"
          >
            Фиксация упущенного спроса
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно"
            className="h-7 w-7 rounded-[6px] inline-flex items-center justify-center text-[#6b7278] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </button>
        </div>

        {error && (
          <div className="rounded-[8px] border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-[12px] text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}

        <div className="space-y-3">
          <label className="block space-y-1 text-[11.5px] text-[#6b7278] dark:text-[#8e96a1]">
            <span>Что искал клиент</span>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Например: пули JSB 5.52 или прицел 3-9x40"
              className="w-full h-9 px-3 rounded-[8px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[13px] text-[#1f2326] dark:text-[#eef0f3]"
              autoFocus
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1 text-[11.5px] text-[#6b7278] dark:text-[#8e96a1]">
              <span>Количество</span>
              <input
                type="number"
                min="0.001"
                step="any"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                className="w-full h-9 px-3 rounded-[8px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[13px] text-[#1f2326] dark:text-[#eef0f3] tabular-nums"
              />
            </label>
            <label className="block space-y-1 text-[11.5px] text-[#6b7278] dark:text-[#8e96a1]">
              <span>Оценка цены, ₽</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={estimatedPrice}
                onChange={(e) => setEstimatedPrice(e.target.value)}
                placeholder="Необязательно"
                className="w-full h-9 px-3 rounded-[8px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[13px] text-[#1f2326] dark:text-[#eef0f3] tabular-nums"
              />
            </label>
          </div>

          <label className="block space-y-1 text-[11.5px] text-[#6b7278] dark:text-[#8e96a1]">
            <span>Причина</span>
            <select
              value={reasonCode}
              onChange={(e) =>
                setReasonCode(e.target.value as (typeof REASON_OPTIONS)[number]['value'])
              }
              className="w-full h-9 px-2.5 rounded-[8px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[13px] text-[#1f2326] dark:text-[#eef0f3]"
            >
              {REASON_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-[11.5px] text-[#6b7278] dark:text-[#8e96a1]">
            <span>Комментарий</span>
            <textarea
              rows={2}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Дополнительные детали обращения..."
              className="w-full px-3 py-2 rounded-[8px] border border-[#e3e6ea] dark:border-[#2a2f39] bg-white dark:bg-[#14171c] text-[13px] text-[#1f2326] dark:text-[#eef0f3] resize-none"
            />
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-3.5 rounded-[8px] border border-[#e3e6ea] dark:border-[#2a2f39] text-[12.5px] text-[#4a4f55] dark:text-[#c5cad2] hover:bg-[#f4f5f7] dark:hover:bg-[#232730] cursor-pointer"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="h-9 px-4 rounded-[8px] bg-[#17191d] dark:bg-[#eef0f3] text-white dark:text-[#15171a] text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? 'Сохранение…' : 'Сохранить'}
          </button>
        </div>
      </form>
    </div>
  );
}
