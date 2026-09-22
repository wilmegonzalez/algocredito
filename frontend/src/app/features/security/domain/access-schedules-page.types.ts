import type {
  AccessSchedule,
  AccessScheduleException
} from '../models/security.models';

export type AccessScheduleForm = {
  name: string;
  description: string;
  restrictionsEnabled: boolean;
  accessStartTime: string;
  accessEndTime: string;
  accessDays: number[];
  allowHolidays: boolean;
};

export type AccessSchedulePayload = {
  [Key in keyof AccessScheduleForm]: AccessScheduleForm[Key];
};

export type AccessScheduleExceptionForm = {
  name: string;
  reason: string;
  validFrom: string;
  validUntil: string;
  accessStartTime: string;
  accessEndTime: string;
  accessDays: number[];
  allowHolidays: boolean;
};

export type AccessScheduleExceptionPayload = {
  [Key in keyof AccessScheduleExceptionForm]: AccessScheduleExceptionForm[Key];
};

export type AccessScheduleWeekDay = Readonly<{
  value: number;
  short: string;
}>;

export type EditableAccessSchedule = Pick<
  AccessSchedule,
  | 'name'
  | 'description'
  | 'restrictionsEnabled'
  | 'accessStartTime'
  | 'accessEndTime'
  | 'accessDays'
  | 'allowHolidays'
>;

export type EditableAccessScheduleException = Pick<
  AccessScheduleException,
  | 'name'
  | 'reason'
  | 'validFrom'
  | 'validUntil'
  | 'accessStartTime'
  | 'accessEndTime'
  | 'accessDays'
  | 'allowHolidays'
>;
