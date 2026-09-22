import {
  LucideArchive as Archive,
  LucideArrowLeftRight as ArrowLeftRight,
  LucideArrowRightLeft as ArrowRightLeft,
  LucideBadgeCheck as BadgeCheck,
  LucideBanknoteArrowDown as BanknoteArrowDown,
  LucideCalendarCheck as CalendarCheck,
  LucideCalendarClock as CalendarClock,
  LucideCalendarRange as CalendarRange,
  LucideChartColumn as ChartColumn,
  LucideChartNoAxesCombined as ChartNoAxesCombined,
  LucideCircleDollarSign as CircleDollarSign,
  LucideClipboardClock as ClipboardClock,
  LucideFileChartColumn as FileChartColumn,
  LucideHandCoins as HandCoins,
  LucideLandmark as Landmark,
  LucideLayoutDashboard as LayoutDashboard,
  LucideListTree as ListTree,
  LucideReceiptText as ReceiptText,
  LucideScale as Scale,
  LucideTriangleAlert as TriangleAlert,
  LucideUserCheck as UserCheck,
  LucideUserRoundX as UserRoundX,
  LucideUsers as Users,
  LucideUsersRound as UsersRound,
  LucideWalletCards as WalletCards
} from '@lucide/angular';
import type { LucideIconInput } from '@lucide/angular';

/**
 * Traduce el nombre de icono que publica el catálogo a su componente.
 *
 * El servidor envía un nombre en kebab-case —`wallet-cards`— porque es el
 * mismo dato que consume la aplicación móvil, que dibuja con otra librería.
 * Este mapa es la parte web de esa traducción.
 *
 * Es explícito, no dinámico, a propósito: importar iconos por nombre en
 * tiempo de ejecución obliga a empaquetar los mil y pico de Lucide. Aquí
 * viajan solo los veinticinco que el catálogo usa de verdad.
 */
const ICONS: Record<string, LucideIconInput> = {
  'archive': Archive,
  'arrow-left-right': ArrowLeftRight,
  'arrow-right-left': ArrowRightLeft,
  'badge-check': BadgeCheck,
  'banknote-arrow-down': BanknoteArrowDown,
  'calendar-check': CalendarCheck,
  'calendar-clock': CalendarClock,
  'calendar-range': CalendarRange,
  'chart-column': ChartColumn,
  'chart-no-axes-combined': ChartNoAxesCombined,
  'circle-dollar-sign': CircleDollarSign,
  'clipboard-clock': ClipboardClock,
  'hand-coins': HandCoins,
  'landmark': Landmark,
  'layout-dashboard': LayoutDashboard,
  'list-tree': ListTree,
  'receipt-text': ReceiptText,
  'scale': Scale,
  'triangle-alert': TriangleAlert,
  'user-check': UserCheck,
  'user-round-x': UserRoundX,
  'users': Users,
  'users-round': UsersRound,
  'wallet-cards': WalletCards
};

/**
 * Icono de un reporte.
 *
 * Si el servidor publica un reporte nuevo con un icono que esta versión del
 * cliente no conoce, se dibuja uno genérico en lugar de un hueco: un reporte
 * sin icono sigue siendo utilizable, una tarjeta rota no.
 */
export function reportIconFor(name: string): LucideIconInput {
  return ICONS[name] ?? FileChartColumn;
}
