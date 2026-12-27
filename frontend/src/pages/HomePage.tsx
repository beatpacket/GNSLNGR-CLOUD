import React from 'react';
import { HomeDashboard } from '../components/home/HomeDashboard.tsx';

interface HomePageProps {
  onNavigate: (path: string) => void;
}

export function HomePage({ onNavigate }: HomePageProps) {
  return <HomeDashboard onNavigate={onNavigate} />;
}

