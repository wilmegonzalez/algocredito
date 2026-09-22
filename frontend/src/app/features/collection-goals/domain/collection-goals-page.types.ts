import type {
  CollectionGoal,
  CollectionGoalMetric,
  CollectionGoalScope
} from '../models/collection-goals.models';

export type GoalStatus = 'DRAFT' | 'ACTIVE';

export type ActionMode = 'CLOSE' | 'CANCEL';

export interface CollectionGoalAttributionPayload {
  collectedByUserId: string | null;
  collectorIsRecorder: boolean;
  reason: string;
}

export interface GoalForm {
  name: string;
  month: string;
  currency: string;
  metricType: CollectionGoalMetric;
  targetValue: number | null;
  scopeType: CollectionGoalScope;
  scopeUserId: string;
  scopeTargetId: string;
  branchIds: string[];
  segmentId: string;
  productId: string;
  province: string;
  municipality: string;
  sector: string;
  agingBucketCodes: string[];
  startsOn: string;
  endsOn: string;
  observations: string;
  status: GoalStatus;
}

export interface DetailFilters {
  responsibleUserId: string;
  search: string;
  status: string;
  channel: string;
  paymentType: string;
  from: string;
  to: string;
  unassignedOnly: boolean;
}

export type CollectionGoalView = Omit<CollectionGoal, 'scopeSnapshot'> & {
  scopeSnapshot: Record<string, unknown>;
};
