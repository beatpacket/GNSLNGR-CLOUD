import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { ICON_STROKE } from './Primitives.tsx';

export type PeriodKey = 'week' | 'month' | 'year' | 'custom';

const PERIOD_OPTIONS: PeriodKey[] = ['week', 'month', 'year', 'custom'];

const PERIOD_SHORT_LABELS: Record<PeriodKey, string> = {
  week: 'нед.',
  month: 'мес.',
  year: 'год',
  custom: 'пер.',
};

const PERIOD_FULL_LABELS: Record<PeriodKey, string> = {
  week: 'Неделя',
  month: 'Месяц',
  year: 'Год',
  custom: 'Период',
};

function toLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addLocalDays(base: Date, delta: number): Date {
  const copy = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  copy.setDate(copy.getDate() + delta);
  return copy;
}

export function getPeriodDateRange(
  period: PeriodKey,
  customFrom?: string,
  customTo?: string,
): { dateFrom: string; dateTo: string } {
  const now = new Date();
  const today = toLocalIsoDate(now);

  if (period === 'week') {
    return { dateFrom: toLocalIsoDate(addLocalDays(now, -6)), dateTo: today };
  }
  if (period === 'month') {
    return { dateFrom: toLocalIsoDate(addLocalDays(now, -29)), dateTo: today };
  }
  if (period === 'year') {
    const year = now.getFullYear();
    return { dateFrom: `${year}-01-01`, dateTo: `${year}-12-31` };
  }

  const fallbackFrom = toLocalIsoDate(addLocalDays(now, -13));
  const safeFrom = customFrom && /^\d{4}-\d{2}-\d{2}$/.test(customFrom) ? customFrom : fallbackFrom;
  const safeTo = customTo && /^\d{4}-\d{2}-\d{2}$/.test(customTo) ? customTo : today;
  return safeFrom <= safeTo
    ? { dateFrom: safeFrom, dateTo: safeTo }
    : { dateFrom: safeTo, dateTo: safeFrom };
}

export function detectPeriodFromDates(from: string, to: string): PeriodKey {
  if (!from && !to) return 'week';
  const week = getPeriodDateRange('week');
  if (from === week.dateFrom && to === week.dateTo) return 'week';
  const month = getPeriodDateRange('month');
  if (from === month.dateFrom && to === month.dateTo) return 'month';
  const year = getPeriodDateRange('year');
  if (from === year.dateFrom && to === year.dateTo) return 'year';
  return 'custom';
}

interface PeriodSwitcherProps {
  value: PeriodKey;
  dateFrom: string;
  dateTo: string;
  ariaLabel?: string;
  onChange: (nextPeriod: PeriodKey, range: { dateFrom: string; dateTo: string }) => void;
  onCustomRangeChange: (range: { dateFrom: string; dateTo: string }) => void;
}

export function PeriodSwitcher({
  value,
  dateFrom,
  dateTo,
  ariaLabel = 'Период',
  onChange,
  onCustomRangeChange,
}: PeriodSwitcherProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [popoverOpen]);

  const handleSelect = (key: PeriodKey) => {
    if (key === 'custom') {
      const range = getPeriodDateRange('custom', dateFrom, dateTo);
      if (value === 'custom') {
        setPopoverOpen((prev) => !prev);
      } else {
        onChange('custom', range);
        setPopoverOpen(true);
      }
      return;
    }
    setPopoverOpen(false);
    onChange(key, getPeriodDateRange(key));
  };

  return (
    <div className="relative shrink-0" ref={rootRef}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className="h-[var(--control-height-md)] inline-flex items-center gap-[2px] p-[3px] rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)]"
      >
        {PERIOD_OPTIONS.map((key) => {
          const isActive = value === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-label={PERIOD_FULL_LABELS[key]}
              title={PERIOD_FULL_LABELS[key]}
              onClick={() => handleSelect(key)}
              className={`h-full px-3 rounded-full text-[12px] leading-none whitespace-nowrap transition-colors duration-150 cursor-pointer select-none ${
                isActive
                  ? 'bg-[var(--text-primary)] text-[var(--bg-elevated)] font-medium'
                  : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover-subtle)] font-normal'
              }`}
            >
              {PERIOD_SHORT_LABELS[key]}
            </button>
          );
        })}
      </div>

      {popoverOpen && value === 'custom' && (
        <div className="absolute right-0 top-full mt-2 z-30 w-[268px] rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] p-3 text-left space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
              Диапазон дат
            </span>
            <button
              type="button"
              onClick={() => setPopoverOpen(false)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              aria-label="Закрыть выбор периода"
            >
              <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-[10.5px] text-[var(--text-muted)]">
              <span>От</span>
              <input
                type="date"
                value={dateFrom}
                max={dateTo || undefined}
                onChange={(e) =>
                  onCustomRangeChange({ dateFrom: e.target.value, dateTo })
                }
                className="w-full h-8 px-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[11.5px] text-[var(--text-primary)]"
              />
            </label>
            <label className="space-y-1 text-[10.5px] text-[var(--text-muted)]">
              <span>До</span>
              <input
                type="date"
                value={dateTo}
                min={dateFrom || undefined}
                onChange={(e) =>
                  onCustomRangeChange({ dateFrom, dateTo: e.target.value })
                }
                className="w-full h-8 px-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[11.5px] text-[var(--text-primary)]"
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
