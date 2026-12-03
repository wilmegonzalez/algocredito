import { z } from 'zod';

const isoDate = z.iso.date();
const positiveRate = z.string().regex(/^\d{1,12}(\.\d{1,10})?$/).refine(value => /[1-9]/.test(value));
export const regulatoryPolicy = z.object({
  schema: z.literal('regulatory-reporting-do-v1'),
  applicability: z.literal('DO_GENERAL_155_17'),
  calendar: z.object({
    from: isoDate, through: isoDate, method: z.literal('WEEKENDS_AND_APPROVED_CLOSURES'),
    closedDates: z.array(isoDate).max(366)
  }).optional(),
  rates: z.array(z.object({
    day: isoDate, currency: z.string().regex(/^[A-Z]{3}$/).refine(value => value !== 'USD'),
    usdPerUnit: positiveRate, source: z.literal('BCRD'), reference: z.string().trim().min(5).max(240)
  })).max(1000),
  remindDays: z.number().int().positive().max(30).optional()
}).strict().superRefine((value, ctx) => {
  const keys = value.rates.map(rate => `${rate.day}:${rate.currency}`);
  if (new Set(keys).size !== keys.length) ctx.addIssue({code:'custom',path:['rates'],message:'El tipo de cambio debe ser único para cada fecha y moneda.'});
  if (value.calendar && (value.calendar.from > value.calendar.through ||
      value.calendar.closedDates.some(day => day < value.calendar!.from || day > value.calendar!.through))) {
    ctx.addIssue({code:'custom',path:['calendar'],message:'Las fechas de cierre deben estar dentro de la vigencia del calendario.'});
  }
});

export type RegulatoryPolicy = z.infer<typeof regulatoryPolicy>;
export const regulatoryPolicyCode = 'C6-REGULATORY-REPORTING';
export const reportingZone = 'America/Santo_Domingo';

function dayAfter(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate()+days);
  return date.toISOString().slice(0,10);
}

export function rosDeadline(operationDay: string, calendar?: RegulatoryPolicy['calendar']): string | null {
  if (!calendar || operationDay < calendar.from || operationDay >= calendar.through) return null;
  const closed = new Set(calendar.closedDates);
  let day = operationDay;
  let count = 0;
  while (day < calendar.through) {
    day = dayAfter(day,1);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !closed.has(day) && ++count === 5) return day;
  }
  return null;
}

export function rteDeadline(month: string): string {
  const firstOfNext = dayAfter(`${month}-01`,32).slice(0,7);
  return `${firstOfNext}-10`;
}

export interface CashFact { ref: string; currency: string; amount: string; occurredAt: string; day: string; reversedAt: string|null; branchId: string }
const units = 10n ** 14n;
const threshold = 15_000n * units;
const twentyFourHours = 86_400_000_000n;

function scaled(value: string, decimals: number) {
  const [whole,fraction=''] = value.split('.');
  if (!whole || !/^\d+$/.test(whole) || !/^\d*$/.test(fraction) || fraction.length > decimals) return null;
  return BigInt(whole+fraction.padEnd(decimals,'0'));
}

function usd(value: bigint): string {
  const fraction = (value%units).toString().padStart(14,'0').replace(/0+$/,'');
  return value/units+(fraction ? `.${fraction}` : '');
}

function epochMicros(value: string): bigint | null {
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return null;
  const fraction = /:\d{2}\.(\d{1,6})/.exec(value)?.[1] ?? '';
  return BigInt(milliseconds)*1000n + BigInt(fraction.padEnd(6,'0').slice(3));
}

/** Sliding inclusive elapsed-time windows. Each cash fact appears once in the snapshot. */
export function cashWindows(facts: CashFact[], month: string, policy: RegulatoryPolicy) {
  const rates = new Map(policy.rates.map(rate => [`${rate.day}:${rate.currency}`,rate]));
  const unique = new Map(facts.map(fact => [fact.ref,fact]));
  const missing = new Set<string>();
  const invalidFacts: string[] = [];
  const events = [...unique.values()].flatMap(fact => {
    const instant = epochMicros(fact.occurredAt);
    if (instant === null) { invalidFacts.push(fact.ref); return []; }
    const key = `${fact.day}:${fact.currency}`;
    const rate = fact.currency === 'USD' ? undefined : rates.get(key);
    const amount = scaled(fact.amount,4);
    if ((fact.currency !== 'USD' && !rate) || amount === null) missing.add(key);
    const converted = amount !== null && (fact.currency === 'USD' || rate)
      ? amount * (rate ? scaled(rate.usdPerUnit,10)! : 10n**10n) : null;
    return [{fact,rate,converted,instant}];
  }).sort((a,b) => a.instant===b.instant ? a.fact.ref.localeCompare(b.fact.ref) : a.instant<b.instant ? -1 : 1);
  let left=0, total=0n, pending=0;
  const windows: {fromIndex:number;throughIndex:number;usdTotal:string}[] = [];
  for (let right=0;right<events.length;right++) {
    const end=events[right]!;
    total += end.converted ?? 0n;
    if (end.converted === null) pending++;
    while (end.instant-events[left]!.instant>twentyFourHours) {
      const removed=events[left++]!;
      total -= removed.converted ?? 0n;
      if (removed.converted === null) pending--;
    }
    if (!pending && end.fact.day.slice(0,7) === month && total>=threshold) {
      windows.push({fromIndex:left,throughIndex:right,usdTotal:usd(total)});
    }
  }
  return { thresholdUsd:'15000', complete:missing.size===0 && invalidFacts.length===0, invalidFacts, missingRates:[...missing].sort(), windows,
    facts: events.map(({fact,rate,converted}) => ({...fact,rate:rate??null,usd:converted===null?null:usd(converted)})) };
}
