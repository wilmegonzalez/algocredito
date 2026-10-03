import {
  LucideArrowLeftRight as ArrowLeftRight,
  LucideBookOpen as BookOpen,
  LucideCalendarClock as CalendarClock,
  LucideCircleAlert as CircleAlert,
  LucideCoins as Coins,
  LucideFileDown as FileDown,
  LucideFolderTree as FolderTree,
  LucideLockKeyhole as LockKeyhole,
  LucidePenLine as PenLine,
  LucideReceipt as Receipt,
  LucideScanSearch as ScanSearch,
  LucideScrollText as ScrollText,
  LucideWaypoints as Waypoints
} from '@lucide/angular';

export const ACCOUNTING_GROUPS = [
  { id: 'configuracion', label: 'Configuración', title: 'Configuración contable', icon: FolderTree, tabs: [
    { id: 'CUENTAS', label: 'Plan de cuentas', description: 'Configuración y catálogo', icon: FolderTree },
    { id: 'MAPEO', label: 'Mapeo', description: 'Operaciones y reglas', icon: Waypoints },
    { id: 'PERIODOS', label: 'Períodos', description: 'Apertura y cierre', icon: CalendarClock }
  ] },
  { id: 'registros', label: 'Registros', title: 'Registros contables', icon: PenLine, tabs: [
    { id: 'ASIENTOS', label: 'Asientos manuales', description: 'Ajustes y saldos de apertura', icon: PenLine },
    { id: 'CARTERA', label: 'Cartera', description: 'Devengo, provisión y castigos', icon: Coins },
    { id: 'OPERACIONES', label: 'Operaciones', description: 'Bancos, gastos y conciliación', icon: ArrowLeftRight }
  ] },
  { id: 'consultas', label: 'Consultas', title: 'Consultas contables', icon: BookOpen, tabs: [
    { id: 'LIBRO', label: 'Libros', description: 'Balance, mayor y diario', icon: BookOpen },
    { id: 'ESTADOS', label: 'Estados financieros', description: 'Situación, resultados, patrimonio y flujo', icon: ScrollText },
    { id: 'REPORTES', label: 'Reportes', description: 'Resumen y exportación', icon: FileDown }
  ] },
  { id: 'control', label: 'Control y cierre', title: 'Control y cierre contable', icon: ScanSearch, tabs: [
    { id: 'SIN_CONTABILIZAR', label: 'Requiere atención', description: 'Operaciones pendientes', icon: CircleAlert },
    { id: 'CONTROL', label: 'Control', description: 'Cobertura y conciliaciones', icon: ScanSearch },
    { id: 'FISCAL', label: 'Fiscal DGII', description: 'NCF/e-CF, 606–609 e IR-2', icon: Receipt },
    { id: 'CIERRE', label: 'Cierre', description: 'Cierre anual, adopción y auditoría', icon: LockKeyhole }
  ] }
] as const;

export type AccountingGroupId = (typeof ACCOUNTING_GROUPS)[number]['id'];
export type AccountingTab = (typeof ACCOUNTING_GROUPS)[number]['tabs'][number]['id'];

export function accountingGroupForTab(value: string | null) {
  return ACCOUNTING_GROUPS.find((group) => group.tabs.some((tab) => tab.id === value));
}
