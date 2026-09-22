const MONTH_NAMES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre'
] as const;

function isLeapYear(year: number): boolean {
  return year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
}

export function monthlyPeriod(month: string): {
  startsOn: string;
  endsOn: string;
} {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return { startsOn: '', endsOn: '' };
  }
  const [yearText, monthText] = month.split('-');
  const year = Number(yearText);
  const monthNumber = Number(monthText);
  const days = [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31
  ];
  const lastDay = days[monthNumber - 1] ?? 31;
  return {
    startsOn: `${month}-01`,
    endsOn: `${month}-${String(lastDay).padStart(2, '0')}`
  };
}

export function monthLabel(month: string): string {
  const normalized = month.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(normalized)) return month;
  const [year, monthText] = normalized.split('-');
  const name = MONTH_NAMES[Number(monthText) - 1];
  return name ? `${name} de ${year}` : month;
}

export function calendarDateLabel(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const [year, month, day] = date.split('-');
  const name = MONTH_NAMES[Number(month) - 1];
  return name ? `${Number(day)} de ${name.toLowerCase()} de ${year}` : date;
}

export { MONTH_NAMES };

/**
 * Suma días a una fecha civil `AAAA-MM-DD` sin pasar por la zona horaria
 * del navegador: se opera en UTC sobre la fecha y se vuelve a texto.
 */
export function shiftCalendarDate(date: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const base = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(base)) return date;
  return new Date(base + days * 86_400_000).toISOString().slice(0, 10);
}
