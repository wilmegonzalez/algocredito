import { clientScopeIsAssigned } from '../../../shared/utils/client-access';
import type { StatusTone } from '../../../shared/ui/status-badge.component';
import { CASH_MOVEMENT_LABELS } from '../../../shared/utils/cash-movement-labels';
import { statusLabel } from '../../../shared/utils/ui-language';

/**
 * Supervisión de segregación de funciones (C-07, fase 3).
 *
 * Solo presentación: el servidor decide qué operaciones salen, quién hizo cada paso y la clasificación. Aquí se ponen
 * nombres a esos códigos sin sacar conclusiones nuevas. «Misma persona» no es una falta: la política vigente lo
 * permite y la pantalla lo dice.
 */
export type SodControl = 'C07A' | 'C07B' | 'C07C' | 'C07D' | 'C07E' | 'C07F' | 'C07H' | 'C07I';
export type SodClassification = 'SAME_PERSON' | 'SEPARATED' | 'INSUFFICIENT';

export interface SodActor { id: string; name: string | null; system: boolean }
export interface SodStep { step: string; actorIds: string[]; at: string | null; actors: SodActor[] }
export interface SodRow {
  control: SodControl;
  operationId: string;
  reference: string | null;
  branchId: string | null;
  branchName: string | null;
  currency: string | null;
  amount: string | null;
  occurredAt: string;
  classification: SodClassification;
  note: string;
  steps: SodStep[];
}
export interface SodResponse {
  controls: SodControl[];
  omitted: SodControl[];
  total: number;
  summary: Array<{ control: SodControl; classification: SodClassification; count: number }>;
  rows: SodRow[];
  page: number;
  limit: number;
  from: string;
  to: string;
  options?: { actors: Array<{ id: string; name: string }>; branches: Array<{ id: string; name: string }> };
}
export interface SodFilters {
  from: string;
  to: string;
  control: '' | SodControl;
  classification: '' | SodClassification;
  actorId: string;
  branchId: string;
  search: string;
}

export const SOD_CONTROLS: readonly SodControl[] = ['C07A', 'C07B', 'C07C', 'C07D', 'C07E', 'C07F', 'C07H', 'C07I'];

export const SOD_CONTROL_LABELS: Readonly<Record<SodControl, { title: string; hint: string }>> = {
  C07A: { title: 'Gasto registrado y pagado', hint: 'Quien registra un gasto y quien lo paga.' },
  C07B: { title: 'Conciliación bancaria', hint: 'Quien la abre, quien concilia sus líneas y quien la cierra.' },
  C07C: { title: 'Reapertura de período contable', hint: 'Quien cerró el período y quien lo reabrió.' },
  C07D: { title: 'Reversión del cierre del ejercicio', hint: 'Quien cerró el ejercicio y quien revirtió el cierre.' },
  C07E: { title: 'Anulación de cobro', hint: 'Quien registró el cobro y quien lo anuló.' },
  C07F: { title: 'Aprobación y desembolso', hint: 'Quien aprobó el préstamo y quien lo desembolsó.' },
  C07H: { title: 'Nómina', hint: 'Quien la calculó, quien la aprobó y quien la pagó.' },
  C07I: { title: 'Reversión de movimiento de Caja', hint: 'Quien registró el movimiento y quien lo revirtió.' }
};

export const SOD_CLASSIFICATIONS: Readonly<Record<SodClassification, { label: string; tone: StatusTone; hint: string }>> = {
  SAME_PERSON: {
    label: 'Misma persona',
    tone: 'WARNING',
    hint: 'Una misma persona hizo más de un paso. La política vigente lo permite; conviene revisarlo, no indica por sí solo una irregularidad.'
  },
  SEPARATED: {
    label: 'Funciones separadas',
    tone: 'POSITIVE',
    hint: 'Cada paso lo hizo una persona distinta o un proceso del sistema.'
  },
  INSUFFICIENT: {
    label: 'Sin evidencia suficiente',
    tone: 'NEUTRAL',
    hint: 'El registro no dice quién hizo alguno de los pasos. No se puede concluir nada.'
  }
};

export const SOD_STEP_LABELS: Readonly<Record<string, string>> = {
  REGISTERED_AND_PAID: 'Registró y pagó',
  REGISTERED: 'Registró',
  PAID: 'Pagó',
  OPENED: 'Abrió',
  MATCHED: 'Concilió',
  CLOSED: 'Cerró',
  REOPENED: 'Reabrió',
  REVERSED: 'Revirtió',
  RECORDED: 'Registró',
  VOIDED: 'Anuló',
  APPROVED: 'Aprobó',
  DISBURSED: 'Desembolsó',
  CALCULATED: 'Calculó'
};

const NOTE_LABELS: Readonly<Record<string, string>> = {
  DIRECT_BANK_PAYMENT: 'Gasto registrado como ya pagado por banco: registro y pago en un solo paso.',
  CASH_PAYMENT: 'Pagado por Caja.',
  BANK_PAYMENT: 'Pagado por banco.',
  CASH_PAYMENT_REVERSED: 'Pagado por Caja; el pago fue revertido.',
  BANK_PAYMENT_REVERSED: 'Pagado por banco; el pago fue revertido.',
  RECONCILED: 'Conciliación cerrada.',
  HARD_REOPEN: 'Se reabrió un período cerrado.',
  SOFT_REOPEN: 'Se reabrió un período en cierre blando.',
  YEAR_CLOSE_REVERSED: 'Se revirtió el cierre del ejercicio.',
  PAYMENT_VOIDED: 'Cobro anulado.',
  SYSTEM_RECORDED: 'El cobro lo registró el débito automático, un proceso del sistema.',
  AUTOMATIC_APPROVAL: 'Aprobado automáticamente por la política de la empresa, no por una persona.',
  DISBURSED: 'Préstamo desembolsado.',
  DISBURSEMENT_REVERSED: 'Desembolso revertido después.',
  NOT_PAID: 'Nómina aprobada; todavía sin pago registrado.',
  PAID: 'Nómina pagada.'
};

