import {dateTimeText, partialWithoutDefaults} from '../zod-compat.js';
import { type Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { passwordInputSchema } from '../../core/security/password-policy.js';
import { config } from '../../core/config/environment.js';
import {
  normalizedEmailSchema,
  usernameSchema
} from '../identity.js';
import {
  isValidDominicanCedula,
  isValidDominicanPhone,
  isValidDominicanProvince,
  isValidDominicanRnc
} from '../dominican.js';
import { repository as sharedRepository } from '../../core/database/repository.js';
import {
  PERMISSION_DEPENDENCIES,
  PERMISSION_KEYS
} from '../../core/security/permissions.js';
import {
  hasAssignedPortfolioScope
} from '../../modules/customers/client-workflow.service.js';
import {
  type ReceiptSnapshot
} from '../../modules/receipts/receipt-pdf.service.js';
import {
  normalizeIsoInstant,
  parseIsoInstant
} from '../../shared/date-time.js';
import {
  hasAtMostTwoDecimals,
  roundMoney
} from '../../shared/money.js';
import type { AuthenticatedRequest } from '../../shared/types.js';
import {
  currentTenantPolicy
} from '../../core/policies/tenant-policy.service.js';

export const authOf = (req: Request) => (req as AuthenticatedRequest).auth;

export const assignedPortfolioOnly = (req: Request) => {
  const auth = authOf(req);
  return hasAssignedPortfolioScope(auth.permissions, auth.assignedPortfolioScope);
};

export const money = z.coerce.number().positive().max(999_999_999)
  .refine(
    hasAtMostTwoDecimals,
    'El monto puede tener como máximo dos decimales.'
  );

export const optionalText = (max: number) => z.string().trim().max(max)
  .refine((value) => !value.includes('\0'), 'El texto contiene caracteres no permitidos.')
  .optional().nullable();

export const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const optionalDateText = z.preprocess(
  (value) => (
    typeof value === 'string' && value.trim() === ''
      ? undefined
      : value
  ),
  dateText.optional()
);

export const isoInstant = z.string().superRefine((value, context) => {
  try {
    parseIsoInstant(value);
  } catch (error) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: error instanceof Error ? error.message : 'La fecha no es válida.'
    });
  }
}).transform((value) => normalizeIsoInstant(value));

export const uuid = z.string().guid('Invalid uuid');

/**
 * Longitud mínima de un motivo.
 *
 * Cada operación que retira, traslada, archiva o revierte algo pide un
 * motivo, y está bien que lo pida: es lo que permite reconstruir después por
 * qué se hizo. Lo que no aportaba nada era el umbral de cinco caracteres.
 * «Baja» y «Cese» son motivos legítimos y quedaban rechazados; quien quería
 * saltarse el control escribía «xxxxx» igual de rápido.
 *
 * Tres impide el motivo vacío o de una letra, que es lo único que un contador
 * de caracteres puede garantizar de verdad. Coincide con la restricción de la
 * base de datos desde la migración 076: si la API pidiera menos, el guardado
 * fallaría con un error de restricción en lugar de un mensaje claro.
 */
export const REASON_MIN_LENGTH = 3;

/**
 * Longitud mínima de una nota, explicación o resolución.
 *
 * No es lo mismo que un motivo. Un motivo dice **por qué** se hizo algo y
 * cabe en una palabra: «Baja», «Cese». Una explicación de un descuadre de
 * caja o la resolución de un arqueo son un relato corto, y ahí cinco
 * caracteres sí filtran algo.
 *
 * Existe como constante porque estaba escrito a mano como `min(5)` en once
 * sitios del módulo de caja, indistinguible del umbral de los motivos. Al no
 * tener nombre, la migración 076 —que bajó los motivos a tres— no supo cuáles
 * tocar, y las pantallas acabaron bloqueando a cinco cosas que la API acepta
 * con tres.
 */
export const NOTES_MIN_LENGTH = 5;

/**
 * Longitud mínima de un motivo en operaciones de alto riesgo.
 *
 * Anonimizar un cliente, revertir una operación financiera o restablecer el
 * segundo factor de alguien no se explican en una palabra. Aquí el umbral
 * largo sí tiene sentido y se conserva a propósito.
 */
