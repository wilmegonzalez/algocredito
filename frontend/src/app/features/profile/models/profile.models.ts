
export interface UserProfile {
  id: string;
  membershipId: string;
  name: string;
  username: string;
  email: string;
  createdAt: string;
  passwordChangedAt: string;
  joinedAt: string;
  roleName: string;
  roleCode: string;
  organizationId: string;
  organizationName: string;
  preferredSessionDurationMinutes: number;
  effectiveSessionDurationMinutes: number;
  maxSessionDurationMinutes: number;
  timezone: string;
  accessScheduleEnabled: boolean;
  accessStartTime: string;
  accessEndTime: string;
  accessDays: number[];
  accessPolicySource?: string;
  accessScheduleId?: string;
  accessScheduleName?: string;
  accessExceptionId?: string;
  accessExceptionName?: string;
  scheduleBypassed?: boolean;
  mfaEnabled: boolean;
  mfaEnabledAt?: string;
  mfaLastUsedAt?: string;
  requireMfaForAllUsers: boolean;
}

