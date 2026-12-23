import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import type { PosWorkspaceContextResponse } from '../../../shared/index.ts';
import { useAuth } from '../app/AuthContext.tsx';
import {
  Button,
  FieldSelect,
  ICON_STROKE,
  PageHeader,
  SegmentedTabs,
  StatusText,
  SurfaceCard,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api.ts';
import { PosCashierTab } from './pos/PosCashierTab.tsx';
import { PosKktAdminTab } from './pos/PosKktAdminTab.tsx';
import { PosOperationsTab } from './pos/PosOperationsTab.tsx';
import { PosShiftsTab } from './pos/PosShiftsTab.tsx';
import { formatDurationMinutes, KKT_HEALTH_META } from './pos/posFormatters.ts';

type PosTabId = 'cashier' | 'operations' | 'shifts' | 'admin';

interface PosPageProps {
  initialTab?: PosTabId;
  onNavigate?: (path: string) => void;
}

export function PosPage({ initialTab = 'cashier' }: PosPageProps) {
  const { hasPermission } = useAuth();
  const canOperatePos = hasPermission('pos.operate');
  const canManageShift = hasPermission('pos.shift.manage');
  const canReadFiscal = hasPermission('pos.fiscal.read');
  const canManageKkt = hasPermission('pos.kkt.manage');
  const canReconcileFiscal = hasPermission('pos.fiscal.reconcile');
  const canAccessAdmin = canManageKkt || canReadFiscal || canReconcileFiscal;

  const [tab, setTab] = useState<PosTabId>(() => {
    if (initialTab === 'admin' && canAccessAdmin) return 'admin';
    if (!canOperatePos && canAccessAdmin) return 'admin';
    return initialTab === 'admin' ? 'cashier' : initialTab;
  });

  useEffect(() => {
    if (initialTab === 'admin' && canAccessAdmin) {
      setTab('admin');
    }
  }, [initialTab, canAccessAdmin]);

  const [selectedRegisterId, setSelectedRegisterId] = useState<string>('');
  const [context, setContext] = useState<PosWorkspaceContextResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadContext = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getPosContext(selectedRegisterId || undefined);
      setContext(data);
      if (!selectedRegisterId && data.registers.length > 0) {
        const activeOne = data.registers.find((r) => r.openShiftId) ?? data.registers[0]!;
        setSelectedRegisterId(activeOne.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить рабочее место POS');
    } finally {
      setLoading(false);
    }
  }, [selectedRegisterId]);

  useEffect(() => {
    void loadContext();
  }, [loadContext]);

  const selectedRegister = useMemo(() => {
    if (!context) return null;
    return (
      context.registers.find((r) => r.id === selectedRegisterId) ?? context.registers[0] ?? null
    );
  }, [context, selectedRegisterId]);

  const tabOptions = useMemo(() => {
    const list: Array<{ id: PosTabId; label: string }> = [];
    if (canOperatePos) {
      list.push({ id: 'cashier', label: 'Рабочее место кассира' });
    }
    if (canOperatePos || canReadFiscal) {
      list.push({ id: 'operations', label: 'Операции и возвраты' });
    }
    if (canOperatePos || canManageShift || canReadFiscal) {
      list.push({ id: 'shifts', label: 'Кассовые смены' });
    }
    if (canAccessAdmin) {
      const qCount = context?.reconciliationQueueCount ?? 0;
      list.push({
        id: 'admin',
        label: qCount > 0 ? `ККТ и сверка (${qCount})` : 'ККТ и сверка',
      });
    }
    return list;
  }, [canOperatePos, canManageShift, canReadFiscal, canAccessAdmin, context]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Касса (POS) и ККТ"
        meta={
          selectedRegister
            ? `${selectedRegister.name} · ${selectedRegister.warehouseName ?? '—'}`
            : 'Stage 4B'
        }
        description="Операционное рабочее место кассира, кассовые смены, возвраты и fail-closed фискализация через ККТ/ОФД."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {context && context.registers.length > 1 && (
              <div className="w-52">
                <FieldSelect
                  size="sm"
                  value={selectedRegister?.id ?? ''}
                  onChange={(e) => setSelectedRegisterId(e.target.value)}
                >
                  {context.registers.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.code})
                    </option>
                  ))}
                </FieldSelect>
              </div>
            )}
            <Button variant="secondary" size="sm" onClick={() => void loadContext()} disabled={loading}>
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Обновить
            </Button>
          </div>
        }
      />

      {/* Compact operational status strip */}
      {context && (
        <div className="flex flex-wrap items-center justify-between gap-3 py-2 px-3 rounded-[var(--radius-md)] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[12.5px]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[var(--text-muted)]">Смена:</span>
              {context.activeShift ? (
                <StatusText tone={context.activeShift.isDurationExceeded ? 'error' : 'ok'}>
                  №{context.activeShift.shiftNumber} ·{' '}
                  {formatDurationMinutes(context.activeShift.durationMinutes)}
                </StatusText>
              ) : (
                <StatusText tone="neutral">Закрыта</StatusText>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[var(--text-muted)]">ККТ:</span>
              {selectedRegister?.activeKktRegistration ? (
                <StatusText
                  tone={KKT_HEALTH_META[selectedRegister.activeKktRegistration.lastHealthStatus].tone}
                >
                  {selectedRegister.activeKktRegistration.modelName} ·{' '}
                  {KKT_HEALTH_META[selectedRegister.activeKktRegistration.lastHealthStatus].label}
                </StatusText>
              ) : (
                <StatusText tone="warn">Не подключена</StatusText>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[var(--text-muted)]">Режим:</span>
              <span className="text-[var(--text-primary)] font-medium">{context.fiscalMode}</span>
            </div>
          </div>

          {canAccessAdmin && context.reconciliationQueueCount > 0 && (
            <button
              type="button"
              onClick={() => setTab('admin')}
              className="inline-flex items-center gap-1.5 text-[12px] text-[var(--status-warn)] hover:underline cursor-pointer"
            >
              <ShieldAlert className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              Требуют сверки ФН/ОФД: {context.reconciliationQueueCount}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-[var(--radius-sm)] bg-[var(--accent-rose-bg)] text-[var(--status-error)] text-[12.5px]">
          {error}
        </div>
      )}

      {/* Role-aware navigation tabs */}
      {tabOptions.length > 0 && (
        <SegmentedTabs<PosTabId> options={tabOptions} value={tab} onChange={setTab} />
      )}

      {loading && !context ? (
        <SurfaceCard variant="elevated">
          <div className="py-10 text-center text-[13px] text-[var(--text-muted)]">
            Загрузка рабочего места POS...
          </div>
        </SurfaceCard>
      ) : (
        <>
          {tab === 'cashier' && canOperatePos && (
            <PosCashierTab
              selectedRegister={selectedRegister}
              activeShift={context?.activeShift ?? null}
              canManageShift={canManageShift}
              onGoToShifts={() => setTab('shifts')}
              onCheckoutCompleted={loadContext}
            />
          )}

          {tab === 'operations' && (canOperatePos || canReadFiscal) && (
            <PosOperationsTab
              activeShift={context?.activeShift ?? null}
              canOperatePos={canOperatePos}
              canReadFiscal={canReadFiscal}
              onDataChanged={loadContext}
            />
          )}

          {tab === 'shifts' && (canOperatePos || canManageShift || canReadFiscal) && (
            <PosShiftsTab
              registers={context?.registers ?? []}
              selectedRegister={selectedRegister}
              activeShift={context?.activeShift ?? null}
              canManageShift={canManageShift}
              onShiftChanged={loadContext}
            />
          )}

          {tab === 'admin' && canAccessAdmin && (
            <PosKktAdminTab
              registers={context?.registers ?? []}
              canManageKkt={canManageKkt}
              canReconcileFiscal={canReconcileFiscal}
              onAdminChanged={loadContext}
            />
          )}
        </>
      )}
    </div>
  );
}
