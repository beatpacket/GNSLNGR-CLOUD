import React from 'react';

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
    size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3 text-[13px]';

  const variantClass =
    variant === 'primary'
      ? 'bg-[var(--button-primary-bg)] text-[var(--button-primary-text)] hover:bg-[var(--button-primary-hover)] font-medium'
      : variant === 'secondary'
        ? 'bg-[var(--button-secondary-bg)] text-[var(--button-secondary-text)] hover:bg-[var(--button-secondary-hover)] font-normal'
        : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] font-normal';

  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-[5px] whitespace-nowrap shrink-0 transition-colors duration-150 disabled:opacity-50 disabled:pointer-events-none cursor-pointer ${sizeClass} ${variantClass} ${className}`}
    >
      {children}
    </button>
  );
}

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
}

export function FieldInput({ label, hint, id, className = '', ...props }: InputProps) {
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
      <input
        id={id}
        {...props}
        className={`w-full h-8 px-2.5 rounded-[5px] bg-[var(--input-bg)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:bg-[var(--input-focus-bg)] transition-colors duration-150 ${className}`}
      />
      {hint && <p className="text-[11px] text-[var(--text-muted)]">{hint}</p>}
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
    <div className="flex items-center justify-between gap-4 pb-2">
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

export function StatusText({
  tone,
  children,
}: {
  tone: 'ok' | 'warn' | 'error' | 'neutral';
  children: React.ReactNode;
}) {
  const colorClass =
    tone === 'ok'
      ? 'text-[var(--status-ok)]'
      : tone === 'warn'
        ? 'text-[var(--status-warn)]'
        : tone === 'error'
          ? 'text-[var(--status-error)]'
          : 'text-[var(--text-secondary)]';

  return <span className={`text-[13px] font-medium ${colorClass}`}>{children}</span>;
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
    <div className="min-h-[34px] py-1.5 px-2.5 -mx-2.5 rounded-[5px] flex flex-wrap items-center justify-between gap-x-4 gap-y-1 hover:bg-[var(--bg-subtle)] transition-colors duration-100">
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
