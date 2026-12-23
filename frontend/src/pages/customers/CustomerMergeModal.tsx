import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, GitMerge, Search, X } from 'lucide-react';
import type {
  CustomerDetailResponse,
  CustomerListItem,
  CustomerMergePreviewResponse,
  CustomerMergeResultResponse,
} from '../../../../shared/index.ts';
import { Button, FieldInput, ICON_STROKE } from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';

interface CustomerMergeModalProps {
  sourceCustomer: CustomerDetailResponse;
  onClose: () => void;
  onMerged: (result: CustomerMergeResultResponse) => void;
}

export function CustomerMergeModal({
  sourceCustomer,
  onClose,
  onMerged,
}: CustomerMergeModalProps) {
  const [searchInput, setSearchInput] = useState('');
  const [candidates, setCandidates] = useState<CustomerListItem[]>([]);
  const [searching, setSearching] = useState(false);

  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null);
  const [preview, setPreview] = useState<CustomerMergePreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiClient.getCustomers({
          q: searchInput.trim() || undefined,
          status: 'active',
          pageSize: 12,
          sortBy: 'sales_count',
          sortDir: 'desc',
        });
        if (!cancelled) {
          setCandidates(res.items.filter((item) => item.id !== sourceCustomer.id));
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Не удалось загрузить список покупателей');
        }
      } finally {
        if (!cancelled) {
          setSearching(false);
        }
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchInput, sourceCustomer.id]);

  useEffect(() => {
    if (!selectedTargetId) {
      setPreview(null);
      setConfirmed(false);
      return;
    }

    let cancelled = false;
    setLoadingPreview(true);
    setError(null);
    setConfirmed(false);

    apiClient
      .previewCustomerMerge({
        sourceCustomerId: sourceCustomer.id,
        targetCustomerId: selectedTargetId,
      })
      .then((data) => {
        if (!cancelled) setPreview(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreview(null);
          setError(err instanceof Error ? err.message : 'Не удалось подготовить предпросмотр объединения');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedTargetId, sourceCustomer.id]);

  const handleExecute = async () => {
    if (!preview || !preview.canMerge || !confirmed) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await apiClient.executeCustomerMerge({
        sourceCustomerId: sourceCustomer.id,
        targetCustomerId: preview.target.id,
        expectedSourceVersion: preview.source.version,
        expectedTargetVersion: preview.target.version,
        reason: reason.trim() || null,
      });
      onMerged(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось выполнить объединение покупателей');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="customer-merge-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--divider)]">
          <div className="flex items-center gap-2">
            <GitMerge className="w-4 h-4 text-[var(--text-secondary)]" strokeWidth={ICON_STROKE} />
            <h2
              id="customer-merge-title"
              className="text-[15px] font-medium text-[var(--text-primary)]"
            >
              Объединение покупателей
            </h2>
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

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] px-3 py-2 text-[12px] text-[var(--status-error)]">
              {error}
            </div>
          )}

          {/* Source customer */}
          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">
              Исходная карточка (будет помечена как объединённая)
            </div>
            <div className="text-[14px] font-medium text-[var(--text-primary)] mt-0.5">
              {sourceCustomer.fullName}
            </div>
            <div className="text-[12px] text-[var(--text-secondary)] tabular-nums mt-0.5">
              {sourceCustomer.phone || 'Без телефона'}
              {sourceCustomer.email ? ` · ${sourceCustomer.email}` : ''} · Продаж:{' '}
              {sourceCustomer.stats.salesCount}
            </div>
          </div>

          {/* Target picker */}
          <div className="space-y-2">
            <label className="block text-[12px] text-[var(--text-secondary)]">
              Целевой активный покупатель (куда перенесутся документы и привязки)
            </label>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                size="sm"
                className="pl-8"
                placeholder="Поиск по имени, телефону или email..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>

            <div className="max-h-44 overflow-y-auto divide-y divide-[var(--divider)] rounded-[var(--radius-sm)] border border-[var(--border-subtle)]">
              {searching ? (
                <div className="px-3 py-3 text-[12px] text-[var(--text-muted)]">Поиск...</div>
              ) : candidates.length === 0 ? (
                <div className="px-3 py-3 text-[12px] text-[var(--text-muted)]">
                  Подходящие активные покупатели не найдены.
                </div>
              ) : (
                candidates.map((cand) => {
                  const active = selectedTargetId === cand.id;
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => setSelectedTargetId(cand.id)}
                      className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 text-[12px] cursor-pointer transition-colors ${
                        active
                          ? 'bg-[var(--accent-blue-bg)] text-[var(--text-primary)]'
                          : 'hover:bg-[var(--bg-hover-subtle)] text-[var(--text-primary)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate">{cand.fullName}</div>
                        <div className="text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                          {cand.phone || 'Без телефона'}
                          {cand.email ? ` · ${cand.email}` : ''}
                        </div>
                      </div>
                      <span className="text-[11px] text-[var(--text-secondary)] tabular-nums shrink-0">
                        Продаж: {cand.salesCount}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {loadingPreview && (
            <div className="text-[12px] text-[var(--text-muted)]">
              Расчёт переносимых записей...
            </div>
          )}

          {preview && (
            <div className="space-y-3">
              <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
                  <span className="truncate">{preview.source.fullName}</span>
                  <ArrowRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={ICON_STROKE} />
                  <span className="truncate">{preview.target.fullName}</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px] pt-2 border-t border-[var(--divider)]">
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">Продажи</div>
                    <div className="font-medium tabular-nums">{preview.willTransfer.salesCount}</div>
                    <div className="text-[10px] text-[var(--text-muted)] tabular-nums">
                      провед.: {preview.willTransfer.postedSalesCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">Возвраты</div>
                    <div className="font-medium tabular-nums">{preview.willTransfer.returnsCount}</div>
                    <div className="text-[10px] text-[var(--text-muted)] tabular-nums">
                      провед.: {preview.willTransfer.postedReturnsCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">Внешние связки</div>
                    <div className="font-medium tabular-nums">
                      {preview.willTransfer.externalLinksCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">Цепочка (A → B → C)</div>
                    <div className="font-medium tabular-nums">
                      {preview.willTransfer.transitiveChildrenCount}
                    </div>
                  </div>
                </div>

                <div className="text-[11px] text-[var(--text-secondary)] tabular-nums pt-2 border-t border-[var(--divider)]">
                  После объединения у целевого покупателя: продаж{' '}
                  <strong>{preview.projectedTarget.salesCount}</strong>, возвратов{' '}
                  <strong>{preview.projectedTarget.returnsCount}</strong>, внешних связок{' '}
                  <strong>{preview.projectedTarget.externalLinksCount}</strong>.
                </div>
              </div>

              {preview.blockingReasons.length > 0 && (
                <div className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] p-3 space-y-1 text-[12px] text-[var(--status-error)]">
                  <div className="font-medium">Объединение заблокировано</div>
                  {preview.blockingReasons.map((msg, i) => (
                    <p key={i}>• {msg}</p>
                  ))}
                </div>
              )}

              {preview.warnings.length > 0 && (
                <div className="rounded-[var(--radius-sm)] border border-[var(--status-warn)]/35 bg-[var(--accent-amber-bg)] p-3 space-y-1 text-[11px] text-[var(--text-secondary)]">
                  <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                    <AlertTriangle
                      className="w-3.5 h-3.5 text-[var(--accent-amber-text)]"
                      strokeWidth={ICON_STROKE}
                    />
                    Важно перед подтверждением
                  </div>
                  {preview.warnings.map((msg, i) => (
                    <p key={i}>• {msg}</p>
                  ))}
                </div>
              )}

              {preview.canMerge && (
                <>
                  <FieldInput
                    label="Причина объединения (необязательно)"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Например: дубликат карточки по телефону"
                  />
                  <label className="flex items-start gap-2 text-[12px] text-[var(--text-primary)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                      className="mt-0.5 rounded border-[var(--border-subtle)]"
                    />
                    <span>
                      Подтверждаю перенос всех продаж, возвратов и внешних привязок из «
                      {preview.source.fullName}» в «{preview.target.fullName}». Исходная карточка
                      будет переведена в статус объединённой без физического удаления.
                    </span>
                  </label>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--divider)]">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Отмена
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={!preview || !preview.canMerge || !confirmed || submitting}
            onClick={() => void handleExecute()}
          >
            <GitMerge className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            {submitting ? 'Выполняется...' : 'Подтвердить объединение'}
          </Button>
        </div>
      </div>
    </div>
  );
}
