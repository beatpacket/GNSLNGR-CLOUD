import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { InventoryDiscrepancyItem, InventoryDiscrepancyStatus } from '../../../../shared/index.ts';
import {
  Button,
  FieldSelect,
  ICON_STROKE,
  StatusText,
  SurfaceCard,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import { formatWhDateTime, formatWhQty, formatWhSignedQty, formatWhUnit } from './warehouse-ui-helpers.ts';

interface DiscrepancyReviewModalProps {
  discrepancy: InventoryDiscrepancyItem;
  onClose: () => void;
  onSaved: () => void;
}

export function DiscrepancyReviewModal({
  discrepancy,
  onClose,
  onSaved,
}: DiscrepancyReviewModalProps) {
  const [status, setStatus] = useState<InventoryDiscrepancyStatus>(
    discrepancy.status === 'open' ? 'in_review' : discrepancy.status,
  );
  const [resolutionNote, setResolutionNote] = useState(discrepancy.resolutionNote ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unitLabel = formatWhUnit(discrepancy.productUnit);
  const isHistoricalStream = discrepancy.stream === 'ledger_reconciliation';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const note = resolutionNote.trim();
    if (note.length < 2) {
      setError('Укажите осмысленный комментарий проверки (минимум 2 символа).');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiClient.reviewInventoryDiscrepancy(discrepancy.id, {
        status,
        resolutionNote: note,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить результат разбора');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Разбор складского расхождения"
    >
      <SurfaceCard
        variant="elevated"
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto space-y-4 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-[16px] font-semibold text-[var(--text-primary)]">
              Разбор расхождения
            </h3>
            <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
              Управляемая фиксация статуса проверки с записью в журнал аудита. Остатки при этом не изменяются.
            </p>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Закрыть">
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </Button>
        </div>

        <SurfaceCard padding="sm" variant="subtle" className="space-y-1.5 text-[12px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-[var(--text-primary)] truncate">
              {discrepancy.productName}
            </span>
            <StatusText tone={isHistoricalStream ? 'neutral' : 'info'}>
              {isHistoricalStream ? 'Историческая сверка (ledger)' : 'Инвентаризация ERP'}
            </StatusText>
          </div>
          <div className="text-[var(--text-secondary)]">
            Склад: {discrepancy.warehouseName} · Обнаружено: {formatWhDateTime(discrepancy.detectedAt)}
          </div>
          <div className="flex flex-wrap gap-4 tabular-nums text-[var(--text-secondary)] pt-1">
            <span>Ожидалось: {formatWhQty(discrepancy.expectedQty, unitLabel)}</span>
            <span>Факт: {formatWhQty(discrepancy.actualQty, unitLabel)}</span>
            <span className="text-[var(--status-warn)] font-medium">
              Отклонение: {formatWhSignedQty(discrepancy.deficitQty, unitLabel)}
            </span>
          </div>
        </SurfaceCard>

        {isHistoricalStream && (
          <div className="text-[12px] text-[var(--text-secondary)] bg-[var(--accent-amber-bg)]/50 px-3 py-2 rounded-[var(--radius-sm)]">
            Это историческое расхождение импорта CloudShop (stream = ledger_reconciliation). Для
            коррекции реального остатка на полке проведите документ «Инвентаризация» или «Корректировка».
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <FieldSelect
            id="disc-review-status"
            label="Новый статус разбора"
            value={status}
            onChange={(e) => setStatus(e.target.value as InventoryDiscrepancyStatus)}
          >
            <option value="open">Открыто</option>
            <option value="in_review">На проверке</option>
            <option value="resolved">Решено (проверено)</option>
            <option value="ignored">Игнорируется (исторический артефакт)</option>
          </FieldSelect>

          <div className="space-y-1">
            <label
              htmlFor="disc-review-note"
              className="block text-[12px] text-[var(--text-secondary)]"
            >
              Комментарий проверки (обязательно)
            </label>
            <textarea
              id="disc-review-note"
              rows={3}
              value={resolutionNote}
              onChange={(e) => setResolutionNote(e.target.value)}
              placeholder="Укажите результат сверки, ссылку на документ или причину решения..."
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:bg-[var(--input-focus-bg)] focus:outline-none"
              required
            />
          </div>

          {error && <div className="text-[12px] text-[var(--status-error)]">{error}</div>}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--divider)]">
            <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
              Отмена
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Сохранение...' : 'Сохранить разбор'}
            </Button>
          </div>
        </form>
      </SurfaceCard>
    </div>
  );
}
