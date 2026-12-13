import React from 'react';
import { Menu, Moon, Sun } from 'lucide-react';
import type { NavSectionId } from '../../../../shared/index.ts';
import { useTheme } from '../../app/ThemeContext.tsx';
import { Button, ICON_STROKE } from '../ui/Primitives.tsx';
import { SECTION_ICONS } from './navIcons.ts';

interface TopBarProps {
  sectionId: NavSectionId;
  title: string;
  onOpenMobileMenu: () => void;
}

export function TopBar({ sectionId, title, onOpenMobileMenu }: TopBarProps) {
  const { theme, toggleTheme } = useTheme();
  const SectionIcon = SECTION_ICONS[sectionId];

  return (
    <header className="h-[var(--topbar-height)] px-4 md:px-6 flex items-center justify-between gap-4 border-b border-[var(--divider)] bg-[var(--bg-canvas)] shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenMobileMenu}
          aria-label="Открыть навигацию"
          className="md:hidden w-[var(--control-height-sm)] px-0"
        >
          <Menu className="w-4 h-4" strokeWidth={ICON_STROKE} />
        </Button>
        <SectionIcon
          className="w-[15px] h-[15px] text-[var(--nav-icon)] shrink-0"
          strokeWidth={ICON_STROKE}
        />
        <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
          {title}
        </span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={toggleTheme}
          title={theme === 'light' ? 'Переключить на тёмную тему' : 'Переключить на светлую тему'}
        >
          {theme === 'light' ? (
            <>
              <Moon className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span className="hidden sm:inline">Тёмная</span>
            </>
          ) : (
            <>
              <Sun className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span className="hidden sm:inline">Светлая</span>
            </>
          )}
        </Button>
      </div>
    </header>
  );
}
