import React, { useState } from 'react';
import { RefreshCw, Play } from 'lucide-react';
import type { SystemOverviewResponse } from '../../../shared/types.ts';
import { useAuth } from '../app/AuthContext.tsx';
import {
  Button,
  ICON_STROKE,
  InteractiveCard,
  KeyValueRow,
  ListContainer,
  PageHeader,
  SectionTitle,
  StatusText,
} from '../components/ui/Primitives.tsx';
import { apiClient } from '../services/api.ts';

interface HomePageProps {
  overview: SystemOverviewResponse | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onNavigate: (path: string) => void;
}

const CONTOUR_PLACEHOLDERS = [
  {
    title: 'Товары и каталог',
    path: '/products',
    stage: 'Этап 1',
    description:
      'Учётные карточки, категории, штрихкоды и зеркалирование фотографий появятся после подключения импорта CloudShop.',
  },
  {
    title: 'Склад и остатки',
    path: '/inventory',
    stage: 'Этап 1 / 4',
    description:
      'Начальный снимок остатков, неизменяемый журнал движений и сверка расхождений подключаются на Этапе 1.',
  },
  {
    title: 'Продажи и онлайн-заказы',
    path: '/sales',
    stage: 'Этап 1 / 3',
    description:
      'История розничных чеков и возвратов импортируется на Этапе 1; приём онлайн-заказов и резервы — на Этапе 3.',
  },
  {
    title: 'Аналитика и контроль',
    path: '/analytics',
    stage: 'Этап 1 / 2',
    description:
      'Показатели спроса, оборачиваемости, сезонности и достоверности данных будут рассчитываться только на реальных данных ERP.',
  },
] as const;

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function HomePage({
  overview,
  loading,
  onRefresh,
  onNavigate,
}: HomePageProps) {
  const { user, hasPermission } = useAuth();
  const [enqueueing, setEnqueueing] = useState(false);
  const [jobFeedback, setJobFeedback] = useState<string | null>(null);

  const handleEnqueueTestJob = async () => {
    setEnqueueing(true);
    setJobFeedback(null);
    try {
      const res = await apiClient.enqueueTestJob('Проверка очереди с главной страницы');
      setJobFeedback(`Задача ${res.id.slice(0, 8)} поставлена в очередь`);
      await onRefresh();
    } catch (err) {
      setJobFeedback(
        err instanceof Error ? err.message : 'Не удалось поставить задачу',
      );
    } finally {
      setEnqueueing(false);
    }
  };

  return (
    <div className="space-y-7">
      <PageHeader
        title="Главная"
        description="Базовый каркас GUNSLINGER ERP. Техническое состояние подключений, фоновых процессов и учётной записи."
        action={
          <Button
            size="sm"
            variant="secondary"
            disabled={loading}
            onClick={() => void onRefresh()}
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              strokeWidth={ICON_STROKE}
            />
            <span>Обновить</span>
          </Button>
        }
      />

      <section className="space-y-1">
        <SectionTitle
          title="Состояние системы"
          meta={overview ? `Среда: ${overview.environment} · v${overview.version}` : undefined}
        />
        <ListContainer>
          <KeyValueRow
            label="База данных"
            value={
              overview ? (
                overview.database.connected ? (
                  <StatusText tone="ok">PostgreSQL подключена</StatusText>
                ) : (
                  <StatusText tone="error">Нет подключения</StatusText>
                )
              ) : (
                <span className="text-[var(--text-muted)]">Проверка...</span>
              )
            }
            meta={
              overview?.database.latencyMs !== null && overview?.database.latencyMs !== undefined
                ? `Отклик ${overview.database.latencyMs} мс`
                : undefined
            }
          />

          <KeyValueRow
            label="Фоновый Worker"
            value={
              overview ? (
                overview.worker.status === 'online' ? (
                  <StatusText tone="ok">
                    Онлайн ({overview.worker.activeWorkers})
                  </StatusText>
                ) : (
                  <StatusText tone="warn">Офлайн (запускается отдельным процессом)</StatusText>
                )
              ) : (
                <span className="text-[var(--text-muted)]">Проверка...</span>
              )
            }
            meta={
              overview
                ? `Очередь: ${overview.worker.queuePending} в работе · ${overview.worker.queueCompleted} выполнено${
                    overview.worker.lastHeartbeatAt
                      ? ` · heartbeat ${formatDateTime(overview.worker.lastHeartbeatAt)}`
                      : ''
                  }`
                : undefined
            }
            action={
              hasPermission('settings.manage') ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={enqueueing}
                  onClick={() => void handleEnqueueTestJob()}
                >
                  <Play className="w-3 h-3" strokeWidth={ICON_STROKE} />
                  <span>Тестовая задача</span>
                </Button>
              ) : undefined
            }
          />

          <KeyValueRow
            label="Интеграция CloudShop"
            value={
              <StatusText tone="neutral">
                {overview?.cloudshop.label ?? 'Ожидает настройки'}
              </StatusText>
            }
            meta={overview?.cloudshop.mode ?? 'READ ONLY (запланировано на Этапе 1)'}
          />

          <KeyValueRow
            label="Файловое хранилище"
            value={
              <span>
                {overview?.storage.label ?? 'Проверка...'}
              </span>
            }
            meta={overview ? `StorageAdapter (${overview.storage.driver})` : undefined}
          />

          <KeyValueRow
            label="Пользователь"
            value={
              user ? (
                <span>
                  {user.fullName}{' '}
                  <span className="text-[var(--text-muted)]">· {user.email}</span>
                </span>
              ) : (
                '—'
              )
            }
            meta={
              user
                ? `${user.roles.map((r) => r.name).join(', ')} · вход ${formatDateTime(user.lastLoginAt)}`
                : undefined
            }
          />
        </ListContainer>

        {jobFeedback && (
          <p className="pt-1.5 text-[12px] text-[var(--text-secondary)]">
            {jobFeedback}
          </p>
        )}
      </section>

      <section className="space-y-3">
        <SectionTitle
          title="Рабочие контуры ERP"
          meta="Без вымышленных показателей до подключения реального импорта"
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {CONTOUR_PLACEHOLDERS.map((block) => (
            <InteractiveCard
              key={block.path}
              onClick={() => onNavigate(block.path)}
              className="space-y-1.5"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-medium text-[var(--text-primary)]">
                  {block.title}
                </span>
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                  {block.stage}
                </span>
              </span>
              <span className="block text-[12px] text-[var(--text-secondary)] leading-relaxed">
                {block.description}
              </span>
            </InteractiveCard>
          ))}
        </div>
      </section>
    </div>
  );
}