export const SENSITIVE_REASON_MIN_LENGTH = 10;

/** Motivo obligatorio, con el mínimo compartido de la aplicación. */
export function reasonText(maxLength = 1000) {
  return z.string().trim().min(REASON_MIN_LENGTH).max(maxLength);
}

/** Motivo obligatorio para operaciones de alto riesgo. */
export function sensitiveReasonText(maxLength = 1000) {
  return z.string().trim().min(SENSITIVE_REASON_MIN_LENGTH).max(maxLength);
}

/** Nota, explicación o resolución obligatoria. */
export function notesText(maxLength = 2000) {
  return z.string().trim().min(NOTES_MIN_LENGTH).max(maxLength);
}

// Validación estructural. La fortaleza se decide con la política del tenant
// dentro de la transacción del caso de uso, nunca con una constante global.
export const password = passwordInputSchema;

export const nullableCompanyText = (max: number) => z.union([
  z.string().trim().max(max),
  z.literal(''),
  z.null()
]);

export const companySettingsSchema = z.object({
  name: z.string().trim().min(3).max(140),
  legalName: nullableCompanyText(180),
  /** RNC para persona jurídica, cédula para persona física. */
  /**
   * Naturaleza de quien opera.
   *
   * La aplicación sirve por igual a una financiera constituida y a quien presta
   * por su cuenta. El tipo decide cómo se nombra la identificación fiscal y
   * qué recomienda el checklist; **nunca la vuelve obligatoria**.
   */
  entityType: z.enum(['PERSON', 'COMPANY']).optional(),
  taxIdType: z.union([
    z.enum(['RNC', 'CEDULA']),
    z.literal(''),
    z.null()
  ]).optional(),
  taxId: nullableCompanyText(40).refine(
    (value) => !value || /^[\p{L}\p{N} .-]+$/u.test(value),
    'La identificación fiscal contiene caracteres no permitidos.'
  ),
  contactEmail: z.union([
    z.string().trim().email().max(254),
    z.literal(''),
    z.null()
  ]),
  contactPhone: nullableCompanyText(40).refine(
    (value) => !value || /^[0-9+() .-]+$/.test(value),
    'El teléfono solo puede contener números y símbolos telefónicos.'
  ),
  address: nullableCompanyText(500),
  province: nullableCompanyText(120).optional(),
  municipality: nullableCompanyText(120).optional(),
  sector: nullableCompanyText(160).optional(),
  logoUrl: nullableCompanyText(500).optional(),
  /** Pies de página que se imprimen en recibos y contratos. */
  receiptFooter: nullableCompanyText(500).optional(),
  /**
   * Papel del recibo. A4 es el estándar en República Dominicana; Carta se
   * usa cuando la empresa imprime para destinatarios de Estados Unidos.
   * Afecta por igual a la impresión y al PDF, que comparten definición.
   */
  receiptPaperSize: z.enum(['A4', 'LETTER']).optional(),
  contractFooter: nullableCompanyText(1000).optional(),
  /**
   * Modalidad operativa. Apagado, la empresa opera solo con Pagos manuales:
   * sin bóveda, oficial, cajero, fondo, jornada, denominaciones ni cuadre.
   */
  cashModuleEnabled: z.boolean().optional(),
  /** SMTP es opcional; apagado, el sistema nunca intenta enviar correo. */
  emailEnabled: z.boolean().optional(),
  /**
   * El producto opera exclusivamente en República Dominicana en esta fase.
   * El modelo multimoneda sigue intacto; aquí solo se restringe la elección.
   */
  currency: z.literal('DOP', {
    error: `${config.APP_DISPLAY_NAME} opera en pesos dominicanos (DOP).`
  }).default('DOP'),
  /**
   * La zona horaria no se muestra al usuario: el producto opera en RD y la
   * fecha operativa la fija el backend. Se acepta por compatibilidad y cae
   * a America/Santo_Domingo si no viene.
   */
  timezone: z.string().trim().min(1).max(80).refine((value) => {
    try {
      new Intl.DateTimeFormat('es', { timeZone: value }).format();
      return true;
    } catch {
      return false;
    }
  }, 'Selecciona una zona horaria válida.').default('America/Santo_Domingo'),
  requireClientDocument: z.boolean(),
  requireClientEmail: z.boolean(),
  requireClientAddress: z.boolean(),
  requireClientApproval: z.boolean(),
  ownerAutoApproveClients: z.boolean(),
  rejectedClientRetentionDays: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(3650),
  minimumLoanAmount: z.coerce.number().positive().max(999_999_999),
  maximumLoanAmount: z.coerce.number().positive().max(999_999_999),
  defaultInterestRate: z.coerce.number().min(0).max(500),
  defaultPaymentFrequency: z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY']),
  allowPrincipalPrepayments: z.boolean(),
  requireLoanApproval: z.boolean(),
  ownerAutoApproveLoans: z.boolean(),
  minimumLoanApprovals: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(5),
  doubleApprovalAbove: z.union([
    z.coerce.number().positive().max(999_999_999),
    z.null()
  ]),
  requireOwnerApprovalAbove: z.union([
    z.coerce.number().positive().max(999_999_999),
    z.null()
  ]),
  requireIdentityDocumentForDisbursement: z.boolean(),
  requireSignedContractForDisbursement: z.boolean(),
  requireSignedContractCopyForDisbursement: z.boolean(),
  maxSessionDurationMinutes: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(15).max(1440),
  // Clientes anteriores pueden omitirlos. El servicio conserva entonces la
  // política vigente del tenant en vez de restaurar valores globales.
  passwordMinimumLength: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(8).max(72).optional(),
  passwordRequireLowercase: z.boolean().optional(),
  passwordRequireUppercase: z.boolean().optional(),
  passwordRequireNumber: z.boolean().optional(),
  passwordRequireSpecial: z.boolean().optional(),
  accessScheduleEnabled: z.boolean(),
  accessStartTime: z.string().regex(
    /^([01]\d|2[0-3]):[0-5]\d$/,
    'La hora inicial debe usar el formato HH:mm.'
  ),
  accessEndTime: z.string().regex(
    /^([01]\d|2[0-3]):[0-5]\d$/,
    'La hora final debe usar el formato HH:mm.'
  ),
  accessDays: z.array(z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(7)).min(1).max(7),
  policyChangeReason: z.string().trim().min(1).max(1000)
}).strict().superRefine((data, context) => {
  if (data.maximumLoanAmount < data.minimumLoanAmount) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maximumLoanAmount'],
      message: 'El monto máximo debe ser igual o mayor que el monto mínimo.'
    });
  }
  if (data.accessStartTime === data.accessEndTime) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['accessEndTime'],
      message: 'La hora final debe ser diferente de la hora inicial.'
    });
  }
  if (new Set(data.accessDays).size !== data.accessDays.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['accessDays'],
      message: 'No repitas días en el horario de acceso.'
    });
  }
  // Identificación fiscal dominicana.
  //
  // Es **opcional para todos**: un prestamista particular no tiene por qué
  // estar inscrito, y exigírselo lo dejaría fuera sin motivo. Cuando sí la
  // declara, el número debe corresponder al tipo elegido —solo se comprueba
  // el dígito verificador que definen la DGII y la JCE, con un cálculo local;
  // no se consulta ningún servicio externo—.
  const taxId = data.taxId?.trim() ?? '';
  const taxIdType = data.taxIdType || '';
  if (taxId && !taxIdType) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['taxIdType'],
      message: 'Indica si la identificación es un RNC o una cédula.'
    });
  }
  if (taxId && taxIdType === 'RNC' && !isValidDominicanRnc(taxId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['taxId'],
      message: 'El RNC no es válido. Verifica los 9 dígitos y su verificador.'
    });
  }
  if (taxId && taxIdType === 'CEDULA' && !isValidDominicanCedula(taxId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['taxId'],
      message: 'La cédula no es válida. Verifica los 11 dígitos y su verificador.'
    });
  }
  const phone = data.contactPhone?.trim() ?? '';
  if (phone && !isValidDominicanPhone(phone)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['contactPhone'],
      message: 'Indica un teléfono dominicano válido (809, 829 u 849).'
    });
  }
  const province = data.province?.trim() ?? '';
  if (province && !isValidDominicanProvince(province)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['province'],
      message: 'Selecciona una provincia de República Dominicana.'
    });
  }
});

