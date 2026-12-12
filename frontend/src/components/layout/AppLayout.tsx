import React, { useState } from 'react';
import type { SystemOverviewResponse } from '../../../../shared/types.ts';
import { Sidebar } from './Sidebar.tsx';
import { TopBar } from './TopBar.tsx';

interface AppLayoutProps {
  activePath: string;
  pageTitle: string;
  overview: SystemOverviewResponse | null;
  onNavigate: (path: string) => void;
  children: React.ReactNode;
}

export function AppLayout({
  activePath,
  pageTitle,
  overview,
  onNavigate,
  children,
}: AppLayoutProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="h-full w-full flex overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <Sidebar
        activePath={activePath}
        onNavigate={onNavigate}
        overview={overview}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
      />
      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        <TopBar
          title={pageTitle}
          onOpenMobileMenu={() => setMobileOpen(true)}
        />
        <main className="flex-1 overflow-y-auto px-5 py-6 md:px-8 md:py-7">
          <div className="max-w-[1040px] mx-auto w-full">{children}</div>
        </main>
      </div>
    </div>
  );
}
