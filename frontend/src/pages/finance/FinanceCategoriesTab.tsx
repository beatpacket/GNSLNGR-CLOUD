import React, { useCallback, useEffect, useState } from 'react';
import { Archive, Plus } from 'lucide-react';
import type {
  FinancialCategoryDto,
  FinancialCategoryGroup,
  FinancialCategoryKind,
} from '../../../../shared/finance-stage4c.ts';
import {
  Button,
  DataTable,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  SectionTitle,
  StatusText,
  SurfaceCard,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';
import { CATEGORY_GROUP_LABELS, CATEGORY_KIND_LABELS } from './financeFormatters.ts';

interface FinanceCategoriesTabProps {
  canManage: boolean;
  onDataChanged: () => void;
}

export function FinanceCategoriesTab({ canManage, onDataChanged }: FinanceCategoriesTabProps) {
  const [categories, setCategories] = useState<FinancialCategoryDto[]>([]);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<FinancialCategoryKind>('expense');
  const [categoryGroup, setCategoryGroup] = useState<FinancialCategoryGroup>('operating_expense');
  const [isOperating, setIsOperating] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.listFinanceCategories({ includeArchived });
      setCategories(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить справочник статей');
    } finally {
      setLoading(false);
    }
  }, [includeArchived]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.createFinanceCategory({
        code: code.trim(),
        name: name.trim(),
        kind,
        categoryGroup,
        isOperating,
      });
      setNotice(`Статья «${name.trim()}» добавлена.`);
      setShowCreate(false);
      setCode('');
      setName('');
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка создания статьи');
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async (cat: FinancialCategoryDto) => {
    setError(null);
    try {
      await apiClient.archiveFinanceCategory(cat.id, cat.version);
      setNotice(`Статья «${cat.name}» архивирована.`);
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось архивировать статью');
    }
  };

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Справочник финансовых статей"
        meta={`Статей: ${categories.length}`}
        action={
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
              />
              Показать архивные
            </label>
            {canManage && (
              <Button size="sm" variant="primary" onClick={() => setShowCreate((v) => !v)}>
                <Plus className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                {showCreate ? 'Скрыть форму' : 'Новая статья'}
              </Button>
            )}
          </div>
        }
      />

      {error && (
        <SurfaceCard padding="sm" tone="rose">
          <p className="text-[12.5px] text-[var(--status-error)]">{error}</p>
        </SurfaceCard>
      )}
      {notice && (
        <SurfaceCard padding="sm" tone="green">
          <p className="text-[12.5px] text-[var(--status-ok)]">{notice}</p>
        </SurfaceCard>
      )}

      {showCreate && canManage && (
        <SurfaceCard variant="elevated">
          <form onSubmit={handleCreate} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <FieldInput
                label="Код статьи"
                placeholder="delivery_cdek"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
              />
              <FieldInput
                label="Название"
                placeholder="Доставка СДЭК"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
              <FieldSelect
                label="Тип"
                value={kind}
                onChange={(e) => setKind(e.target.value as FinancialCategoryKind)}
              >
                <option value="expense">Расход / Выплата</option>
                <option value="income">Доход / Поступление</option>
              </FieldSelect>
              <FieldSelect
                label="Группа"
                value={categoryGroup}
                onChange={(e) => setCategoryGroup(e.target.value as FinancialCategoryGroup)}
              >
                <option value="operating_expense">Операционные расходы</option>
                <option value="operating_income">Операционные доходы</option>
                <option value="acquiring_fee">Комиссии эквайринга</option>
                <option value="settlement">Взаиморасчёты</option>
                <option value="other_income">Прочие доходы</option>
                <option value="other_expense">Прочие расходы</option>
              </FieldSelect>
            </div>
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={isOperating}
                  onChange={(e) => setIsOperating(e.target.checked)}
                />
                Операционная статья (участвует в операционном результате)
              </label>
              <div className="flex gap-2">
                <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>
                  Отмена
                </Button>
                <Button type="submit" variant="primary" disabled={submitting}>
                  {submitting ? 'Сохранение...' : 'Создать статью'}
                </Button>
              </div>
            </div>
          </form>
        </SurfaceCard>
      )}

      <DataTable
        headers={
          <>
            <TableHeadCell>Код и название</TableHeadCell>
            <TableHeadCell>Тип</TableHeadCell>
            <TableHeadCell>Группа</TableHeadCell>
            <TableHeadCell align="right">Использований</TableHeadCell>
            <TableHeadCell>Статус</TableHeadCell>
            {canManage && <TableHeadCell align="right">Действия</TableHeadCell>}
          </>
        }
      >
        {loading ? (
          <TableEmptyRow colSpan={canManage ? 6 : 5}>Загрузка статей...</TableEmptyRow>
        ) : categories.length === 0 ? (
          <TableEmptyRow colSpan={canManage ? 6 : 5}>Финансовые статьи не найдены.</TableEmptyRow>
        ) : (
          categories.map((cat) => (
            <TableRow key={cat.id}>
              <TableCell emphasis>
                <div>{cat.name}</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {cat.code} {cat.isSystem ? '· системная' : ''}
                </div>
              </TableCell>
              <TableCell>
                <StatusText tone={cat.kind === 'income' ? 'ok' : 'neutral'}>
                  {CATEGORY_KIND_LABELS[cat.kind]}
                </StatusText>
              </TableCell>
              <TableCell tone="secondary">{CATEGORY_GROUP_LABELS[cat.categoryGroup]}</TableCell>
              <TableCell align="right" tabular tone="secondary">
                {cat.usageCount}
              </TableCell>
              <TableCell>
                <StatusText tone={cat.isActive ? 'ok' : 'neutral'}>
                  {cat.isActive ? 'Активна' : 'Архив'}
                </StatusText>
              </TableCell>
              {canManage && (
                <TableCell align="right">
                  {!cat.isSystem && cat.isActive ? (
                    <Button size="sm" variant="ghost" onClick={() => void handleArchive(cat)}>
                      <Archive className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      В архив
                    </Button>
                  ) : (
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {cat.isSystem ? 'Защищена' : '—'}
                    </span>
                  )}
                </TableCell>
              )}
            </TableRow>
          ))
        )}
      </DataTable>
    </div>
  );
}