export type ClientRequirementData = {
  documentNumber?: string | null;
  email?: string | null;
  address?: string | null;
};

export async function policyFor(client: PoolClient, tenantId: string) {
  return (await currentTenantPolicy(client, tenantId)).config;
}

export function clientRequirementErrors(
  policy: {
    requireClientDocument: boolean;
    requireClientEmail: boolean;
    requireClientAddress: boolean;
  },
  data: ClientRequirementData
): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  if (policy.requireClientDocument && !data.documentNumber?.trim()) {
    errors.documentNumber = ['La empresa requiere el documento del cliente.'];
  }
  if (policy.requireClientEmail && !data.email?.trim()) {
    errors.email = ['La empresa requiere el correo electrónico del cliente.'];
  }
  if (policy.requireClientAddress && !data.address?.trim()) {
    errors.address = ['La empresa requiere la dirección del cliente.'];
  }
  return errors;
}

export const personName = z.string({
  error: issue => issue.input === undefined ? 'Este campo es obligatorio.' : undefined
}).trim()
  .min(2, 'Debe tener al menos 2 caracteres.')
  .max(80, 'No puede superar 80 caracteres.')
  .regex(/^[\p{L}\p{M}' -]+$/u, 'Solo puede contener letras, espacios, apóstrofes y guiones.');

export const documentNumber = z.union([
  z.string().trim()
    .max(40, 'El documento no puede superar 40 caracteres.'),
  z.literal(''),
  z.null()
]).optional();

export const clientDocumentType = z.enum(['CEDULA', 'PASSPORT']).default('CEDULA');

export const issuingCountry = z.union([
  z.string().trim().length(2, 'Usa el código ISO de dos letras del país.')
    .regex(/^[A-Za-z]{2}$/, 'El país emisor debe contener dos letras.')
    .transform((value) => value.toUpperCase()),
  z.literal(''),
  z.null()
]).optional();

export const phoneNumber = z.string({
  error: issue => issue.input === undefined ? 'El teléfono es obligatorio.' : undefined
}).trim()
  .max(40, 'El teléfono no puede superar 40 caracteres.')
  .regex(/^[0-9+() .-]+$/, 'El teléfono solo puede contener números y símbolos telefónicos.')
  .refine((value) => {
    const digits = value.replace(/\D/g, '').length;
    return digits >= 7 && digits <= 20;
  }, 'El teléfono debe contener entre 7 y 20 números.');

const clientObjectSchema = z.object({
  // K1: una persona puede declarar su naturaleza; sin el campo sigue siendo persona.
  partyType: z.literal('PERSON').optional(),
  documentType: clientDocumentType,
  documentNumber,
  issuingCountry,
  firstName: personName,
  lastName: personName,
  phone: phoneNumber,
  email: z.union([
    normalizedEmailSchema,
    z.literal(''),
    z.null()
  ]).optional(),
  address: optionalText(500),
  province: optionalText(120),
  municipality: optionalText(120),
  sector: optionalText(160),
  occupation: optionalText(120),
  notes: optionalText(1000)
}).strict();

function validateClientDocument(
  data: {
    documentType?: 'CEDULA' | 'PASSPORT';
    documentNumber?: string | null;
    issuingCountry?: string | null;
  },
  context: z.RefinementCtx
): void {
  const value = data.documentNumber?.trim() ?? '';
  if (!value) return;
  if (data.documentType === 'PASSPORT') {
    if (!/^[A-Za-z0-9 -]+$/.test(value) || value.replace(/[^A-Za-z0-9]/g, '').length < 3) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['documentNumber'],
        message: 'El pasaporte debe contener entre 3 y 40 caracteres alfanuméricos.'
      });
    }
    if (!data.issuingCountry) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['issuingCountry'],
        message: 'Indica el país emisor del pasaporte.'
      });
    }
    return;
  }
  if (!/^[0-9 -]+$/.test(value)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['documentNumber'],
      message: 'La cédula solo puede contener números, espacios y guiones.'
    });
    return;
  }
  const digits = value.replace(/\D/g, '').length;
  if (digits < 5 || digits > 30) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['documentNumber'],
      message: 'La cédula debe contener entre 5 y 30 números.'
    });
  }
}

