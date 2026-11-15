import { moneyCents } from './accounts.labels';
import type { AccountsDashboardDimension, AccountsDashboardSeriesPoint } from './accounts.models';

/**
 * Cálculos de presentación del panel de Cuentas de ahorro. Los importes llegan del servidor como texto exacto y se
 * muestran tal cual; aquí solo se usan números para dibujar escalas y proporciones, nunca para sumar dinero.
 */
export type DashboardPreset = 'MONTH' | 'DAYS30' | 'DAYS90' | 'YEAR';

export const DASHBOARD_PRESETS: ReadonlyArray<{ value: DashboardPreset; label: string }> = [
  { value: 'MONTH', label: 'Mes actual' }, { value: 'DAYS30', label: '30 días' }, { value: 'DAYS90', label: '90 días' }, { value: 'YEAR', label: '12 meses' }
];

const DAY = 86_400_000;
const iso = (date: Date) => date.toISOString().slice(0, 10);

/** Rango [desde, hasta] de un atajo, terminando en la fecha operativa (el servidor admite hasta 366 días). */
export function presetRange(today: string, preset: DashboardPreset): { from: string; to: string } {
  const end = new Date(`${today}T00:00:00Z`);
  if (preset === 'MONTH') return { from: `${today.slice(0, 8)}01`, to: today };
  const days = preset === 'DAYS30' ? 30 : preset === 'DAYS90' ? 90 : 365;
  return { from: iso(new Date(end.getTime() - (days - 1) * DAY)), to: today };
}

/** Atajo que coincide con el rango actual, para marcarlo como activo. */
export function matchingPreset(today: string, from: string, to: string): DashboardPreset | null {
  for (const preset of DASHBOARD_PRESETS) {
    const range = presetRange(today, preset.value);
    if (range.from === from && range.to === to) return preset.value;
  }
  return null;
}

/** Valor para escalar un gráfico; los importes ya vienen validados por el servidor. */
export const chartNumber = (value: string | null | undefined) => {
  const cents = moneyCents(value);
  return cents === null ? 0 : Number(cents) / 100;
};

/** Importe abreviado para los ejes (1.2 M, 35 K); el valor exacto se ve en tarjetas y tablas. */
export function compactMoney(value: number): string {
  const abs = Math.abs(value), sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)} M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1)} K`;
  return `${sign}${abs.toFixed(0)}`;
}

export const CHART_WIDTH = 640;
export const CHART_HEIGHT = 190;
const PAD_TOP = 10, PAD_BOTTOM = 10;

export interface LineChart { line: string; area: string; min: number; max: number; last: { x: number; y: number } | null; zeroY: number | null }

/** Línea y área del saldo; el eje parte del mínimo observado para que la variación se lea. */
export function lineChart(values: number[]): LineChart {
  if (!values.length) return { line: '', area: '', min: 0, max: 0, last: null, zeroY: null };
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || Math.max(Math.abs(max), 1);
  const lo = min - (max === min ? span / 2 : span * 0.08), hi = max + (max === min ? span / 2 : span * 0.08);
  const y = (value: number) => PAD_TOP + (1 - (value - lo) / (hi - lo)) * (CHART_HEIGHT - PAD_TOP - PAD_BOTTOM);
  const x = (index: number) => values.length === 1 ? CHART_WIDTH / 2 : (index / (values.length - 1)) * CHART_WIDTH;
  const points = values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`);
  const line = values.length === 1 ? `M0,${y(values[0]!).toFixed(1)} L${CHART_WIDTH},${y(values[0]!).toFixed(1)}` : `M${points.join(' L')}`;
  const area = `${line} L${CHART_WIDTH},${CHART_HEIGHT} L0,${CHART_HEIGHT} Z`;
  return { line, area, min, max, last: { x: x(values.length - 1), y: y(values.at(-1)!) }, zeroY: lo <= 0 && hi >= 0 ? y(0) : null };
}

export interface Bar { x: number; y: number; width: number; height: number; label: string }

/** Barras de una o varias series desde la línea base: positivas hacia arriba y negativas hacia abajo. */
export function barChart(series: Array<{ values: number[]; labels: string[] }>, labelOf: (index: number) => string): { groups: Bar[][]; baseline: number; max: number; min: number } {
  const count = series[0]?.values.length ?? 0;
  const all = series.flatMap(s => s.values);
  const max = Math.max(0, ...all), min = Math.min(0, ...all);
  const span = max - min || 1;
  const plot = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;
  const baseline = PAD_TOP + (max / span) * plot;
  const slot = count ? CHART_WIDTH / count : CHART_WIDTH;
  const inner = Math.max(1.5, slot * 0.72), each = inner / series.length;
  const groups = series.map((s, serie) => s.values.map((value, index) => {
    const height = Math.max(Math.abs(value) / span * plot, value === 0 ? 0 : 1.5);
    return { x: index * slot + (slot - inner) / 2 + serie * each, y: value >= 0 ? baseline - height : baseline, width: Math.max(1, each - (series.length > 1 ? 1 : 0)),
      height, label: `${labelOf(index)}: ${s.labels[index]}` };
  }));
  return { groups, baseline, max, min };
}

/** Porcentaje de cada fila sobre el total positivo (barras horizontales de distribución). */
export function shareOf(rows: AccountsDashboardDimension[]): Array<AccountsDashboardDimension & { share: number }> {
  const total = rows.reduce((sum, row) => sum + Math.max(chartNumber(row.balance), 0), 0);
  return rows.map(row => ({ ...row, share: total > 0 ? Math.max(chartNumber(row.balance), 0) / total * 100 : 0 }));
}

/** Tramo con la etiqueta de rango legible (un día o «del … al …»). */
export function pointRange(point: AccountsDashboardSeriesPoint, format: (date: string) => string): string {
  return point.start === point.end ? format(point.start) : `${format(point.start)} – ${format(point.end)}`;
}

/** Signo de un importe en texto: para colorear variaciones sin sumar nada. */
export function signOf(value: string | null | undefined): -1 | 0 | 1 {
  const cents = moneyCents(value);
  return cents === null || cents === 0n ? 0 : cents > 0n ? 1 : -1;
}
