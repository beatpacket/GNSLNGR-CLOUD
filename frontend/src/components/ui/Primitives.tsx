import React from 'react';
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
        : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] border border-transparent font-normal';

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
      className="inline-flex items-center gap-0.5 p-0.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] w-fit"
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
            className={`${itemClass} rounded-[var(--radius-xs)] whitespace-nowrap transition-colors duration-100 cursor-pointer ${
              active
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium border border-[var(--border-subtle)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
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
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-[18px] leading-6 font-medium tracking-[-0.015em] text-[var(--text-primary)]">
            {title}
          </h1>
          {meta && (
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
              {meta}
            </span>
          )}
        </div>
        {description && (
          <p className="text-[13px] text-[var(--text-secondary)] max-w-2xl">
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
  action,
}: {
  title: string;
  meta?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 pb-2 border-b border-[var(--divider)]">
      <div className="flex items-baseline gap-2 min-w-0">
        <h2 className="text-[14px] font-medium text-[var(--text-primary)] truncate">
          {title}
        </h2>
        {meta && (
          <span className="text-[12px] text-[var(--text-muted)] truncate tabular-nums">
            {meta}
          </span>
        )}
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
}

export function SurfaceCard({
  interactive = false,
  padding = 'md',
  className = '',
  children,
  ...props
}: SurfaceCardProps) {
  const padClass = padding === 'sm' ? 'p-3' : 'p-4';
  const interactiveClass = interactive
    ? 'hover:bg-[var(--bg-subtle)] hover:border-[var(--border-strong)] transition-colors duration-100 cursor-pointer'
    : '';

  return (
    <div
      {...props}
      className={`rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] ${padClass} ${interactiveClass} ${className}`}
    >
      {children}
    </div>
  );
}

interface InteractiveCardProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  padding?: 'sm' | 'md';
}

export function InteractiveCard({
  padding = 'md',
  className = '',
  children,
  ...props
}: InteractiveCardProps) {
  const padClass = padding === 'sm' ? 'p-3' : 'p-4';

  return (
    <button
      type="button"
      {...props}
      className={`w-full text-left rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] ${padClass} hover:bg-[var(--bg-subtle)] hover:border-[var(--border-strong)] transition-colors duration-100 cursor-pointer ${className}`}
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
/* Status Text                                                                */
/* -------------------------------------------------------------------------- */

export function StatusText({
  tone,
  children,
}: {
  tone: 'ok' | 'info' | 'warn' | 'error' | 'neutral';
  children: React.ReactNode;
}) {
  const colorClass =
    tone === 'ok'
      ? 'text-[var(--status-ok)]'
      : tone === 'info'
        ? 'text-[var(--status-info)]'
        : tone === 'warn'
          ? 'text-[var(--status-warn)]'
          : tone === 'error'
            ? 'text-[var(--status-error)]'
            : 'text-[var(--text-secondary)]';

  return <span className={`text-[13px] font-medium ${colorClass}`}>{children}</span>;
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
      className={`min-h-[var(--row-height)] py-1.5 flex items-center justify-between gap-4 hover:bg-[var(--bg-subtle)] px-2 -mx-2 rounded-[var(--radius-sm)] transition-colors duration-100 ${className}`}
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
    <div className="min-h-[var(--row-height)] py-1.5 px-2 -mx-2 rounded-[var(--radius-sm)] flex flex-wrap items-center justify-between gap-x-4 gap-y-1 hover:bg-[var(--bg-subtle)] transition-colors duration-100">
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
/* Data Table Primitives (36px row height, hairline dividers, tabular)        */
/* -------------------------------------------------------------------------- */

export function DataTable({
  headers,
  children,
}: {
  headers: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="border-b border-[var(--divider)] text-[11px] text-[var(--text-muted)]">
            {headers}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--divider)]">{children}</tbody>
      </table>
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
  const alignClass = align === 'right' ? 'text-right pl-4' : 'pr-4';
  return (
    <th className={`h-8 py-1.5 font-normal whitespace-nowrap ${alignClass} ${className}`}>
      {children}
    </th>
  );
}

export function TableRow({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <tr
      className={`h-[var(--row-height)] hover:bg-[var(--bg-subtle)] transition-colors duration-100 ${className}`}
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
  const alignClass = align === 'right' ? 'text-right pl-4' : 'pr-4';
  const toneClass =
    tone === 'primary'
      ? 'text-[13px] text-[var(--text-primary)]'
      : tone === 'secondary'
        ? 'text-[13px] text-[var(--text-secondary)]'
        : 'text-[12px] text-[var(--text-muted)]';
  const weightClass = emphasis ? 'font-medium' : 'font-normal';
  const tabularClass = tabular ? 'tabular-nums' : '';

  return (
    <td
      className={`py-1.5 whitespace-nowrap ${alignClass} ${toneClass} ${weightClass} ${tabularClass} ${className}`}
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
        className="h-[var(--row-height)] py-3 text-[12px] text-[var(--text-muted)]"
      >
        {children}
      </td>
    </tr>
  );
}