export const clientSchema = clientObjectSchema.superRefine(validateClientDocument);
export const clientPatchSchema = partialWithoutDefaults(clientObjectSchema);

/*
 * K1: cliente empresa. Se identifica con RNC válido y razón social; el nombre
 * de persona no aplica. No admite cédula ni pasaporte y su naturaleza no
 * cambia después del alta. Las operaciones financieras siguen cerradas.
 */
const companyText = (max: number) => z.string().trim()
  .min(2, 'Debe tener al menos 2 caracteres.')
  .max(max, `No puede superar ${max} caracteres.`)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), 'Contiene caracteres no permitidos.');

const companyClientObjectSchema = z.object({
  partyType: z.literal('COMPANY'),
  documentType: z.literal('RNC').default('RNC'),
  documentNumber: z.string({
    error: issue => issue.input === undefined ? 'El RNC es obligatorio.' : undefined
  }).trim().max(40).refine(isValidDominicanRnc, 'El RNC no es válido.'),
  legalName: companyText(200),
  tradeName: z.union([companyText(200), z.literal(''), z.null()]).optional(),
  phone: phoneNumber,
  email: z.union([normalizedEmailSchema, z.literal(''), z.null()]).optional(),
  address: optionalText(500),
  province: optionalText(120),
  municipality: optionalText(120),
  sector: optionalText(160),
  notes: optionalText(1000)
}).strict();

