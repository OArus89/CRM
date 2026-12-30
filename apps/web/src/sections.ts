import { ru } from '@motoservice/i18n';
import {
  CalendarDays,
  ChartColumn,
  ClipboardList,
  House,
  Motorbike,
  Package,
  Settings,
  ShoppingCart,
  Users,
  Wallet,
  Warehouse,
} from 'lucide-react';

/** The menu of spec §4, in its order: where each section is, its name and its icon. */
export const SECTIONS = [
  { path: '/', label: ru.app.sections.home, icon: House },
  { path: '/work-orders', label: ru.app.sections.workOrders, icon: ClipboardList },
  { path: '/calendar', label: ru.app.sections.calendar, icon: CalendarDays },
  { path: '/clients', label: ru.app.sections.clients, icon: Users },
  { path: '/vehicles', label: ru.app.sections.vehicles, icon: Motorbike },
  { path: '/inventory', label: ru.app.sections.inventory, icon: Package },
  { path: '/sales', label: ru.app.sections.sales, icon: ShoppingCart },
  { path: '/storage', label: ru.app.sections.storage, icon: Warehouse },
  { path: '/finance', label: ru.app.sections.finance, icon: Wallet },
  { path: '/reports', label: ru.app.sections.reports, icon: ChartColumn },
  { path: '/settings', label: ru.app.sections.settings, icon: Settings },
] as const;
