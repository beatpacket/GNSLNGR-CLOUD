import React from 'react';
import {
  AlertCircle,
  BarChart2,
  Boxes,
  FileText,
  Globe,
  Home,
  Landmark,
  Package,
  Plug,
  Receipt,
  Settings,
  ShoppingBag,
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
  settings: Settings,
};