export const companyClientSchema = companyClientObjectSchema;
export const companyClientPatchSchema = partialWithoutDefaults(
  companyClientObjectSchema.omit({ partyType: true, documentType: true })
);
export type CompanyClientInput = z.infer<typeof companyClientSchema>;

export const clientReviewSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT', 'RETURN']),
  notes: z.string().trim().max(1000).optional().nullable()
}).strict().superRefine((data, context) => {
  if (data.action !== 'APPROVE' && (!data.notes || data.notes.length < 3)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['notes'],
      message: 'Explica el motivo del rechazo o de la devolución.'
    });
  }
});

export const clientAssignmentSchema = z.object({
  assignedToId: z.union([uuid, z.null()])
}).strict();

export const loanSchema = z.object({
  productId: uuid,
  clientId: uuid,
  principal: money,
  annualInterestRate: z.coerce.number().min(0).max(500),
  /*
   * Solo hace falta cuando la tasa se sale de lo que el producto admite. El
   * CHECK de la base lo exige junto a quién autorizó: una excepción sin
   * motivo no se puede revisar después.
   */
  interestRateReason: optionalText(1000),
  installmentCount: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(520),
  frequency: z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY']),
  // Se acepta temporalmente para no romper clientes antiguos, pero el backend
  // nunca usa este valor como fecha oficial del desembolso.
  disbursementDate: optionalDateText,
  firstPaymentDate: dateText,
  purpose: optionalText(500),
  guarantees: z.array(z.string().trim().min(2).max(300)).max(20).default([]),
  charges: z.array(z.object({
    description: z.string().trim().min(2).max(160),
    amount: money
  }).strict())
    .max(20)
    .default([])
}).strict();

