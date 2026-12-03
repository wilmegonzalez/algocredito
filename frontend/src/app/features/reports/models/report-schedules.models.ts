import type { DetailedReportFilters, DetailedReportFormat } from './reports.models';

export type ScheduleFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'ANNUAL';
export type ScheduleStatus = 'ACTIVE' | 'SUSPENDED' | 'CANCELED';

export interface ScheduleInput {
  report: string;
  branchId: string;
  frequency: ScheduleFrequency;
  startsOn: string;
  localTime: string;
  timezone: string;
  recipientIds: string[];
  formats: DetailedReportFormat[];
  filters: Partial<Omit<DetailedReportFilters, 'page' | 'pageSize' | 'branchId'>>;
}

export interface ScheduleBatchInput extends Omit<ScheduleInput, 'branchId'> {
  branchIds: string[];
}

export interface ReportSchedule extends Omit<ScheduleInput, 'recipientIds' | 'filters'> {
  id: string;
  recipientCount: number;
  status: ScheduleStatus;
  nextAt: string | null;
}

export interface ScheduledFile {
  id: string;
  runKey: string;
  dueAt: string;
  report: string;
  branchId: string;
  format: DetailedReportFormat;
  status: 'WAITING' | 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'EXPIRED' | 'WITHDRAWN';
  downloadId: string | null;
}

export interface SchedulePage<T> {
  items: T[];
  hasMore: boolean;
}
