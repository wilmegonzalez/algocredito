import type {
  AccessSchedule,
  AccessScheduleException
} from '../models/security.models';
import type {
  AccessScheduleExceptionForm,
  AccessScheduleExceptionPayload,
  AccessScheduleForm,
  AccessSchedulePayload
} from './access-schedules-page.types';

const ALL_ACCESS_DAYS = [1, 2, 3, 4, 5, 6, 7];

export function accessSchedulePayload(
  form: AccessScheduleForm
): AccessSchedulePayload {
  return {
    ...form,
    accessDays: form.restrictionsEnabled
      ? form.accessDays
      : [...ALL_ACCESS_DAYS],
    allowHolidays: true
  };
}

export function accessScheduleExceptionPayload(
  form: AccessScheduleExceptionForm
): AccessScheduleExceptionPayload {
  return { ...form, allowHolidays: true };
}

export function activeAccessSchedules(
  schedules: readonly AccessSchedule[]
): AccessSchedule[] {
  return schedules.filter((schedule) => schedule.isActive);
}

export function accessScheduleById(
  schedules: readonly AccessSchedule[],
  scheduleId: string
): AccessSchedule | undefined {
  return schedules.find((schedule) => schedule.id === scheduleId);
}

export function accessScheduleAssignmentId(value: string): string | null {
  return value || null;
}

export function accessScheduleExceptionsAfterSave(
  exceptions: readonly AccessScheduleException[],
  saved: AccessScheduleException,
  editing: boolean
): AccessScheduleException[] {
  return editing
    ? exceptions.map((item) => item.id === saved.id ? saved : item)
    : [saved, ...exceptions];
}

export function toggleAccessScheduleDay(
  days: readonly number[],
  day: number,
  checked: boolean
): number[] {
  const next = [...days];
  const index = next.indexOf(day);
  if (checked && index < 0) next.push(day);
  if (!checked && index >= 0) next.splice(index, 1);
  return next.sort((left, right) => left - right);
}

export function accessScheduleApiErrorMessage(
  errorResponse: unknown,
  fallback: string
): string {
  const response = errorResponse as { error?: { message?: string } };
  return response?.error?.message ?? fallback;
}