export const paymentSchema = z.object({
  loanId: uuid,
  collectionActionId: uuid.optional(),
  amount: money,
  /*
   * Se acepta por compatibilidad con la aplicación móvil instalada, pero el
   * servidor no lo usa: la fecha y hora del cobro las pone él. Una fecha que
   * escribe quien registra no prueba cuándo se recibió el dinero.
   */
  paymentDate: isoInstant.optional(),
  method: z.enum([
    'CASH',
    'TRANSFER',
    'BANK_DEPOSIT',
    'CARD',
    'CHECK',
    'DIRECT_DEBIT',
    'DIGITAL',
    'OTHER'
  ]),
  paymentType: z.enum(['INSTALLMENT', 'PRINCIPAL']).default('INSTALLMENT'),
  principalStrategy: z.enum(['REDUCE_TERM', 'REDUCE_PAYMENT']).optional().nullable(),
  reference: optionalText(120),
  notes: optionalText(500),
  collectedByUserId: uuid.optional().nullable(),
  collectorIsRecorder: z.boolean().default(false),
  idempotencyKey: uuid.optional(),
  deviceId: z.string().trim().min(1).max(120).optional().nullable(),
  latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
  longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
  evidenceUrls: z.array(z.never()).max(0).default([]),
  evidenceIds: z.array(uuid).max(10).default([]),
  cashSessionId: uuid.optional().nullable(),
  paymentChannel: z.enum([
    'IN_PERSON',
    'BANK',
    'CARD_NETWORK',
    'CHECK',
    'DIGITAL',
    'OTHER'
  ]).optional(),
  receivedDenominationLines: z.array(z.object({
    denominationId: uuid,
    quantity: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(1_000_000)
  }).strict()).max(30).default([]),
  changeDenominationLines: z.array(z.object({
    denominationId: uuid,
    quantity: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(1_000_000)
  }).strict()).max(30).default([]),
  /**
   * Autorización previa cuando el cobro en efectivo excede un límite
   * operativo configurado. Sin ella, exceder el límite nunca se aprueba solo.
   */
  limitExceptionId: uuid.optional(),
  /**
   * Cierre 2H: huella de la intención confirmada que devolvió la
   * previsualización. Opcional para los clientes existentes; con ella el
   * cobro solo se registra si el reparto sigue siendo el confirmado (409 si no).
   */
  expectedIntent: z.string().regex(/^[0-9a-f]{64}$/).optional()
}).strict().superRefine((data, context) => {
  if (data.paymentType === 'PRINCIPAL' && !data.principalStrategy) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['principalStrategy'],
      message: 'Selecciona si deseas reducir el plazo o el monto de la cuota.'
    });
  }
  if (data.paymentType === 'INSTALLMENT' && data.principalStrategy) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['principalStrategy'],
      message: 'La estrategia solo corresponde a los abonos a capital.'
    });
  }
  if ((data.latitude == null) !== (data.longitude == null)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['latitude'],
      message: 'La latitud y la longitud deben enviarse juntas.'
    });
  }
});

export const roundCurrency = (value: number) =>
  roundMoney(value);

export async function receiptForAuthorizedPayment(
  req: Request,
  paymentId: string
): Promise<ReceiptSnapshot | null> {
  const auth = authOf(req);
  const assignedOnly = assignedPortfolioOnly(req);
  return sharedRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `SELECT receipt.snapshot
       FROM payment_receipts receipt
       JOIN payments p
         ON p.id = receipt.payment_id
        AND p.tenant_id = receipt.tenant_id
       JOIN loans l
         ON l.id = p.loan_id
        AND l.tenant_id = p.tenant_id
       WHERE receipt.tenant_id = $1
         AND receipt.payment_id = $2
         AND ($3::boolean = false OR l.assigned_to = $4)`,
      [auth.tenantId, paymentId, assignedOnly, auth.userId]
    );
    const snapshot = result.rows[0]?.snapshot as ReceiptSnapshot | undefined;
    if (!snapshot) return null;

    return applyReceiptBranding(client, auth.tenantId, snapshot);
  });
}

/**
 * Marca de la empresa aplicada al presentar, no al guardar.
 *
 * El comprobante inmutable conserva los datos que identifican
 * legalmente al emisor y toda la información financiera; eso no se
 * toca. El logotipo, el texto del pie y el tamaño de papel son
 * preferencias de presentación: si la empresa cambia su logotipo, un
 * recibo reimpreso hoy debe salir con el logotipo de hoy. Además, así
 * los recibos anteriores a esta función también los muestran, en vez
 * de quedar sin marca para siempre.
 */
