import React, { useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { APP_VERSION } from '../../../shared/rbac.ts';
import { useAuth } from '../app/AuthContext.tsx';
import { useTheme } from '../app/ThemeContext.tsx';
import { Button, FieldInput } from '../components/ui/Primitives.tsx';

export function AuthPage() {
  const {
    requiresSetup,
    firebaseAuthEnabled,
    bootstrapError,
    bootstrapAdmin,
    login,
    loginWithGoogle,
    refreshAuth,
  } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);
    try {
      if (requiresSetup) {
        await bootstrapAdmin({ email, fullName, password });
      } else {
        await login({ email, password });
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Не удалось выполнить вход',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMessage(null);
    setSubmitting(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Не удалось войти через Google',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-full w-full flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <div className="h-11 px-5 flex items-center justify-between border-b border-[var(--divider)]">
        <span className="text-[15px] font-medium tracking-[-0.015em]">
          GUNSLINGER
        </span>
        <button
          type="button"
          onClick={toggleTheme}
          className="h-7 px-2 rounded-[5px] inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
        >
          {theme === 'light' ? (
            <>
              <Moon className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>Тёмная</span>
            </>
          ) : (
            <>
              <Sun className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>Светлая</span>
            </>
          )}
        </button>
      </div>

      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-[360px] space-y-6">
          <div className="space-y-1.5">
            <h1 className="text-[18px] font-medium text-[var(--text-primary)]">
              {requiresSetup
                ? 'Создание администратора'
                : 'Вход в GUNSLINGER ERP'}
            </h1>
            <p className="text-[13px] text-[var(--text-secondary)]">
              {requiresSetup
                ? 'Учётная запись владельца создаётся один раз и сохраняется в PostgreSQL с надёжным хешированием пароля.'
                : 'Используйте учётную запись сотрудника магазина.'}
            </p>
          </div>

          {bootstrapError && (
            <div className="p-3 rounded-[6px] bg-[var(--bg-subtle)] space-y-2">
              <p className="text-[12px] text-[var(--status-error)]">{bootstrapError}</p>
              <Button size="sm" onClick={() => void refreshAuth()}>
                Повторить проверку
              </Button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {requiresSetup && (
              <FieldInput
                id="auth-fullname"
                label="Имя и фамилия"
                type="text"
                required
                autoComplete="name"
                placeholder="Например, Алексей Смирнов"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            )}

            <FieldInput
              id="auth-email"
              label="Рабочий email"
              type="email"
              required
              autoComplete="email"
              placeholder="name@gunslinger.ru"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />

            <FieldInput
              id="auth-password"
              label="Пароль"
              type="password"
              required
              autoComplete={requiresSetup ? 'new-password' : 'current-password'}
              placeholder={requiresSetup ? 'Минимум 10 символов' : 'Введите пароль'}
              hint={
                requiresSetup
                  ? 'Пароль нигде не хранится в открытом виде (scrypt + соль).'
                  : undefined
              }
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />

            {errorMessage && (
              <p className="text-[12px] text-[var(--status-error)]">{errorMessage}</p>
            )}

            <div className="pt-1 space-y-2">
              <Button
                type="submit"
                variant="primary"
                className="w-full"
                disabled={submitting}
              >
                {submitting
                  ? 'Выполняется...'
                  : requiresSetup
                    ? 'Создать владельца и войти'
                    : 'Войти'}
              </Button>

              {firebaseAuthEnabled && (
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  disabled={submitting}
                  onClick={() => void handleGoogleSignIn()}
                >
                  {requiresSetup
                    ? 'Создать владельца через Google'
                    : 'Войти через Google'}
                </Button>
              )}
            </div>
          </form>

          <div className="pt-4 border-t border-[var(--divider)] text-[11px] text-[var(--text-muted)] tabular-nums">
            GUNSLINGER ERP · v{APP_VERSION} · Доступ только для сотрудников
          </div>
        </div>
      </div>
    </div>
  );
}
