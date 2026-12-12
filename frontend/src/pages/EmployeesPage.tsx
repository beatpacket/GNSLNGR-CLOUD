import React, { useEffect, useState } from 'react';
import { SYSTEM_ROLES, type EmployeeSummary } from '../../../shared/index.ts';
import { SectionTitle, StatusText } from '../components/ui/Primitives.tsx';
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
    <div className="space-y-8">
      <div className="space-y-1">
        <h1 className="text-[18px] font-medium text-[var(--text-primary)]">
          Сотрудники
        </h1>
        <p className="text-[13px] text-[var(--text-secondary)]">
          Учётные записи сотрудников ERP и базовая ролевая модель. Авторизация покупателей сайта хранится отдельно на стороне интернет-магазина.
        </p>
      </div>

      <section>
        <SectionTitle
          title="Учётные записи"
          meta={`${employees.length} записей`}
        />

        {error && (
          <p className="text-[12px] text-[var(--status-error)] py-2">{error}</p>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[var(--divider)] text-[11px] text-[var(--text-muted)]">
                <th className="py-2 pr-4 font-normal">Сотрудник</th>
                <th className="py-2 pr-4 font-normal">Email</th>
                <th className="py-2 pr-4 font-normal">Роль</th>
                <th className="py-2 pr-4 font-normal">Статус</th>
                <th className="py-2 text-right font-normal">Последний вход</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--divider)]">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-3 text-[12px] text-[var(--text-muted)]">
                    Загрузка списка сотрудников...
                  </td>
                </tr>
              ) : employees.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-3 text-[12px] text-[var(--text-muted)]">
                    Сотрудники пока не добавлены.
                  </td>
                </tr>
              ) : (
                employees.map((emp) => (
                  <tr
                    key={emp.id}
                    className="h-[34px] hover:bg-[var(--bg-subtle)] transition-colors duration-100"
                  >
                    <td className="py-1.5 pr-4 text-[13px] font-medium text-[var(--text-primary)] whitespace-nowrap">
                      {emp.fullName}
                    </td>
                    <td className="py-1.5 pr-4 text-[13px] text-[var(--text-secondary)] whitespace-nowrap">
                      {emp.email}
                    </td>
                    <td className="py-1.5 pr-4 text-[13px] text-[var(--text-secondary)] whitespace-nowrap">
                      {emp.roles.map((r) => r.name).join(', ') || 'Без роли'}
                    </td>
                    <td className="py-1.5 pr-4 whitespace-nowrap">
                      {emp.isActive ? (
                        <StatusText tone="ok">Активен</StatusText>
                      ) : (
                        <StatusText tone="neutral">Отключён</StatusText>
                      )}
                    </td>
                    <td className="py-1.5 text-right text-[12px] text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                      {formatDate(emp.lastLoginAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <SectionTitle
          title="Системные роли доступа"
          meta={`${SYSTEM_ROLES.length} ролей`}
        />
        <div className="divide-y divide-[var(--divider)]">
          {SYSTEM_ROLES.map((role) => (
            <div
              key={role.code}
              className="min-h-[34px] py-1.5 flex items-center justify-between gap-4"
            >
              <span className="text-[13px] text-[var(--text-primary)]">{role.name}</span>
              <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                {role.code}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
