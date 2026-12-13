import React, { useEffect, useState } from 'react';
import { SYSTEM_ROLES, type EmployeeSummary } from '../../../shared/index.ts';
import {
  DataTable,
  ListContainer,
  ListRow,
  PageHeader,
  SectionTitle,
  StatusText,
  TableCell,
  TableEmptyRow,
  TableHeadCell,
  TableRow,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api.ts';

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function EmployeesPage() {
  const [employees, setEmployees] = useState<EmployeeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiClient
      .getEmployees()
      .then((res) => {
        if (active) setEmployees(res.items);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Не удалось загрузить сотрудников');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-7">
      <PageHeader
        title="Сотрудники"
        description="Учётные записи сотрудников ERP и базовая ролевая модель. Авторизация покупателей сайта хранится отдельно на стороне интернет-магазина."
      />

      <section className="space-y-1">
        <SectionTitle
          title="Учётные записи"
          meta={`${employees.length} записей`}
        />

        {error && (
          <p className="text-[12px] text-[var(--status-error)] py-2">{error}</p>
        )}

        <DataTable
          headers={
            <>
              <TableHeadCell>Сотрудник</TableHeadCell>
              <TableHeadCell>Email</TableHeadCell>
              <TableHeadCell>Роль</TableHeadCell>
              <TableHeadCell>Статус</TableHeadCell>
              <TableHeadCell align="right">Последний вход</TableHeadCell>
            </>
          }
        >
          {loading ? (
            <TableEmptyRow colSpan={5}>Загрузка списка сотрудников...</TableEmptyRow>
          ) : employees.length === 0 ? (
            <TableEmptyRow colSpan={5}>Сотрудники пока не добавлены.</TableEmptyRow>
          ) : (
            employees.map((emp) => (
              <TableRow key={emp.id}>
                <TableCell emphasis>{emp.fullName}</TableCell>
                <TableCell tone="secondary">{emp.email}</TableCell>
                <TableCell tone="secondary">
                  {emp.roles.map((r) => r.name).join(', ') || 'Без роли'}
                </TableCell>
                <TableCell>
                  {emp.isActive ? (
                    <StatusText tone="ok">Активен</StatusText>
                  ) : (
                    <StatusText tone="neutral">Отключён</StatusText>
                  )}
                </TableCell>
                <TableCell align="right" tone="muted" tabular>
                  {formatDate(emp.lastLoginAt)}
                </TableCell>
              </TableRow>
            ))
          )}
        </DataTable>
      </section>

      <section className="space-y-1">
        <SectionTitle
          title="Системные роли доступа"
          meta={`${SYSTEM_ROLES.length} ролей`}
        />
        <ListContainer>
          {SYSTEM_ROLES.map((role) => (
            <ListRow key={role.code}>
              <span className="text-[13px] text-[var(--text-primary)]">{role.name}</span>
              <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                {role.code}
              </span>
            </ListRow>
          ))}
        </ListContainer>
      </section>
    </div>
  );
}
