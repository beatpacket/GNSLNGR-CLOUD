import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export const ICON_STROKE = 1.6;

/* -------------------------------------------------------------------------- */
/* Button                                                                     */
/* -------------------------------------------------------------------------- */

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  children,
  ...props
}: ButtonProps) {
  const sizeClass =
    size === 'sm'
      ? 'h-[var(--control-height-sm)] px-2.5 text-[12px]'
      : 'h-[var(--control-height-md)] px-3 text-[13px]';

  const variantClass =
    variant === 'primary'
      ? 'bg-[var(--button-primary-bg)] text-[var(--button-primary-text)] hover:bg-[var(--button-primary-hover)] border border-transparent font-medium'
      : variant === 'secondary'
        ? 'bg-[var(--button-secondary-bg)] text-[var(--button-secondary-text)] hover:bg-[var(--button-secondary-hover)] border border-[var(--border-subtle)] font-normal'
        : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover-subtle)] hover:text-[var(--text-primary)] border border-transparent font-normal';

  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] whitespace-nowrap shrink-0 transition-colors duration-100 disabled:opacity-45 disabled:pointer-events-none cursor-pointer ${sizeClass} ${variantClass} ${className}`}
    >
      {children}
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Inputs & Selects                                                           */
/* -------------------------------------------------------------------------- */

interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: string;
  hint?: string;
  size?: 'sm' | 'md';
}

export function FieldInput({
  label,
  hint,
  id,
  size = 'md',
  className = '',
  ...props
}: InputProps) {
  const sizeClass =
    size === 'sm'
      ? 'h-[var(--control-height-sm)] px-2 text-[12px]'
      : 'h-[var(--control-height-md)] px-2.5 text-[13px]';

  const inputNode = (
    <input
      id={id}
      {...props}
      className={`w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] hover:border-[var(--border-strong)] focus:border-[var(--border-strong)] focus:bg-[var(--input-focus-bg)] focus:outline-none transition-colors duration-100 ${sizeClass} ${className}`}
    />
  );

  if (!label && !hint) {
    return inputNode;
  }

  return (
    <div className="space-y-1">
      {label && (
        <label
          htmlFor={id}
          className="block text-[12px] text-[var(--text-secondary)]"
        >
          {label}
        </label>
      )}
      {inputNode}
      {hint && <p className="text-[11px] text-[var(--text-muted)]">{hint}</p>}
    </div>
  );
}

interface SelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  label?: string;
  hint?: string;
  size?: 'sm' | 'md';
}

export function FieldSelect({
  label,
  hint,
  id,
  size = 'md',
  className = '',
  children,
  ...props
}: SelectProps) {
  const sizeClass =
    size === 'sm'
      ? 'h-[var(--control-height-sm)] pl-2 pr-7 text-[12px]'
      : 'h-[var(--control-height-md)] pl-2.5 pr-8 text-[13px]';

  const selectNode = (
    <div className="relative">
      <select
        id={id}
        {...props}
        className={`w-full appearance-none rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] text-[var(--text-primary)] hover:border-[var(--border-strong)] focus:border-[var(--border-strong)] focus:bg-[var(--input-focus-bg)] focus:outline-none transition-colors duration-100 cursor-pointer ${sizeClass} ${className}`}
      >
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]"
        strokeWidth={ICON_STROKE}
        aria-hidden="true"
      />
    </div>
  );

  if (!label && !hint) {
    return selectNode;
  }

  return (
    <div className="space-y-1">
      {label && (
        <label
          htmlFor={id}
          className="block text-[12px] text-[var(--text-secondary)]"
        >
          {label}
        </label>
      )}
      {selectNode}
      {hint && <p className="text-[11px] text-[var(--text-muted)]">{hint}</p>}
    </div>
  );
}

export type AccentTone = 'neutral' | 'blue' | 'green' | 'amber' | 'lavender' | 'rose';

const ACCENT_BADGE_CLASSES: Record<AccentTone, string> = {
  neutral: 'bg-[var(--accent-neutral-bg)] text-[var(--accent-neutral-text)]',
  blue: 'bg-[var(--accent-blue-bg)] text-[var(--accent-blue-text)]',
  green: 'bg-[var(--accent-green-bg)] text-[var(--accent-green-text)]',
  amber: 'bg-[var(--accent-amber-bg)] text-[var(--accent-amber-text)]',
  lavender: 'bg-[var(--accent-lavender-bg)] text-[var(--accent-lavender-text)]',
  rose: 'bg-[var(--accent-rose-bg)] text-[var(--accent-rose-text)]',
};

const SURFACE_TONE_CLASSES: Record<AccentTone, string> = {
  neutral: 'bg-[var(--bg-surface)]',
  blue: 'bg-[var(--accent-blue-bg)]',
  green: 'bg-[var(--accent-green-bg)]',
  amber: 'bg-[var(--accent-amber-bg)]',
  lavender: 'bg-[var(--accent-lavender-bg)]',
  rose: 'bg-[var(--accent-rose-bg)]',
};

export function IconBadge({
  tone = 'blue',
  className = '',
  children,
}: {
  tone?: AccentTone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center w-6 h-6 rounded-[var(--radius-sm)] shrink-0 ${ACCENT_BADGE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Segmented Tabs                                                             */
/* -------------------------------------------------------------------------- */

export interface SegmentedTabOption<T extends string> {
  id: T;
  label: string;
}

export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  size = 'md',
}: {
  options: Array<SegmentedTabOption<T>>;
  value: T;
  onChange: (next: T) => void;
  size?: 'sm' | 'md';
}) {
  const itemClass =
    size === 'sm' ? 'h-6 px-2.5 text-[12px]' : 'h-[26px] px-3 text-[12px]';

  return (
    <div
      role="tablist"
      className="inline-flex items-center gap-0.5 p-[3px] rounded-[var(--radius-md)] bg-[var(--bg-subtle)] w-fit"
    >
      {options.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={`${itemClass} rounded-[5px] whitespace-nowrap transition-all duration-100 cursor-pointer ${
              active
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] font-medium shadow-[var(--shadow-control)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover-subtle)]'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Page & Section Headings                                                    */
/* -------------------------------------------------------------------------- */

