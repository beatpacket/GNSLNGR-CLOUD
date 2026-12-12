import React from 'react';
import { LogOut, Menu, Moon, Sun } from 'lucide-react';
import { useAuth } from '../../app/AuthContext.tsx';
import { useTheme } from '../../app/ThemeContext.tsx';

interface TopBarProps {
  title: string;
  onOpenMobileMenu: () => void;
}

export function TopBar({ title, onOpenMobileMenu }: TopBarProps) {
  const { theme, toggleTheme } = useTheme();
  const { user, logout } = useAuth();

  const primaryRole = user?.roles[0]?.name ?? 'Сотрудник';

  return (
    <header className="h-11 px-4 md:px-6 flex items-center justify-between gap-4 border-b border-[var(--divider)] bg-[var(--bg-canvas)] shrink-0">
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Открыть навигацию"
          className="md:hidden h-7 w-7 inline-flex items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <Menu className="w-4 h-4" strokeWidth={1.6} />
        </button>
        <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
          {title}
        </span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'light' ? 'Переключить на тёмную тему' : 'Переключить на светлую тему'}
          className="h-7 px-2 rounded-[5px] inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors duration-100 whitespace-nowrap shrink-0 cursor-pointer"
        >
          {theme === 'light' ? (
            <>
              <Moon className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span className="hidden sm:inline">Тёмная</span>
            </>
          ) : (
            <>
              <Sun className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span className="hidden sm:inline">Светлая</span>
            </>
          )}
        </button>

        {user && (
          <>
            <span className="text-[var(--text-muted)] text-[12px] hidden sm:inline" aria-hidden="true">
              ·
            </span>
            <div className="hidden sm:flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] max-w-[220px]">
              <span className="truncate text-[var(--text-primary)]">{user.fullName}</span>
              <span className="text-[var(--text-muted)] truncate">({primaryRole})</span>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              title="Выйти из системы"
              className="h-7 px-2 rounded-[5px] inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors duration-100 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span className="hidden sm:inline">Выйти</span>
            </button>
          </>
        )}
      </div>
    </header>
  );
}