export function sodNoteLabel(row: Pick<SodRow, 'control' | 'note'>): string {
  if (row.control === 'C07I') {
    const label = CASH_MOVEMENT_LABELS[row.note];
    return `Movimiento de Caja: ${label ?? statusLabel(row.note)}.`;
  }
  return NOTE_LABELS[row.note] ?? statusLabel(row.note);
}

/** El servidor da referencias técnicas a períodos y ejercicios; aquí se leen como fechas. */
export function sodReferenceLabel(row: Pick<SodRow, 'reference'>): string {
  const reference = row.reference?.trim();
  if (!reference) return 'Sin referencia';
  const period = /^PERIOD (\d{4}-\d{2}-\d{2}) (\d{4}-\d{2}-\d{2})$/.exec(reference);
  if (period) return `Período ${calendarDate(period[1])} – ${calendarDate(period[2])}`;
  const year = /^FISCAL_YEAR (\d{4})$/.exec(reference);
  if (year) return `Ejercicio ${year[1]}`;
  return reference;
}

function calendarDate(value: string): string {
  const [y, m, d] = value.split('-');
  return `${d}/${m}/${y}`;
}

export function sodActorNames(item: Pick<SodStep, 'actors'>): string {
  if (!item.actors.length) return 'Sin registro';
  return item.actors.map((actor) => actor.system ? 'Proceso del sistema' : actor.name ?? 'Persona sin nombre').join(', ');
}

/** Fecha local `yyyy-MM-dd`; el servidor la interpreta en la zona de la empresa. */
export function localIsoDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Últimos treinta días, hoy incluido. */
export function defaultSodFilters(today = new Date()): SodFilters {
  const from = new Date(today);
  from.setDate(from.getDate() - 29);
  return { from: localIsoDate(from), to: localIsoDate(today), control: '', classification: '', actorId: '', branchId: '', search: '' };
}

/** Errores de filtro que se pueden decir antes de preguntar al servidor; el servidor los vuelve a comprobar. */
export function sodFilterError(filters: Pick<SodFilters, 'from' | 'to'>): string | null {
  if (!filters.from || !filters.to) return 'Indica el período: desde y hasta.';
  if (filters.to < filters.from) return 'La fecha final no puede ser anterior a la inicial.';
  const days = (Date.parse(`${filters.to}T00:00:00Z`) - Date.parse(`${filters.from}T00:00:00Z`)) / 86_400_000;
  if (days > 366) return 'El período no puede superar un año.';
  return null;
}

/** Parámetros de consulta: solo los filtros con valor. */
export function sodQueryParams(filters: SodFilters, page?: number, limit?: number): Record<string, string> {
  const params: Record<string, string> = { from: filters.from, to: filters.to };
  if (filters.control) params['controls'] = filters.control;
  if (filters.classification) params['classification'] = filters.classification;
  if (filters.actorId) params['actorId'] = filters.actorId;
  if (filters.branchId) params['branchId'] = filters.branchId;
  const search = filters.search.trim();
  if (search) params['search'] = search;
  if (page) params['page'] = String(page);
  if (limit) params['limit'] = String(limit);
  return params;
}

export interface SodSummaryCard { control: SodControl; samePerson: number; separated: number; insufficient: number; total: number }

/** Una tarjeta por control consultado, con su reparto; los controles sin operaciones también salen, en cero. */
export function sodSummaryCards(response: Pick<SodResponse, 'controls' | 'summary'>): SodSummaryCard[] {
  return response.controls.map((control) => {
    const count = (classification: SodClassification) =>
      response.summary.find((item) => item.control === control && item.classification === classification)?.count ?? 0;
    const samePerson = count('SAME_PERSON');
    const separated = count('SEPARATED');
    const insufficient = count('INSUFFICIENT');
    return { control, samePerson, separated, insufficient, total: samePerson + separated + insufficient };
  });
}

export function sodErrorMessage(code: string | undefined): string | null {
  if (code === 'SOD_COMPANY_SCOPE_REQUIRED') {
    return 'La supervisión de funciones abarca toda la empresa. Tu acceso está limitado a algunas sucursales.';
  }
  if (code === 'SOD_PORTFOLIO_SCOPE') {
    return 'La supervisión de funciones no está disponible con acceso limitado a una cartera.';
  }
  if (code === 'SOD_EXPORT_TOO_LARGE') {
    return 'El resultado tiene demasiadas operaciones para un archivo. Acota el período o los filtros.';
  }
  return null;
}

/**
 * Si la sesión puede abrir la supervisión: es de toda la empresa, así que requiere acceso a todas las sucursales y
 * ningún límite de cartera (rol COLLECTOR o el permiso `portfolio.assigned`, como en el servidor). Solo decide si se
 * ofrece el enlace; el servidor lo comprueba en cada consulta.
 */
export function sodScopeAvailable(input: { roleCode?: string | null; permissions?: readonly string[] | null; canViewAll?: boolean | null }): boolean {
  if (!input.canViewAll) return false;
  return !clientScopeIsAssigned(input.permissions);
}