export function PageHeader({
  title,
  meta,
  description,
  action,
}: {
  title: string;
  meta?: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1 min-w-0">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h1 className="text-[21px] leading-7 font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {title}
          </h1>
          {meta && (
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
              {meta}
            </span>
          )}
        </div>
        {description && (
          <p className="text-[13px] text-[var(--text-secondary)] leading-[20px]">
            {description}
          </p>
        )}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function SectionTitle({
  title,
  meta,
  icon,
  action,
}: {
  title: string;
  meta?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
      <div className="flex items-center gap-2 min-w-0">
        {icon && <span className="shrink-0">{icon}</span>}
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
          <h2 className="text-[15px] leading-[22px] font-medium tracking-[-0.01em] text-[var(--text-primary)] truncate">
            {title}
          </h2>
          {meta && (
            <span className="text-[12px] text-[var(--text-muted)] truncate tabular-nums">
              {meta}
            </span>
          )}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Surfaces, Dividers & Popover Overlays                                      */
/* -------------------------------------------------------------------------- */

export function Divider({ className = '' }: { className?: string }) {
  return <div role="separator" className={`h-px w-full bg-[var(--divider)] ${className}`} />;
}

interface SurfaceCardProps extends React.HTMLAttributes<HTMLDivElement> {
  interactive?: boolean;
  padding?: 'sm' | 'md';
  tone?: AccentTone;
  variant?: 'default' | 'elevated' | 'subtle';
}

export function SurfaceCard({
  interactive = false,
  padding = 'md',
  tone = 'neutral',
  variant = 'default',
  className = '',
  children,
  ...props
}: SurfaceCardProps) {
  const padClass = padding === 'sm' ? 'p-3.5' : 'p-5';
  const surfaceClass =
    tone !== 'neutral'
      ? SURFACE_TONE_CLASSES[tone]
      : variant === 'elevated'
        ? 'bg-[var(--bg-elevated)] border border-[var(--border-hairline)]'
        : variant === 'subtle'
          ? 'bg-[var(--bg-subtle)]/75'
          : SURFACE_TONE_CLASSES.neutral;
  const interactiveClass = interactive
    ? 'hover:bg-[var(--bg-surface-hover)] transition-colors duration-100 cursor-pointer'
    : '';

  return (
    <div
      {...props}
      className={`rounded-[var(--radius-md)] ${surfaceClass} ${padClass} ${interactiveClass} ${className}`}
    >
      {children}
    </div>
  );
}

interface InteractiveCardProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  padding?: 'sm' | 'md';
  tone?: AccentTone;
  variant?: 'default' | 'elevated';
}

export function InteractiveCard({
  padding = 'md',
  tone = 'neutral',
  variant = 'default',
  className = '',
  children,
  ...props
}: InteractiveCardProps) {
  const padClass = padding === 'sm' ? 'p-3.5' : 'p-5';
  const surfaceClass =
    tone !== 'neutral'
      ? SURFACE_TONE_CLASSES[tone]
      : variant === 'elevated'
        ? 'bg-[var(--bg-elevated)] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover-subtle)]'
        : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)]';

  return (
    <button
      type="button"
      {...props}
      className={`w-full text-left rounded-[var(--radius-md)] ${surfaceClass} ${padClass} transition-colors duration-100 cursor-pointer ${className}`}
    >
      {children}
    </button>
  );
}

export function PopoverSurface({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      className={`rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] p-1 ${className}`}
    >
      {children}
    </div>
  );
}

export function PopoverMenuItem({
  active = false,
  className = '',
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={`w-full h-[var(--nav-item-height)] px-2 rounded-[var(--radius-xs)] flex items-center gap-2 text-left text-[13px] transition-colors duration-100 whitespace-nowrap cursor-pointer ${
        active
          ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
      } ${className}`}
    >
      {children}
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Status Text (quiet Notion-style soft tinted inline tag)                    */
/* -------------------------------------------------------------------------- */

export function StatusText({
  tone,
  children,
}: {
  tone: 'ok' | 'info' | 'warn' | 'error' | 'neutral';
  children: React.ReactNode;
}) {
  const toneClass =
    tone === 'ok'
      ? 'bg-[var(--accent-green-bg)] text-[var(--status-ok)]'
      : tone === 'info'
        ? 'bg-[var(--accent-blue-bg)] text-[var(--status-info)]'
        : tone === 'warn'
          ? 'bg-[var(--accent-amber-bg)] text-[var(--status-warn)]'
          : tone === 'error'
            ? 'bg-[var(--accent-rose-bg)] text-[var(--status-error)]'
            : 'bg-[var(--accent-neutral-bg)] text-[var(--accent-neutral-text)]';

  return (
    <span
      className={`inline-block align-baseline rounded-full px-2.5 py-[2px] text-[11.5px] font-medium leading-[17px] whitespace-nowrap ${toneClass}`}
    >
      {children}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* List Rows & Key-Value Rows (36px standard density)                         */
/* -------------------------------------------------------------------------- */

export function ListContainer({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`divide-y divide-[var(--divider)] ${className}`}>
      {children}
    </div>
  );
}

export function ListRow({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`min-h-[var(--row-height)] py-1.5 flex items-center justify-between gap-4 hover:bg-[var(--table-row-hover)] px-2.5 -mx-2.5 rounded-[var(--radius-sm)] transition-colors duration-100 ${className}`}
    >
      {children}
    </div>
  );
}

export function KeyValueRow({
  label,
  value,
  meta,
  action,
}: {
  label: string;
  value: React.ReactNode;
  meta?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="min-h-[var(--row-height)] py-1.5 px-2.5 -mx-2.5 rounded-[var(--radius-sm)] flex flex-wrap items-center justify-between gap-x-4 gap-y-1 hover:bg-[var(--table-row-hover)] transition-colors duration-100">
      <div className="flex items-center gap-3 min-w-0">
        <span className="text-[13px] text-[var(--text-secondary)] w-44 shrink-0">
          {label}
        </span>
        <div className="text-[13px] text-[var(--text-primary)] min-w-0 truncate">
          {value}
        </div>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        {meta && (
          <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
            {meta}
          </span>
        )}
        {action}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Data Table Primitives (pure white rows, zero zebra, hairline dividers)     */
/* -------------------------------------------------------------------------- */

export function DataTable({
  headers,
  children,
}: {
  headers: React.ReactNode;
  children: React.ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const topScrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const syncingSourceRef = useRef<'top' | 'main' | null>(null);

  const [overflow, setOverflow] = useState({
    hasOverflow: false,
    scrollWidth: 0,
    canScrollLeft: false,
    canScrollRight: false,
  });

  useEffect(() => {
    const mainEl = scrollRef.current;
    const tableEl = tableRef.current;
    if (!mainEl || !tableEl) return;

    const measure = () => {
      const scrollWidth = mainEl.scrollWidth;
      const clientWidth = mainEl.clientWidth;
      const scrollLeft = mainEl.scrollLeft;
      const hasOverflow = scrollWidth > clientWidth + 2;
      setOverflow((prev) => {
        const next = {
          hasOverflow,
          scrollWidth,
          canScrollLeft: hasOverflow && scrollLeft > 2,
          canScrollRight: hasOverflow && scrollLeft + clientWidth < scrollWidth - 2,
        };
        if (
          prev.hasOverflow === next.hasOverflow &&
          prev.scrollWidth === next.scrollWidth &&
          prev.canScrollLeft === next.canScrollLeft &&
          prev.canScrollRight === next.canScrollRight
        ) {
          return prev;
        }
        return next;
      });
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(mainEl);
    ro.observe(tableEl);
    mainEl.addEventListener('scroll', measure, { passive: true });
    return () => {
      ro.disconnect();
      mainEl.removeEventListener('scroll', measure);
    };
  }, []);

  const handleTopScroll = () => {
    const topEl = topScrollRef.current;
    const mainEl = scrollRef.current;
    if (!topEl || !mainEl) return;
    if (syncingSourceRef.current === 'main') {
      syncingSourceRef.current = null;
      return;
    }
    syncingSourceRef.current = 'top';
    mainEl.scrollLeft = topEl.scrollLeft;
  };

  const handleMainScroll = () => {
    const topEl = topScrollRef.current;
    const mainEl = scrollRef.current;
    if (!topEl || !mainEl) return;
    if (syncingSourceRef.current === 'top') {
      syncingSourceRef.current = null;
      return;
    }
    syncingSourceRef.current = 'main';
    topEl.scrollLeft = mainEl.scrollLeft;
  };

  return (
    <div className="relative bg-[var(--bg-elevated)] rounded-[var(--radius-sm)]">
      {overflow.hasOverflow && (
        <div
          ref={topScrollRef}
          onScroll={handleTopScroll}
          aria-label="Горизонтальная прокрутка таблицы"
          className="overflow-x-auto overflow-y-hidden h-[12px] mb-1 rounded-full bg-[var(--bg-subtle)]/70"
        >
          <div style={{ width: `${overflow.scrollWidth}px`, height: '1px' }} />
        </div>
      )}

      <div className="relative">
        {overflow.canScrollLeft && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-5 z-[5] bg-gradient-to-r from-[var(--bg-elevated)] to-transparent"
          />
        )}
        {overflow.canScrollRight && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-6 z-[5] bg-gradient-to-l from-[var(--bg-elevated)] to-transparent"
          />
        )}

        <div
          ref={scrollRef}
          onScroll={handleMainScroll}
          className="overflow-x-auto bg-[var(--bg-elevated)] rounded-[var(--radius-sm)]"
        >
          <table ref={tableRef} className="erp-table w-full text-left border-collapse">
            <thead>
              <tr className="bg-[var(--table-header-bg)] text-[11.5px] text-[var(--text-secondary)]">
                {headers}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--divider)] bg-[var(--bg-elevated)]">
              {children}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function TableHeadCell({
  align = 'left',
  className = '',
  children,
}: {
  align?: 'left' | 'right';
  className?: string;
  children: React.ReactNode;
}) {
  const alignClass = align === 'right' ? 'text-right' : 'text-left';
  return (
    <th
      className={`h-[36px] py-2 px-2 font-medium tracking-[0.005em] whitespace-nowrap first:rounded-l-[var(--radius-sm)] last:rounded-r-[var(--radius-sm)] ${alignClass} ${className}`}
    >
      {children}
    </th>
  );
}

export function TableRow({
  className = '',
  children,
  onClick,
  onKeyDown,
  role,
  tabIndex,
  title,
}: {
  className?: string;
  children: React.ReactNode;
  onClick?: React.MouseEventHandler<HTMLTableRowElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLTableRowElement>;
  role?: string;
  tabIndex?: number;
  title?: string;
}) {
  return (
    <tr
      onClick={onClick}
      onKeyDown={onKeyDown}
      role={role}
      tabIndex={tabIndex}
      title={title}
      className={`h-[var(--row-height)] bg-transparent hover:bg-[var(--table-row-hover)] transition-colors duration-100 ${className}`}
    >
      {children}
    </tr>
  );
}

export function TableCell({
  align = 'left',
  tone = 'primary',
  tabular = false,
  emphasis = false,
  className = '',
  children,
}: {
  align?: 'left' | 'right';
  tone?: 'primary' | 'secondary' | 'muted';
  tabular?: boolean;
  emphasis?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const alignClass = align === 'right' ? 'text-right' : 'text-left';
  const toneClass =
    tone === 'primary'
      ? 'text-[13px] text-[var(--text-primary)]'
      : tone === 'secondary'
        ? 'text-[13px] text-[var(--text-body)]'
        : 'text-[12px] text-[var(--text-muted)]';
  const weightClass = emphasis ? 'font-medium' : 'font-normal';
  const tabularClass = tabular ? 'tabular-nums' : '';
  const wrapClass = /\bwhitespace-/.test(className)
    ? ''
    : tabular || align === 'right'
      ? 'whitespace-nowrap'
      : 'whitespace-normal break-words';

  return (
    <td
      className={`py-2.5 px-2 ${wrapClass} ${alignClass} ${toneClass} ${weightClass} ${tabularClass} ${className}`}
    >
      {children}
    </td>
  );
}

export function TableEmptyRow({
  colSpan,
  children,
}: {
  colSpan: number;
  children: React.ReactNode;
}) {
  return (
    <tr>
      <td
        colSpan={colSpan}
        className="h-[var(--row-height)] py-5 px-4 text-[12px] text-[var(--text-muted)]"
      >
        {children}
      </td>
    </tr>
  );
}
