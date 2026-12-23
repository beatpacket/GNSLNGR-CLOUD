import React, { useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';
import {
  normalizeCustomerEmailInput,
  normalizeCustomerPhoneInput,
  type CustomerDetailResponse,
  type CustomerDuplicateCandidateDto,
} from '../../../../shared/index.ts';
import { Button, FieldInput, FieldSelect, ICON_STROKE } from '../../components/ui/Primitives.tsx';
import { ApiClientError, apiClient } from '../../services/api.ts';

interface CustomerFormModalProps {
  mode: 'create' | 'edit';
  initial?: CustomerDetailResponse | null;
  onClose: () => void;
  onSaved: (saved: CustomerDetailResponse) => void;
  onReloadRequested?: () => void;
}

function matchLabels(matchedBy: Array<'phone' | 'email'>): string {
  return matchedBy.map((m) => (m === 'phone' ? 'телефон' : 'email')).join(', ');
}

export function CustomerFormModal({
  mode,
  initial,
  onClose,
  onSaved,
  onReloadRequested,
}: CustomerFormModalProps) {
  const [fullName, setFullName] = useState(initial?.fullName ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [gender, setGender] = useState<string>(initial?.gender ?? '');
  const [birthday, setBirthday] = useState(initial?.birthday ?? '');
  const [discountPct, setDiscountPct] = useState(initial?.discountPercent ?? '');
  const [groupCode, setGroupCode] = useState(initial?.customerGroupCode ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');

  const [duplicates, setDuplicates] = useState<CustomerDuplicateCandidateDto[]>([]);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [versionConflict, setVersionConflict] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialNormalizedPhone = initial?.phone
    ? (() => {
        const res = normalizeCustomerPhoneInput(initial.phone);
        return res.ok ? res.value : null;
      })()
    : null;
  const initialComparisonEmail = initial?.email ? initial.email.trim().toLowerCase() : null;

  useEffect(() => {
    const phoneCheck = normalizeCustomerPhoneInput(phone);
    const emailCheck = normalizeCustomerEmailInput(email);

    const validPhone = phoneCheck.ok ? phoneCheck.value : null;
    const validEmail = emailCheck.ok ? emailCheck.comparisonEmail : null;

    if (!validPhone && !validEmail) {
      setDuplicates([]);
      setConfirmDuplicate(false);
      return;
    }

    if (mode === 'edit') {
      const phoneChanged = validPhone !== initialNormalizedPhone;
      const emailChanged = validEmail !== initialComparisonEmail;
      if (!phoneChanged && !emailChanged) {
        setDuplicates([]);
        setConfirmDuplicate(false);
        return;
      }
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setCheckingDuplicates(true);
      try {
        const res = await apiClient.checkCustomerDuplicates({
          phone: validPhone,
          email: validEmail,
          excludeCustomerId: mode === 'edit' ? (initial?.id ?? null) : null,
        });
        if (!cancelled) {
          setDuplicates(res.duplicates);
          if (res.duplicates.length === 0) {
            setConfirmDuplicate(false);
          }
        }
      } catch {
        // Authoritative duplicate verification still runs on submit.
      } finally {
        if (!cancelled) {
          setCheckingDuplicates(false);
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [phone, email, mode, initial?.id, initialNormalizedPhone, initialComparisonEmail]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setVersionConflict(false);

    const trimmedName = fullName.trim();
    if (trimmedName.length === 0) {
      setError('Укажите имя или наименование покупателя.');
      return;
    }

    const phoneRes = normalizeCustomerPhoneInput(phone);
    if (!phoneRes.ok) {
      setError(phoneRes.error);
      return;
    }

    const emailRes = normalizeCustomerEmailInput(email);
    if (!emailRes.ok) {
      setError(emailRes.error);
      return;
    }

    if (duplicates.length > 0 && !confirmDuplicate) {
      setError(
        'Обнаружены потенциальные дубликаты. Проверьте совпадения выше или подтвердите сохранение отдельной карточки.',
      );
      return;
    }

    setSubmitting(true);
    try {
      const parsedGender: 'male' | 'female' | 'other' | null =
        gender === 'male' || gender === 'female' || gender === 'other' ? gender : null;

      const payload = {
        fullName: trimmedName,
        phone: phone.trim() || null,
        email: email.trim() || null,
        gender: parsedGender,
        birthday: birthday.trim() || null,
        personalDiscountPct: discountPct.trim() || null,
        customerGroupCode: groupCode.trim() || null,
        notes: notes.trim() || null,
        allowDuplicate: confirmDuplicate,
      };

      const saved =
        mode === 'create'
          ? await apiClient.createCustomer(payload)
          : await apiClient.updateCustomer(initial!.id, {
              ...payload,
              expectedVersion: initial!.version,
            });
      onSaved(saved);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'CUSTOMER_POTENTIAL_DUPLICATE') {
          const details = err.details as
            | { duplicates?: CustomerDuplicateCandidateDto[] }
            | undefined;
          if (Array.isArray(details?.duplicates)) {
            setDuplicates(details.duplicates);
          }
          setConfirmDuplicate(false);
          setError(err.message);
          return;
        }
        if (err.code === 'DOCUMENT_VERSION_CONFLICT') {
          setVersionConflict(true);
          setError(err.message);
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Не удалось сохранить карточку покупателя');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="customer-modal-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--divider)]">
          <div>
            <h2
              id="customer-modal-title"
              className="text-[15px] font-medium text-[var(--text-primary)]"
            >
              {mode === 'create' ? 'Новый покупатель' : 'Редактирование покупателя'}
            </h2>
            {mode === 'edit' && initial && (
              <p className="text-[11px] text-[var(--text-muted)] tabular-nums mt-0.5">
                Версия карточки: v{initial.version}
              </p>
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

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] px-3 py-2 text-[12px] text-[var(--status-error)] space-y-2">
              <p>{error}</p>
              {versionConflict && onReloadRequested && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    onReloadRequested();
                    onClose();
                  }}
                >
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  Обновить карточку
                </Button>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div className="md:col-span-2">
              <FieldInput
                label="Имя / наименование *"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Например: Иван Петров"
                autoFocus
              />
            </div>

            <FieldInput
              label="Телефон"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+7 (999) 123-45-67"
              hint="Нормализуется автоматически с сохранением кода страны."
            />
            <FieldInput
              label="Email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="client@example.com"
              hint="Проверка дубликатов выполняется без учёта регистра."
            />
          </div>

          {checkingDuplicates && (
            <div className="text-[11px] text-[var(--text-muted)]">
              Проверка потенциальных дубликатов...
            </div>
          )}

          {duplicates.length > 0 && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-warn)]/40 bg-[var(--accent-amber-bg)] p-3 space-y-2.5">
              <div className="flex items-start gap-2 text-[12px] text-[var(--text-primary)]">
                <AlertTriangle
                  className="w-4 h-4 text-[var(--accent-amber-text)] shrink-0 mt-0.5"
                  strokeWidth={ICON_STROKE}
                />
                <div className="space-y-1">
                  <p className="font-medium">
                    Найдены потенциальные дубликаты ({duplicates.length})
                  </p>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    Автоматическое объединение не выполняется. Проверьте список активных карточек
                    ниже перед сохранением.
                  </p>
                </div>
              </div>

              <div className="divide-y divide-[var(--divider)] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                {duplicates.map((dup) => (
                  <div
                    key={dup.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--text-primary)] truncate">
                        {dup.fullName}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        Совпадение: {matchLabels(dup.matchedBy)}
                        {dup.phone ? ` · ${dup.phone}` : ''}
                        {dup.email ? ` · ${dup.email}` : ''}
                      </div>
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] tabular-nums shrink-0">
                      Продаж: {dup.salesCount}
                    </div>
                  </div>
                ))}
              </div>

              <label className="flex items-center gap-2 text-[12px] text-[var(--text-primary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={confirmDuplicate}
                  onChange={(e) => setConfirmDuplicate(e.target.checked)}
                  className="rounded border-[var(--border-subtle)]"
                />
                <span>Это другой покупатель — осознанно продолжить сохранение</span>
              </label>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <FieldSelect
              label="Пол"
              value={gender}
              onChange={(e) => setGender(e.target.value)}
            >
              <option value="">Не указан</option>
              <option value="male">Мужской</option>
              <option value="female">Женский</option>
              <option value="other">Другой</option>
            </FieldSelect>

            <FieldInput
              label="Дата рождения"
              type="date"
              value={birthday}
              onChange={(e) => setBirthday(e.target.value)}
            />

            <FieldInput
              label="Персональная скидка (%)"
              type="number"
              min={0}
              max={100}
              step="0.01"
              value={discountPct}
              onChange={(e) => setDiscountPct(e.target.value)}
              placeholder="0.00"
            />

            <FieldInput
              label="Группа покупателя"
              value={groupCode}
              onChange={(e) => setGroupCode(e.target.value)}
              placeholder="Например: vip, wholesale"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="customer-notes-input"
              className="block text-[12px] text-[var(--text-secondary)]"
            >
              Комментарий
            </label>
            <textarea
              id="customer-notes-input"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Предпочтения, контакты, заметки по заказам..."
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--divider)]">
            <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
              Отмена
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || (duplicates.length > 0 && !confirmDuplicate)}
            >
              {submitting
                ? 'Сохранение...'
                : mode === 'create'
                  ? 'Создать покупателя'
                  : 'Сохранить изменения'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
