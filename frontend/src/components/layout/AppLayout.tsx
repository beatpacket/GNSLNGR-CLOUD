import React, { useState } from 'react';
import type { NavSectionId } from '../../../../shared/index.ts';
import { Sidebar } from './Sidebar.tsx';
import { TopBar } from './TopBar.tsx';

interface AppLayoutProps {
  activeSectionId: NavSectionId;
  activePath: string;
  pageTitle: string;
  onNavigate: (path: string) => void;
  terminalMode?: boolean;
  standalone?: boolean;
  children: React.ReactNode;
}

export function AppLayout({
  activeSectionId,
  activePath,
  pageTitle,
  onNavigate,
  terminalMode = false,
  standalone = false,
  children,
}: AppLayoutProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const isHomeDashboard = activeSectionId === 'home' && activePath === '/';

  if (standalone) {
    return (
      <div className="h-full w-full overflow-hidden bg-white text-[#111315]">
        {children}
      </div>
    );
  }

  if (terminalMode) {
    return (
      <div className="h-full w-full flex overflow-hidden bg-white text-[#111315]">
        <Sidebar
          activePath={activePath}
          onNavigate={onNavigate}
          mobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
          collapsed
        />
        <main className="flex-1 min-w-0 h-full overflow-hidden bg-white text-[#111315]">
          {children}
        </main>
      </div>
    );
  }

  return (
    <div className="h-full w-full flex overflow-hidden bg-[var(--bg-shell)] text-[var(--text-primary)]">
      <Sidebar
        activePath={activePath}
        onNavigate={onNavigate}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
      />
      <div className="flex-1 min-w-0 h-full md:py-2 md:pr-2 md:pl-0 flex flex-col">
        <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden bg-[var(--bg-canvas)] md:rounded-[var(--radius-sheet)] md:border md:border-[var(--border-subtle)] md:shadow-[var(--shadow-sheet)]">
          <TopBar
            sectionId={activeSectionId}
            title={pageTitle}
            onOpenMobileMenu={() => setMobileOpen(true)}
            onNavigate={onNavigate}
          />
          <main
            className={`flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6 lg:px-8 lg:py-7 ${
              isHomeDashboard ? 'bg-[#f8f9fa] dark:bg-[#0f1115]' : ''
            }`}
          >
            <div className="max-w-[var(--page-max-width)] mx-auto w-full">{children}</div>
          </main>
        </div>
      </div>
    </div>
  );
}
