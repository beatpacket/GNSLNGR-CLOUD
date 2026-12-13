import React from 'react';
import type { NavSectionDefinition } from '../../../shared/rbac.ts';
import {
  Button,
  ListContainer,
  ListRow,
  PageHeader,
  SurfaceCard,
} from '../components/ui/Primitives.tsx';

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
      <PageHeader
        title={section.label}
        meta={section.stageLabel}
        description={section.summary}
      />

      <SurfaceCard className="p-5 space-y-4 max-w-2xl">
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
            <ListContainer>
              {section.plannedCapabilities.map((item) => (
                <ListRow key={item}>
                  <span className="text-[13px] text-[var(--text-primary)]">{item}</span>
                </ListRow>
              ))}
            </ListContainer>
          </div>
        )}

        <div className="pt-1">
          <Button size="sm" variant="secondary" onClick={onBackHome}>
            Вернуться на Главную
          </Button>
        </div>
      </SurfaceCard>
    </div>
  );
}
