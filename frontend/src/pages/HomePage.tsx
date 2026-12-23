import React from 'react';
import { HomeDashboardMockup } from '../components/home/HomeDashboardMockup.tsx';

interface HomePageProps {
  onNavigate: (path: string) => void;
}

export function HomePage({ onNavigate }: HomePageProps) {
  return <HomeDashboardMockup onNavigate={onNavigate} />;
}
