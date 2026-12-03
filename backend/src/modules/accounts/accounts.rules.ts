import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { NumberingModule } from '../numbering/numbering.rules.js';
import { ACCOUNT_ACTIVITY_STATES } from './account-dormancy.js';

/**
 * Cuentas de Clientes, fase 1 (schema 160).
 *
 * Infraestructura de productos y cuentas sin operaciones monetarias. Los
 * catálogos de clases y tipos viven en la base y solo cambian por migración;
 * aquí se repiten como contrato cerrado para validar entradas y respuestas.
 */
export const REGULATORY_CLASSES = ['DEPOSIT_TAKING', 'CUSTOMER_BALANCE', 'INTERNAL_ONLY'] as const;
export type RegulatoryClass = typeof REGULATORY_CLASSES[number];

export const PRODUCT_TYPES = [
  'SAVINGS_DEMAND', 'CUSTOMER_BALANCE', 'CURRENT_ACCOUNT', 'TERM_DEPOSIT', 'INTERNAL_ACCOUNT'
] as const;
export type ProductType = typeof PRODUCT_TYPES[number];

/** Familia y secuencia independiente de cada tipo (varchar(16) en numeraciones). */
export const PRODUCT_TYPE_NUMBERING: Record<ProductType, NumberingModule> = {
  SAVINGS_DEMAND: 'ACCOUNT_SAVINGS',
  CUSTOMER_BALANCE: 'ACCOUNT_BALANCE',
  CURRENT_ACCOUNT: 'ACCOUNT_CURRENT',
  TERM_DEPOSIT: 'ACCOUNT_TERM',
  INTERNAL_ACCOUNT: 'ACCOUNT_INTERNAL'
};

export const ACCOUNT_STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REJECTED', 'CLOSED'] as const;
export type AccountStatus = typeof ACCOUNT_STATUSES[number];
export const RESTRICTIONS = ['NONE', 'NO_DEBITS', 'NO_CREDITS', 'TOTAL'] as const;
export const DUE_DILIGENCE_LEVELS = ['SIMPLIFIED', 'STANDARD', 'ENHANCED'] as const;
export type DueDiligenceLevel = typeof DUE_DILIGENCE_LEVELS[number];

/** Orden de exigencia: un perfil ENHANCED cumple un mínimo STANDARD. */
export function diligenceSatisfies(actual: DueDiligenceLevel, minimum: DueDiligenceLevel | null): boolean {
  if (!minimum) return true;
  return DUE_DILIGENCE_LEVELS.indexOf(actual) >= DUE_DILIGENCE_LEVELS.indexOf(minimum);
}

export const TERM_KEYS = [
  'client.singular', 'client.plural', 'account.singular', 'account.plural',
  'holder.singular', 'holder.plural', 'authorized.singular', 'authorized.plural'
] as const;
export type TermKey = typeof TERM_KEYS[number];
export const DEFAULT_TERMS: Record<TermKey, string> = {
  'client.singular': 'Cliente',
  'client.plural': 'Clientes',
  'account.singular': 'Cuenta',
  'account.plural': 'Cuentas',
  'holder.singular': 'Titular',
  'holder.plural': 'Titulares',
  'authorized.singular': 'Autorizado',
  'authorized.plural': 'Autorizados'
};

const reason = z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000);
const optionalText = (max: number) => z.string().trim().max(max).optional().nullable()
  .transform(value => value ? value : null);
const optionalAmount = z.union([z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, 'Importe inválido.'), z.null()])
  .optional().transform(value => value ?? null);

