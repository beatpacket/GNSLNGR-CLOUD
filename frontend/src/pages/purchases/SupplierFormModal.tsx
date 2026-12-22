import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { SupplierOperationalDetailDto } from '../../../../shared/index.ts';
import { Button, FieldInput, ICON_STROKE } from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';

interface SupplierFormModalProps {
  mode: 'create' | 'edit';
  initial?: SupplierOperationalDetailDto | null;
  onClose: () => void;
  onSaved: (saved: SupplierOperationalDetailDto) => void;
}

export function SupplierFormModal({ mode, initial, onClose, onSaved }: SupplierFormModalProps) {
  const isGenericLocked = mode === 'edit' && Boolean(initial?.isGenericSourceSupplier);

  const [name, setName] = useState(initial?.name ?? '');
  const [inn, setInn] = useState(initial?.inn ?? '');
  const [kpp, setKpp] = useState(initial?.kpp ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [address, setAddress] = useState(initial?.address ?? '');
  const [paymentTerms, setPaymentTerms] = useState(initial?.paymentTerms ?? '');
  const [defaultLeadTimeDays, setDefaultLeadTimeDays] = useState(
    initial?.defaultLeadTimeDays !== null && initial?.defaultLeadTimeDays !== undefined
      ? String(initial.defaultLeadTimeDays)
      : '',
  );
  const [minOrderAmount, setMinOrderAmount] = useState(initial?.minOrderAmount ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!isGenericLocked && trimmedName.length < 2) {
      setError('Укажите название поставщика (минимум 2 символа).');
      return;
    }

    const parsedLeadTime =
      defaultLeadTimeDays.trim() === ''
        ? null
        : Number.parseInt(defaultLeadTimeDays.trim(), 10);
    if (
      defaultLeadTimeDays.trim() !== '' &&
      (Number.isNaN(parsedLeadTime!) || parsedLeadTime! < 0 || parsedLeadTime! > 365)
    ) {
      setError('Плановый срок поставки должен быть целым числом от 0 до 365 дней.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        ...(isGenericLocked ? {} : { name: trimmedName }),
        inn: inn.trim() || null,
        kpp: kpp.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        address: address.trim() || null,
        paymentTerms: paymentTerms.trim() || null,
        defaultLeadTimeDays: parsedLeadTime,
        minOrderAmount: minOrderAmount.trim() || null,
        notes: notes.trim() || null,
      };

      const saved =
        mode === 'create'
          ? await apiClient.createSupplier({ ...payload, name: trimmedName })
          : await apiClient.updateSupplier(initial!.id, payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить поставщика');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="supplier-modal-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--divider)]">
          <h2 id="supplier-modal-title" className="text-[15px] font-medium text-[var(--text-primary)]">
            {mode === 'create' ? 'Новый поставщик' : 'Редактирование поставщика'}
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

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div className="md:col-span-2">
              <FieldInput
                label="Название поставщика *"
                value={name}
                disabled={isGenericLocked}
                onChange={(e) => setName(e.target.value)}
                placeholder="Например: ООО Тактика Опт"
                hint={
                  isGenericLocked
                    ? 'Обобщённое историческое название CloudShop («Поставщик») защищено от изменения.'
                    : undefined
                }
              />
            </div>

            <FieldInput
              label="ИНН"
              value={inn}
              onChange={(e) => setInn(e.target.value)}
              placeholder="6316000001"
            />
            <FieldInput
              label="КПП"
              value={kpp}
              onChange={(e) => setKpp(e.target.value)}
              placeholder="631601001"
            />

            <FieldInput
              label="Телефон"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+7 (999) 000-00-00"
            />
            <FieldInput
              label="Email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="sales@supplier.ru"
            />

            <div className="md:col-span-2">
              <FieldInput
                label="Адрес / склад отгрузки"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="г. Москва, ул. Складская, д. 12"
              />
            </div>

            <FieldInput
              label="Условия оплаты / сотрудничества"
              value={paymentTerms}
              onChange={(e) => setPaymentTerms(e.target.value)}
              placeholder="Предоплата 50% / отсрочка 14 дней"
            />
            <FieldInput
              label="Плановый срок поставки (дней)"
              type="number"
              min={0}
              max={365}
              value={defaultLeadTimeDays}
              onChange={(e) => setDefaultLeadTimeDays(e.target.value)}
              placeholder="7"
            />

            <FieldInput
              label="Минимальная сумма заказа (₽)"
              value={minOrderAmount}
              onChange={(e) => setMinOrderAmount(e.target.value)}
              placeholder="15000.00"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[12px] text-[var(--text-secondary)]">
              Примечание / контактное лицо
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Менеджер, график отгрузок, особенности доставки..."
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--divider)]">
            <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
              Отмена
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting
                ? 'Сохранение...'
                : mode === 'create'
                  ? 'Создать поставщика'
                  : 'Сохранить изменения'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
