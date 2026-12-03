import type { CurrencyAssessment, MonthlyEntry } from '../domain/loan-credit-assessment';
import type { ClientIncome } from '../../../core/http/client-income-api.service';
import type { LoanSimulation } from './loans.models';

export interface CreditAssessmentDraft {
  entries: Array<Omit<MonthlyEntry, 'id'>>;
  profileIncomeRef?: { clientId: string; version: number | null };
  reviewDate: string | null;
  sources: string;
  observations: string;
}

export type ScenarioReference = { capture: string } | { previousIndex: number };

export interface CreditAssessmentInput extends CreditAssessmentDraft {
  reason: string;
  expectedVersion: number;
  idempotencyKey: string;
  scenarios: ScenarioReference[];
  selectedScenario: number | null;
  documentIds: string[];
}

export type CapturedScenario = Omit<LoanSimulation, 'schedule' | 'assessmentCapture'> & {
  capturedAt: string;
  dueAmounts: Array<[string, number]>;
};

export interface CreditAssessmentHeader {
  version: number;
  authorName: string;
  recordedAt: string;
  reason: string;
  sha256: string;
  termsRevision: number;
  status: 'INCOMPLETE' | 'NO_SCENARIO' | 'NOT_COMPARABLE' | 'REFERENCE_ONLY' | 'COMPARABLE_AT_RECORDING';
}

export interface CreditAssessmentVersion extends CreditAssessmentHeader {
  snapshot: CreditAssessmentDraft & {
    profileIncome?: ClientIncome;
    scenarios: CapturedScenario[];
    selectedScenario: number | null;
    documents?: Array<{ id: string; title: string; version: number; sha256: string }>;
    indicators: {
      recordedDate: string;
      budgets: CurrencyAssessment[];
      comparison: {
        currency: string; month: string; dueAmount: number; remaining: number;
        proposedRatio: number | null; combinedRatio: number | null;
      } | null;
    };
  };
}
