export const ONBOARDING_STEPS = ['WELCOME', 'COMPANY', 'BRANCHES', 'TEAM', 'SETTINGS', 'SUMMARY'] as const;
export type OnboardingStep = typeof ONBOARDING_STEPS[number];
export interface OnboardingProgress {
  version: 1;
  revision: number;
  step: OnboardingStep;
  reviewed: OnboardingStep[];
  skipped: ('TEAM' | 'SETTINGS')[];
  completedAt: string | null;
}
export interface OnboardingStatus {
  progress: OnboardingProgress | null;
  facts: {
    operatorSetupReady?:boolean;
    name: string;
    legalName: string | null;
    contactEmail: string | null;
    contactPhone: string | null;
    address: string | null;
    taxId: string | null;
    mainBranchName: string | null;
    activeBranches: number;
    activeMembers: number;
    activeOwners: number;
    roles: number;
  };
  requirements: {
    company: boolean;
    branches: boolean;
    team: boolean;
  };
}
export interface OnboardingCommand {
  action: 'START' | 'GO' | 'NEXT' | 'SKIP' | 'COMPLETE';
  step?: OnboardingStep;
  revision: number;
}
