import React from 'react';
import {
  Activity,
  AlertCircle,
  BarChart2,
  Bell,
  Boxes,
  FileText,
  Globe,
  Home,
  Landmark,
  LayoutDashboard,
  Package,
  Plug,
  Receipt,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
  Store,
  Truck,
  UserCheck,
  Users,
  Wallet,
} from 'lucide-react';
import type { NavSectionId } from '../../../../shared/index.ts';

export type SectionIconComponent = React.ComponentType<{
  className?: string;
  strokeWidth?: number;
}>;

export const SECTION_ICONS: Record<NavSectionId, SectionIconComponent> = {
  home: Home,
  dashboard: LayoutDashboard,
  events: Activity,
  notifications: Bell,
  products: Package,
  inventory: Boxes,
  purchases: ShoppingBag,
  sales: Receipt,
  site: Globe,
  pos: Store,
  'missed-demand': AlertCircle,
  customers: Users,
  suppliers: Truck,
  finance: Wallet,
  taxes: Landmark,
  analytics: BarChart2,
  documents: FileText,
  employees: UserCheck,
  integrations: Plug,
  'pos-settings': SlidersHorizontal,
  settings: Settings,
};
