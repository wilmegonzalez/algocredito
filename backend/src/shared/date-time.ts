export class InvalidDateValueError extends Error {
  readonly status = 400;
  readonly code = 'INVALID_DATE';
  readonly details: Record<string, unknown>;

  constructor(field: string, message = 'La fecha enviada no es válida.') {
    super(message);
    this.name = 'InvalidDateValueError';
    this.details = { field };
  }
}

const ISO_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIsoInstant(value: unknown, field = 'date'): Date {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) {
    throw new InvalidDateValueError(
      field,
      'La fecha debe usar ISO 8601 e incluir la zona horaria, por ejemplo 2026-10-24T14:30:00-04:00.'
    );
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new InvalidDateValueError(field);
  }
  return parsed;
}

export function normalizeIsoInstant(value: unknown, field = 'date'): string {
  return parseIsoInstant(value, field).toISOString();
}

export function parseIsoDate(value: unknown, field = 'date'): string {
  if (typeof value !== 'string') throw new InvalidDateValueError(field);
  const match = ISO_DATE.exec(value);
  if (!match) throw new InvalidDateValueError(field, 'La fecha debe usar el formato YYYY-MM-DD.');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year
    || parsed.getUTCMonth() !== month - 1
    || parsed.getUTCDate() !== day
  ) {
    throw new InvalidDateValueError(field);
  }
  return value;
}

export function dateInTimeZone(at: Date, timeZone: string): string {
  if (!Number.isFinite(at.getTime())) throw new InvalidDateValueError('operationalDate');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(at);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

export function isOverdueDate(
  dueDate: string,
  outstandingAmount: number,
  operationalDate: string
): boolean {
  const due = parseIsoDate(dueDate, 'dueDate');
  const operational = parseIsoDate(operationalDate, 'operationalDate');
  return outstandingAmount > 0.001 && operational > due;
}

export function addCalendarPeriod(
  value: string,
  frequency: 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY'
): string {
  const date = parseIsoDate(value);
  const [yearText, monthText, dayText] = date.split('-') as [string, string, string];
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (frequency !== 'MONTHLY') {
    const next = new Date(Date.UTC(year, month - 1, day));
    next.setUTCDate(next.getUTCDate() + (frequency === 'WEEKLY' ? 7 : 14));
    return next.toISOString().slice(0, 10);
  }
  const targetMonthIndex = month;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const targetMonth = targetMonthIndex % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}
