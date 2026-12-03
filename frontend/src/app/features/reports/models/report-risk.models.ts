export type RiskEvidenceKind = 'OWNERSHIP' | 'COVERAGE' | 'RECOVERY' | 'REVERSAL';
export type RiskOptionType = 'accounts' | 'participants' | 'receipts' | 'obligations' | 'workouts' | 'products' | 'allocations';
export interface RiskOption { id: string; label: string; currency?: string }
export interface RiskEvidence {
  id: string;
  kind: RiskEvidenceKind;
  currency: string;
  effectiveOn: string;
  expiresOn: string | null;
  amount: string | null;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  preparedBy: string;
  preparedAt: string;
  preparedName: string;
  decidedAt: string | null;
  decidedName: string | null;
  evidenceSha256: string;
  details: {
    labels?: string[];
    participants?: {clientId:string;bps:number}[];
    excludedProducts?: string[];
    bps?: number;
    relation?: string;
  };
  reason: string;
  decisionReason: string | null;
  accountId: string | null;
  paymentId: string | null;
  originInstallmentId: string | null;
  reversesId: string | null;
}