export const productVersionSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: optionalText(1000),
  currency: z.literal('DOP').default('DOP'),
  requiresAffiliation: z.boolean().default(false),
  affiliationType: z.enum(['MEMBER']).optional().nullable().transform(value => value ?? null),
  minDueDiligenceLevel: z.enum(DUE_DILIGENCE_LEVELS).optional().nullable().transform(value => value ?? null),
  requiresIdentityDocument: z.boolean().default(true),
  requiresOpeningApproval: z.boolean().default(true),
  maxAccountsPerClient: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(99).optional().nullable().transform(value => value ?? null),
  minOpeningAmount: optionalAmount,
  minBalance: optionalAmount,
  maxWithdrawalPerOperation: optionalAmount,
  maxWithdrawalPerDay: optionalAmount,
  dualControlThreshold: optionalAmount,
  // 169: transferencias internas; los límites solo valen con transferencias habilitadas.
  transfersEnabled: z.boolean().default(false),
  maxTransferPerOperation: optionalAmount,
  maxTransferPerDay: optionalAmount,
  transferApprovalThreshold: optionalAmount,
  // 170: pagos de préstamos del titular con fondos de la cuenta; el umbral solo vale si están habilitados.
  loanPaymentsEnabled: z.boolean().default(false),
  loanPaymentApprovalThreshold: optionalAmount,
  // 171: débitos automáticos de cuotas por mandato del titular; exigen pagos de préstamos habilitados.
  loanAutodebitEnabled: z.boolean().default(false),
  dormancyDays: z.number().refine(Number.isInteger, 'Expected integer, received float').min(30).max(3650).optional().nullable().transform(value => value ?? null),
  changeReason: reason
}).strict().superRefine((data, context) => {
  if (data.requiresAffiliation !== (data.affiliationType !== null)) {
    context.addIssue({ code: 'custom', path: ['affiliationType'],
      message: 'Indica el tipo de afiliación solo cuando el producto la exige.' });
  }
  if (!data.transfersEnabled && (data.maxTransferPerOperation !== null || data.maxTransferPerDay !== null
      || data.transferApprovalThreshold !== null)) {
    context.addIssue({ code: 'custom', path: ['transfersEnabled'],
      message: 'Los límites de transferencias solo aplican cuando el producto admite transferencias.' });
  }
  if (!data.loanPaymentsEnabled && data.loanPaymentApprovalThreshold !== null) {
    context.addIssue({ code: 'custom', path: ['loanPaymentsEnabled'],
      message: 'El umbral de aprobación de pagos de préstamos solo aplica cuando el producto los admite.' });
  }
  if (data.loanAutodebitEnabled && !data.loanPaymentsEnabled) {
    context.addIssue({ code: 'custom', path: ['loanAutodebitEnabled'],
      message: 'Los débitos automáticos de cuotas exigen que el producto admita pagos de préstamos.' });
  }
});

export const productCreateSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,22}[A-Z0-9]$/,
    'Usa de 2 a 24 letras, números, guiones o subrayados.'),
  productType: z.enum(PRODUCT_TYPES),
  version: productVersionSchema
}).strict();

/**
 * Publicación de una versión nueva. `expectedVersion` es la versión vigente desde la que se preparó el cambio:
 * si otra persona publicó antes, la publicación se rechaza en lugar de pisar su versión con datos viejos.
 * Opcional para no romper integraciones que publican sin él.
 */
export const productVersionPublishSchema = z.object({
  expectedVersion: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).optional()
}).passthrough();

export const productStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'INACTIVE']),
  reason
}).strict();

export const accountRequestSchema = z.object({
  productId: z.string().guid('Invalid uuid'),
  clientId: z.string().guid('Invalid uuid'),
  reason: optionalText(1000),
  idempotencyKey: z.string().guid('Invalid uuid'),
  /** K5-B: contrato de apertura aprobado de una empresa titular. */
  businessContractId: z.string().guid('Invalid uuid').nullable().default(null)
}).strict();

export const accountDecisionSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason
}).strict();

export const accountRestrictionSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  restriction: z.enum(RESTRICTIONS),
  reason
}).strict();