export async function applyReceiptBranding(
  client: PoolClient,
  tenantId: string,
  snapshot: ReceiptSnapshot
): Promise<ReceiptSnapshot> {
  const branding = await client.query<{
    logoUrl: string | null;
    receiptFooter: string | null;
    paperSize: string | null;
    taxIdType: string | null;
  }>(
    `SELECT logo_url AS "logoUrl",
            receipt_footer AS "receiptFooter",
            receipt_paper_size AS "paperSize",
            CASE WHEN EXISTS(SELECT 1 FROM tenant_operator_versions v WHERE v.tenant_id=organizations.id) THEN
              (SELECT v.tax_id_type FROM tenant_operator_versions v WHERE v.tenant_id=organizations.id ORDER BY v.version LIMIT 1)
              ELSE tax_id_type END AS "taxIdType"
     FROM organizations
     WHERE id = $1`,
    [tenantId]
  );
  const brand = branding.rows[0];
  if (!brand) return snapshot;
  return {
    ...snapshot,
    company: {
      ...snapshot.company,
      logoUrl: brand.logoUrl,
      receiptFooter: brand.receiptFooter,
      paperSize: brand.paperSize === 'LETTER' ? 'LETTER' : 'A4',
      // El tipo de identificación fiscal solo se rellena si el recibo no
      // lo guardó: los recibos nuevos ya lo traen.
      taxIdType: snapshot.company.taxIdType ?? brand.taxIdType
    }
  };
}

export const auditQuerySchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25),
  // Las acciones llevan dígitos (FISCAL_IR2_LINE_CREATED) y las entidades, guiones (accounting-period).
  action: z.string().trim().max(80).regex(/^[A-Z0-9_]*$/).default(''),
  entityType: z.string().trim().max(80).regex(/^[a-z0-9_-]*$/).default(''),
  result: z.enum(['', 'SUCCESS', 'DENIED']).default(''),
  actorId: z.union([uuid, z.literal('')]).default(''),
  search: z.string().trim().max(120).default(''),
  from: z.union([dateTimeText(), z.literal('')]).default(''),
  to: z.union([dateTimeText(), z.literal('')]).default(''),
  /**
   * Atajo por familia de eventos, el mismo que resumen las tarjetas de la
   * pantalla de auditoría. Sin él, esas cifras se podían leer pero no se
   * podía ver de dónde salían.
   */
  group: z.enum(['', 'LAST_24H', 'ACCESS', 'SECURITY']).default(''),
  /**
   * Sección de auditoría: interna, seguridad, administración o plataforma.
   *
   * Es un filtro, no un permiso. Lo que puede verse lo decide el servidor a
   * partir de los permisos de quien pregunta, así que pedir una sección
   * ajena no la abre.
   */
  section: z.enum(['', 'INTERNAL', 'SECURITY', 'ADMIN', 'SYSTEM']).default(''),
  /** Sucursal del evento. Vacío no filtra; el alcance por sucursal sigue aparte. */
  branchId: z.union([uuid, z.literal('')]).default('')
}).strict();

export const roleFields = `
  r.id, r.code, r.name, r.description, r.permissions,
  r.is_system AS "isSystem", r.is_owner AS "isOwner",
  r.created_at AS "createdAt", r.updated_at AS "updatedAt",
  (SELECT COUNT(DISTINCT role_link.membership_id)::int
     FROM membership_roles role_link
    WHERE role_link.tenant_id = r.tenant_id
      AND role_link.role_id = r.id) AS "userCount"`;

export const rolePayloadSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(240).optional().nullable(),
  permissions: z.array(z.string()).max(PERMISSION_KEYS.length)
}).strict().superRefine((data, context) => {
  data.permissions.forEach((permission, index) => {
    if (!PERMISSION_KEYS.includes(permission as (typeof PERMISSION_KEYS)[number])) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['permissions', index],
        message: 'El permiso indicado no existe.'
      });
    }
  });
  const selected = new Set(data.permissions);
  data.permissions.forEach((permission) => {
    const dependencies = PERMISSION_DEPENDENCIES[
      permission as keyof typeof PERMISSION_DEPENDENCIES
    ] ?? [];
    dependencies.forEach((dependency) => {
      if (!selected.has(dependency)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['permissions'],
          message: `El permiso ${permission} también requiere ${dependency}.`
        });
      }
    });
  });
});

