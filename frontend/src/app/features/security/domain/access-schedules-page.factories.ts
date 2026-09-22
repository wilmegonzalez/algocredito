import type {
  AccessScheduleExceptionForm,
  AccessScheduleForm,
  EditableAccessSchedule,
  EditableAccessScheduleException
} from './access-schedules-page.types';

const DEFAULT_ACCESS_DAYS = [1, 2, 3, 4, 5];

export function createEmptyAccessScheduleForm(): AccessScheduleForm {
  return {
    name: '',
    description: '',
    restrictionsEnabled: true,
    accessStartTime: '08:00',
    accessEndTime: '18:00',
    accessDays: [...DEFAULT_ACCESS_DAYS],
    allowHolidays: true
  };
}

export function createAccessScheduleForm(
  schedule: EditableAccessSchedule
): AccessScheduleForm {
  return {
    name: schedule.name,
    description: schedule.description ?? '',
    restrictionsEnabled: schedule.restrictionsEnabled,
    accessStartTime: schedule.accessStartTime,
    accessEndTime: schedule.accessEndTime,
    accessDays: [...schedule.accessDays],
    allowHolidays: schedule.allowHolidays
  };
}

export function createEmptyAccessScheduleExceptionForm(
  today = new Date()
): AccessScheduleExceptionForm {
  const until = new Date(today);
  until.setDate(until.getDate() + 7);
  return {
    name: '',
    reason: '',
    validFrom: accessScheduleDateValue(today),
    validUntil: accessScheduleDateValue(until),
    accessStartTime: '08:00',
    accessEndTime: '18:00',
    accessDays: [...DEFAULT_ACCESS_DAYS],
    allowHolidays: true
  };
}

export function createAccessScheduleExceptionForm(
  exception: EditableAccessScheduleException
): AccessScheduleExceptionForm {
  return {
    name: exception.name,
    reason: exception.reason ?? '',
    validFrom: exception.validFrom.slice(0, 10),
    validUntil: exception.validUntil.slice(0, 10),
    accessStartTime: exception.accessStartTime,
    accessEndTime: exception.accessEndTime,
    accessDays: [...exception.accessDays],
    allowHolidays: exception.allowHolidays
  };
}

export function accessScheduleDateValue(date: Date): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}
