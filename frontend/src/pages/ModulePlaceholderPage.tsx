import React from 'react';
import type { NavSectionDefinition } from '../../../shared/rbac.ts';
import { Button } from '../components/ui/Primitives.tsx';

interface ModulePlaceholderPageProps {
  section: NavSectionDefinition;
  onBackHome: () => void;
}

export function ModulePlaceholderPage({
  section,
  onBackHome,
}: ModulePlaceholderPageProps) {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-[18px] font-medium text-[var(--text-primary)]">
            {section.label}
          </h1>
          <span className="text-[12px] text-[var(--text-muted)]">
            {section.stageLabel}
          </span>
        </div>
        <p className="text-[13px] text-[var(--text-secondary)] max-w-2xl">
          {section.summary}
        </p>
      </div>

      <div className="p-5 rounded-[6px] bg-[var(--bg-subtle)] space-y-4 max-w-2xl">
        <div className="space-y-1">
          <h2 className="text-[14px] font-medium text-[var(--text-primary)]">
            Раздел подготовлен в структуре каркаса
          </h2>
          <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
            Бизнес-логика и таблицы этого модуля будут добавлены последовательно в рамках запланированного этапа, без вымышленных данных-заглушек.
          </p>
        </div>

        {section.plannedCapabilities.length > 0 && (
          <div className="space-y-1.5 pt-1">
            <div className="text-[11px] text-[var(--text-muted)]">
              Запланированный состав раздела
            </div>
            <ul className="divide-y divide-[var(--divider)]">
              {section.plannedCapabilities.map((item) => (
                <li
                  key={item}
                  className="py-2 text-[13px] text-[var(--text-primary)]"
                >
                  {item}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="pt-1">
          <Button size="sm" variant="secondary" onClick={onBackHome}>
            Вернуться на Главную
          </Button>
        </div>
      </div>
    </div>
  );
}