export const accountListSchema = z.object({
  status: z.enum(ACCOUNT_STATUSES).optional(),
  productId: z.string().guid('Invalid uuid').optional(),
  clientId: z.string().guid('Invalid uuid').optional(),
  search: z.string().trim().max(60).optional(),
  /** Inactividad calculada (account-dormancy): ACTIVE es «al día», no el estado de la cuenta. */
  activity: z.enum(ACCOUNT_ACTIVITY_STATES).optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(25)
}).strict();

/** Mismos filtros que el listado, sin paginación: totales y exportación abarcan todo el resultado. */
export const accountReportSchema = accountListSchema.omit({ page: true, pageSize: true }).strict();
/** Tope de filas de un archivo; por encima se pide acotar, no se recorta en silencio. */
export const ACCOUNT_EXPORT_MAX_ROWS = 5000;

export const terminologySchema = z.object({
  labels: z.partialRecord(z.enum(TERM_KEYS), z.string().trim().min(1).max(40)
    .refine(value => !/[<>{}]/.test(value), 'La etiqueta no admite marcado.'))
}).strict();

export const affiliationSchema = z.object({
  affiliationType: z.literal('MEMBER').default('MEMBER'),
  memberReference: optionalText(60),
  idempotencyKey: z.string().guid('Invalid uuid').optional(),
  startedOn: z.string().date()
}).strict();

export const affiliationEndSchema = z.object({
  endedOn: z.string().date(),
  reason
}).strict();

export const complianceProfileSchema = z.object({
  nationality: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Usa el código ISO de dos letras.'),
  residenceCountry: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Usa el código ISO de dos letras.'),
  pepStatus: z.enum(['NOT_PEP', 'PEP', 'PEP_RELATED', 'UNKNOWN']),
  economicActivity: z.string().trim().min(2).max(160),
  relationshipPurpose: optionalText(500),
  economicProfile: optionalText(1000),
  expectedActivity: optionalText(1000),
  sourceOfFunds: z.enum(['SALARY', 'BUSINESS', 'REMITTANCES', 'PENSION', 'SAVINGS', 'OTHER']),
  sourceOfFundsDetail: optionalText(500),
  expectedMonthlyBand: z.enum(['UP_TO_25K', 'UP_TO_100K', 'UP_TO_500K', 'OVER_500K']),
  riskRating: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  dueDiligenceLevel: z.enum(DUE_DILIGENCE_LEVELS),
  identityDocumentId: z.string().guid('Invalid uuid').optional().nullable().transform(value => value ?? null),
  notes: optionalText(1000),
  nextReviewOn: z.string().date()
}).strict().superRefine((data, context) => {
  if (data.sourceOfFunds === 'OTHER' && (data.sourceOfFundsDetail ?? '').length < 3) {
    context.addIssue({ code: 'custom', path: ['sourceOfFundsDetail'], message: 'Describe el origen de los fondos.' });
  }
  if ((data.pepStatus === 'PEP' || data.pepStatus === 'PEP_RELATED' || data.riskRating === 'HIGH')
      && data.dueDiligenceLevel !== 'ENHANCED') {
    context.addIssue({ code: 'custom', path: ['dueDiligenceLevel'],
      message: 'Una persona expuesta políticamente o de riesgo alto exige debida diligencia reforzada.' });
  }
});

export const complianceReviewSchema = z.object({
  decision: z.enum(['APPROVED', 'RETURNED']),
  reason
}).strict();

/** Huella estable de una solicitud de apertura para el replay idempotente. */
export function requestFingerprint(input: { productId: string; clientId: string; reason: string | null; actorId: string;
  businessContractId?: string }) {
  // K5-B: el contrato empresarial solo se añade cuando existe; las huellas de personas no cambian.
  return createHash('sha256')
    .update(JSON.stringify([input.productId, input.clientId, input.reason ?? null, input.actorId,
      ...(input.businessContractId ? [input.businessContractId] : [])]))
    .digest('hex');
}
