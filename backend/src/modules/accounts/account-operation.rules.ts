import { z } from 'zod';
import { amountText } from './account-ledger.rules.js';
export const OPERATION_KINDS = ['DEPOSIT_APPROVAL', 'DEPOSIT_REVERSAL', 'WITHDRAWAL_REVERSAL'] as const;
export const operationRequestSchema = z.object({
    reviewOnly: z.boolean().default(false),
    kind: z.enum(OPERATION_KINDS), originalId: z.string().guid('Invalid uuid').optional(),
    holderClientId: z.string().guid('Invalid uuid'), amount: amountText,
    reason: z.string().trim().min(3).max(1000), evidence: z.string().trim().min(10).max(2000),
    idempotencyKey: z.string().guid('Invalid uuid')
}).strict().superRefine((v, c) => { if (v.reviewOnly && v.kind === 'DEPOSIT_APPROVAL')
    c.addIssue({ code: 'custom', message: 'Una incidencia debe referenciar una operación ejecutada.' }); if ((v.kind !== 'DEPOSIT_APPROVAL') !== Boolean(v.originalId))
    c.addIssue({ code: 'custom', path: ['originalId'], message: 'Indica la operación original del reverso.' }); });
export const operationDecisionSchema = z.object({ version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1), reason: z.string().trim().min(3).max(1000) }).strict();
const lines = z.array(z.object({ denominationId: z.string().guid('Invalid uuid'), quantity: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100000) }).strict()).min(1).max(40);
export const operationExecuteSchema = z.object({ version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1), idempotencyKey: z.string().guid('Invalid uuid'),
    cashSessionId: z.string().guid('Invalid uuid').nullable().default(null), lines,
    cashConfirmed: z.literal(true), evidence: z.string().trim().min(10).max(2000) }).strict();

export const operationListSchema = z.object({page:z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),pageSize:z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)}).strict();