export const accessTime = z.string().regex(
  /^([01]\d|2[0-3]):[0-5]\d$/,
  'La hora debe usar el formato HH:mm.'
);

export const accessDays = z.array(z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(7)).min(1).max(7)
  .refine(
    (days) => new Set(days).size === days.length,
    'No repitas días en el horario.'
  );

export const accessScheduleSchema = z.object({
  name: z.string().trim().min(3).max(100),
  description: optionalText(300),
  restrictionsEnabled: z.boolean(),
  accessStartTime: accessTime,
  accessEndTime: accessTime,
  accessDays,
  allowHolidays: z.boolean()
}).strict().refine(
  (data) => data.accessStartTime !== data.accessEndTime,
  {
    path: ['accessEndTime'],
    message: 'La hora final debe ser diferente de la inicial.'
  }
);

export const teamMemberSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  firstName: personName.optional(),
  lastName: personName.optional(),
  username: usernameSchema,
  email: normalizedEmailSchema,
  password,
  roleId: uuid,
  additionalRoleIds: z.array(uuid).max(20).optional(),
  accessScheduleId: z.union([uuid, z.null()]).optional(),
  requirePasswordChange: z.boolean().default(true)
}).strict().superRefine((data, context) => {
  if (!data.name && (!data.firstName || !data.lastName)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['firstName'],
      message: 'Indica el nombre y el apellido.'
    });
  }
});

export const teamMemberUpdateSchema = z.object({
  firstName: personName.optional(),
  lastName: personName.optional(),
  username: usernameSchema.optional(),
  email: normalizedEmailSchema.optional(),
  roleId: uuid.optional(),
  /**
   * Roles adicionales al principal: un usuario puede tener varios a la vez
   * (Cajero + Servicio al cliente, Oficial de caja + Supervisor). Cambiar
   * roles nunca altera el tipo operativo, que se administra por separado.
   */
  additionalRoleIds: z.array(uuid).max(20).optional(),
  isActive: z.boolean().optional(),
  accessScheduleId: z.union([uuid, z.null()]).optional()
}).strict().refine((data) => Object.values(data).some((value) => value !== undefined), {
  message: 'Debes indicar al menos un dato que deseas cambiar.'
});

export const memberScheduleSchema = z.object({
  accessScheduleId: z.union([uuid, z.null()])
}).strict();

export const scheduleBypassSchema = z.object({
  ownerManagedSchedule: z.boolean().optional(),
  bypassScheduleRestrictions: z.boolean()
}).strict();

export const accessExceptionSchema = z.object({
  name: z.string().trim().min(3).max(120),
  reason: optionalText(500),
  validFrom: dateText,
  validUntil: dateText,
  accessStartTime: accessTime,
  accessEndTime: accessTime,
  accessDays,
  allowHolidays: z.boolean()
}).strict().superRefine((data, context) => {
  if (data.validUntil < data.validFrom) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['validUntil'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
  if (data.accessStartTime === data.accessEndTime) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['accessEndTime'],
      message: 'La hora final debe ser diferente de la inicial.'
    });
  }
});

export const resetMemberPasswordSchema = z.object({
  temporaryPassword: password,
  requirePasswordChange: z.boolean().default(true)
}).strict();

export const transferOwnershipSchema = z.object({
  targetMembershipId: uuid
}).strict();

/**
 * Consulta de disponibilidad de una identificación.
 *
 * `excludeClientId` permite editar un cliente sin que su propio documento
 * se reporte como duplicado.
 */
export const clientDocumentLookupSchema = z.object({
  documentType: z.enum(['CEDULA', 'PASSPORT', 'RNC']).default('CEDULA'),
  documentNumber: z.string().trim().min(3).max(40),
  issuingCountry: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).optional(),
  excludeClientId: uuid.optional()
});
