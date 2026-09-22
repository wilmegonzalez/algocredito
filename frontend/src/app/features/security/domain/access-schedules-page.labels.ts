import type { AccessScheduleWeekDay } from './access-schedules-page.types';

export const ACCESS_SCHEDULE_WEEK_DAYS: readonly AccessScheduleWeekDay[] = [
  { value: 1, short: 'Lun' },
  { value: 2, short: 'Mar' },
  { value: 3, short: 'Mié' },
  { value: 4, short: 'Jue' },
  { value: 5, short: 'Vie' },
  { value: 6, short: 'Sáb' },
  { value: 7, short: 'Dom' }
];

export function accessScheduleDaysLabel(days: readonly number[]): string {
  return ACCESS_SCHEDULE_WEEK_DAYS
    .filter((day) => days.includes(day.value))
    .map((day) => day.short)
    .join(', ');
}

export function accessScheduleMemberInitials(name: string): string {
  return name.split(' ').slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}
