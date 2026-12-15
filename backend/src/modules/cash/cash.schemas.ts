import { z } from 'zod';
import {partialWithoutDefaults, dateTimeText} from '../../shared/zod-compat.js';
import {
  dateText,
  money,
  NOTES_MIN_LENGTH,
  optionalText,
  uuid,
  notesText,
  reasonText,
  sensitiveReasonText
} from '../../shared/http/request-helpers.js';

export const paymentMethods = [
  'CASH',
  'TRANSFER',
  'BANK_DEPOSIT',
  'CARD',
  'CHECK',
  'DIRECT_DEBIT',
  'DIGITAL',
  'OTHER'
] as const;

export const paymentChannels = [
  'IN_PERSON',
  'BANK',
  'CARD_NETWORK',
  'CHECK',
  'DIGITAL',
  'OTHER'
] as const;

export const cashSessionStatuses = [
  'OPEN',
  'SUBMITTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'REOPENED',
  'CLOSED',
  'CANCELLED'
] as const;

const currency = z.string().trim().toUpperCase().regex(
  /^[A-Z]{3}$/,
  'La moneda debe usar un código de tres letras.'
);

/*
 * El motivo de caja es un motivo como cualquier otro.
 *
 * Estaba escrito aquí con su propio umbral de cinco y su propio mensaje, así
 * que una docena de operaciones de caja pedían más que el resto de la
 * aplicación sin ninguna razón de negocio: solo por vivir en otro archivo.
 * La migración 081 alineó las últimas cuatro restricciones que faltaban.
 */
const reason = reasonText(1000);

/**
 * Los topes de límite viajan como texto decimal exacto y se comparan siempre
 * en unidades mínimas (BigInt): un tope nunca pasa por punto flotante.
 */
const moneyText = z.string().trim().regex(
  /^\d{1,9}(\.\d{1,2})?$/,
  'Indica un monto válido con hasta dos decimales.'
);

const evidenceUrls = z.array(uuid).max(10).default([]);

const emptyToUndefined = (value: unknown) => (
  typeof value === 'string' && value.trim() === '' ? undefined : value
);

export const denominationLineSchema = z.object({
  denominationId: uuid,
  quantity: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(1_000_000)
}).strict();

function assertUniqueDenominations(
  lines: { denominationId: string }[],
  context: z.RefinementCtx,
  path: string
) {
  const seen = new Set(lines.map((line) => line.denominationId));
  if (seen.size !== lines.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: [path],
      message: 'No repitas la misma denominación.'
    });
  }
}

export const cashSettingsSchema = z.object({
  requireSessionForNonPrivileged: z.boolean(),
  requireReview: z.boolean(),
  // Compatibilidad temporal con clientes antiguos. No altera el flujo:
  // el propietario cierra su propia jornada de forma directa y auditada.
  allowOwnerSelfApproval: z.boolean().optional(),
  latePaymentPolicy: z.enum([
    'REVIEW_REQUIRED',
    'COMPLEMENTARY_SESSION',
    'POST_CLOSURE_ADJUSTMENT'
  ]),
  reason
}).strict();

export const cashPaymentMethodUpdateSchema = z.object({
  name: z.string().trim().min(2).max(80),
  requiresReference: z.boolean(),
  requiresEvidence: z.boolean(),
  producesPhysicalCash: z.boolean(),
  requiresBankReconciliation: z.boolean(),
  allowsDeferredConfirmation: z.boolean(),
  isActive: z.boolean(),
  reason
}).strict();

export const cashConfigurationSchema = z.object({
  settings: cashSettingsSchema.omit({ reason: true }),
  paymentMethods: z.array(
    cashPaymentMethodUpdateSchema.omit({ reason: true }).extend({
      code: z.enum(paymentMethods)
    }).strict()
  ).length(paymentMethods.length),
  reason
}).strict().superRefine((data, context) => {
  const codes = data.paymentMethods.map((method) => method.code);
  if (new Set(codes).size !== paymentMethods.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['paymentMethods'],
      message: 'Cada método de pago debe aparecer exactamente una vez.'
    });
  }
  if (!data.paymentMethods.find((method) => method.code === 'CASH')?.isActive) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['paymentMethods'],
      message: 'El método Efectivo debe permanecer activo.'
    });
  }
});

export const cashRegisterSchema = z.object({
  branchId: uuid,
  code: z.string().trim().toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{1,39}$/),
  name: z.string().trim().min(2).max(140),
  registerType: z.enum(['PHYSICAL', 'VIRTUAL']),
  currency,
  isDefault: z.boolean().default(false)
}).strict();

export const cashRegisterUpdateSchema = partialWithoutDefaults(cashRegisterSchema.omit({ branchId: true }))
  .extend({ reason })
  .strict();

export const cashRegisterStatusSchema = z.object({
  action: z.enum(['ACTIVATE', 'DEACTIVATE', 'ARCHIVE']),
  reason
}).strict();

/**
 * Una jornada se abre en una **sucursal**. La caja la resuelve el backend,
 * igual que en la asignación del cajero; `cashRegisterId` solo hace falta
 * cuando la empresa mantiene varias cajas en la misma sucursal.
 */
export const openCashSessionSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  cashRegisterId: z.preprocess(emptyToUndefined, uuid.optional()),
  responsibleUserId: uuid.optional(),
  /**
   * La jornada abre en cero; el efectivo entra por una entrega o por un
   * movimiento de fondo con billetes. Se admite el campo para que un cliente
   * antiguo no rompa el contrato, pero el servicio rechaza cualquier valor
   * distinto de cero.
   */
  openingAmount: money.or(z.literal(0)).optional().default(0),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  if (!data.branchId && !data.cashRegisterId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['branchId'],
      message: 'Indica la sucursal en la que abres la jornada.'
    });
  }
});

export const cashMovementSchema = z.object({
  movementType: z.enum([
    'ADDITIONAL_FUND',
    'WITHDRAWAL',
    'AUTHORIZED_EXPENSE',
    'DEPOSIT',
    'FORMAL_ADJUSTMENT',
    'OTHER'
  ]),
  direction: z.enum(['INFLOW', 'OUTFLOW']),
  category: z.string().trim().min(2).max(80),
  amount: money,
  reason,
  expenseId: uuid.optional(),
  bankAccountId: uuid.optional(),
  evidenceUrls,
  denominationLines: z.array(denominationLineSchema).max(30).default([]),
  /**
   * Autorización previa cuando la operación excede un límite configurado.
   * Sin ella, exceder el límite nunca se aprueba de forma automática.
   */
  limitExceptionId: uuid.optional(),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.denominationLines, context, 'denominationLines');
  if (data.movementType === 'AUTHORIZED_EXPENSE'
      && (data.direction !== 'OUTFLOW' || !data.expenseId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['expenseId'],
      message: 'El gasto autorizado debe pagar una cuenta por pagar registrada.' });
  }
  if (data.expenseId && data.movementType !== 'AUTHORIZED_EXPENSE') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['expenseId'],
      message: 'Solo un gasto autorizado admite una cuenta por pagar.' });
  }
  const bankTransfer = (data.movementType === 'DEPOSIT' && data.direction === 'OUTFLOW')
    || (data.movementType === 'WITHDRAWAL' && data.direction === 'INFLOW');
  if (bankTransfer && !data.bankAccountId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['bankAccountId'],
      message: 'Selecciona la cuenta bancaria vinculada al mayor.' });
  }
  if (!bankTransfer && data.bankAccountId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['bankAccountId'],
      message: 'Esta operación no mueve una cuenta bancaria.' });
  }
});

export const cashMovementReverseSchema = z.object({
  reason
}).strict();

export const cashDeclarationLineSchema = z.object({
  method: z.enum(paymentMethods),
  declaredAmount: z.coerce.number().min(0).max(999_999_999),
  reference: optionalText(160),
  evidenceUrls,
  denominationLines: z.array(denominationLineSchema).max(30).default([])
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.denominationLines, context, 'denominationLines');
});

export const submitCashSessionSchema = z.object({
  declarations: z.array(cashDeclarationLineSchema).min(1).max(8),
  observations: optionalText(1000),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  const methods = data.declarations.map((line) => line.method);
  if (new Set(methods).size !== methods.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['declarations'],
      message: 'No repitas métodos de pago en la declaración.'
    });
  }
  if (!methods.includes('CASH')) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['declarations'],
      message: 'Debes declarar el efectivo contado.'
    });
  }
});

export const cashReviewSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const cashDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason,
  allowDifferenceException: z.boolean().default(false)
}).strict();

export const cashCloseSchema = z.object({
  reason
}).strict();

export const cashReopenSchema = z.object({
  reason
}).strict();

/**
 * Un cajero se asigna a una **sucursal**. La caja es una entidad técnica que
 * el backend resuelve solo: nadie tiene que crear ni elegir "Caja-1".
 *
 * `cashRegisterId` sigue aceptándose para las instalaciones que sí abrieron
 * varias cajas en la misma sucursal y quieren señalar una en concreto. Con
 * uno de los dos basta.
 */
/**
 * Cambio de caja de un cajero, dentro de su misma sucursal.
 *
 * Es una sola operación: la asignación vigente se deshabilita y nace otra en
 * la caja de destino. Hacerlo en dos llamadas desde el navegador dejaría al
 * cajero fuera de Caja si la segunda fallara.
 *
 * **No lleva sucursal a propósito.** Cambiar de caja y cambiar de sucursal no
 * son la misma decisión: la ventanilla la decide el oficial de caja de esa
 * sucursal; a qué sucursal pertenece una persona lo decide quien administra
 * usuarios. Mezclarlas dejaría a un supervisor de sucursal moviendo personal
 * a otra sucursal, que no es asunto suyo.
 *
 * El cambio de sucursal se hace en dos pasos: primero se autoriza a la
 * persona en la nueva sucursal desde Usuarios, y después el oficial de caja de
 * esa sucursal le asigna una caja.
 */
export const transferCashierSchema = z.object({
  cashRegisterId: uuid,
  reason
}).strict();

export const assignCashierSchema = z.object({
  branchId: uuid,
  // Caja física es opcional: nombrar Cajero y asignarlo a una ventanilla son
  // decisiones distintas. Si viene, se crea además asignación de Caja.
  cashRegisterId: uuid.optional(),
  cashierUserId: uuid,
  reason,
  effectiveFrom: dateText,
  effectiveUntil: z.preprocess(emptyToUndefined, dateText.optional())
}).strict().superRefine((data, context) => {
  if (data.effectiveFrom && data.effectiveUntil && data.effectiveUntil < data.effectiveFrom) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['effectiveUntil'],
      message: 'La vigencia hasta no puede ser anterior a la vigencia desde.'
    });
  }
});

export const cashierAssignmentStatusSchema = z.object({
  action: z.literal('DISABLE'),
  reason
}).strict();

export const cashierAssignmentListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(['ACTIVE', 'INACTIVE']).optional()
  ),
  cashierUserId: z.preprocess(emptyToUndefined, uuid.optional())
}).strict();

export const assignOfficerSchema = z.object({
  branchId: uuid,
  /**
   * La moneda la define la sucursal. Se acepta por compatibilidad con
   * clientes antiguos, pero el servicio usa siempre la de la sucursal y
   * rechaza cualquier valor que no coincida.
   */
  currency: currency.optional(),
  officerUserId: uuid,
  reason,
  effectiveFrom: z.preprocess(emptyToUndefined, dateText.optional()),
  effectiveUntil: z.preprocess(emptyToUndefined, dateText.optional())
}).strict().superRefine((data, context) => {
  if (data.effectiveFrom && data.effectiveUntil && data.effectiveUntil < data.effectiveFrom) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['effectiveUntil'],
      message: 'La vigencia hasta no puede ser anterior a la vigencia desde.'
    });
  }
});

export const officerAssignmentStatusSchema = z.object({
  action: z.enum(['ENABLE', 'DISABLE']),
  reason
}).strict();

export const officerAssignmentListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(['ACTIVE', 'INACTIVE']).optional()
  ),
  officerUserId: z.preprocess(emptyToUndefined, uuid.optional())
}).strict();

export const cashListSchema = z.object({
  page: z.preprocess(emptyToUndefined, z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1)),
  limit: z.preprocess(
    emptyToUndefined,
    z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(25)
  ),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(cashSessionStatuses).optional()
  ),
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  currency: z.preprocess(emptyToUndefined, currency.optional()),
  responsibleUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  from: z.preprocess(emptyToUndefined, dateText.optional()),
  to: z.preprocess(emptyToUndefined, dateText.optional())
}).strict().superRefine((data, context) => {
  if (data.from && data.to && data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});

export const cashDailySummarySchema = z.object({
  date: z.preprocess(emptyToUndefined, dateText.optional()),
  branchId: z.preprocess(emptyToUndefined, uuid.optional())
}).strict();

export const eligibleCashSessionQuerySchema = z.object({
  currency,
  method: z.enum(paymentMethods)
}).strict();

export const cashPaymentFieldsSchema = z.object({
  cashSessionId: uuid.optional().nullable(),
  paymentChannel: z.enum(paymentChannels).optional(),
  synchronizedAt: dateTimeText({ offset: true }).optional()
});

// --- Bóveda, custodia del oficial, denominaciones y entregas -------------

export const custodyPolicySchema = z.object({
  officerAllocationPercent: z.coerce.number().min(0.01).max(100),
  reason
}).strict();

/*
 * Todo movimiento de bóveda declara sus billetes.
 *
 * El importe sigue viajando porque es lo que la persona quiso hacer, pero el
 * servidor lo contrasta contra la suma del desglose y rechaza la operación si
 * no coinciden: son la misma cantidad contada dos veces, y una bóveda cuyo
 * total y composición puedan separarse no sirve para cuadrar nada.
 */
export const vaultFundInSchema = z.object({
  branchId: uuid,
  currency,
  amount: money,
  lines: z.array(denominationLineSchema).min(1).max(30),
  reason,
  /**
   * Autorización previa cuando la operación excede un límite configurado.
   * Sin ella, exceder el límite nunca se aprueba de forma automática.
   */
  limitExceptionId: uuid.optional(),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.lines, context, 'lines');
});

export const vaultWithdrawalSchema = z.object({
  branchId: uuid,
  currency,
  amount: money,
  lines: z.array(denominationLineSchema).min(1).max(30),
  reason,
  /**
   * Autorización previa cuando la operación excede un límite configurado.
   * Sin ella, exceder el límite nunca se aprueba de forma automática.
   */
  limitExceptionId: uuid.optional(),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.lines, context, 'lines');
});

/**
 * Apertura de custodia del oficial.
 *
 * El oficial declara qué billetes se lleva. La política sigue mandando, pero
 * como **tope**: el porcentaje de la bóveda es el máximo que puede sacar, no
 * una cifra exacta que tenga que componer. Tenía que ser así: el 60 % de una
 * bóveda con RD$ 1,000,001 son RD$ 600,000.60, y no existe forma física de
 * llevarse sesenta centavos.
 */
export const openCustodySchema = z.object({
  branchId: uuid,
  currency,
  lines: z.array(denominationLineSchema).min(1).max(30),
  /**
   * Autorización previa cuando la operación excede un límite configurado.
   * Sin ella, exceder el límite nunca se aprueba de forma automática.
   */
  limitExceptionId: uuid.optional(),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.lines, context, 'lines');
});

/**
 * Apertura y cierre del día de la bóveda.
 *
 * Quien cuenta declara únicamente lo que ve. La cantidad esperada no se
 * recibe: la calcula el servidor desde el inventario, porque un conteo a
 * ciegas en el que el contador conoce el resultado no es un conteo.
 */
export const vaultDayCountSchema = z.object({
  branchId: uuid,
  currency,
  lines: z.array(z.object({
    denominationId: uuid,
    declaredQuantity: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(1_000_000)
  }).strict()).max(60).default([]),
  notes: z.string()
    .trim()
    .max(1000, 'Las observaciones admiten hasta 1000 caracteres.')
    .refine((value) => value.length === 0 || value.length >= NOTES_MIN_LENGTH,
      `Escribe al menos ${NOTES_MIN_LENGTH} caracteres o deja las observaciones en blanco.`)
    .optional()
    .default(''),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.lines, context, 'lines');
});

export const custodyCloseSchema = z.object({
  reason
}).strict();

export const custodyReviewSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const custodyDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason,
  allowDifferenceException: z.boolean().default(false)
}).strict();

export const custodyReopenSchema = z.object({
  reason
}).strict();

/**
 * El fondo se entrega a un **cajero en su sucursal**. La caja la resuelve el
 * backend; `cashRegisterId` solo se envía cuando la empresa mantiene varias
 * cajas en la misma sucursal.
 */
export const registerDeliverySchema = z.object({
  cashierUserId: uuid,
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  cashRegisterId: z.preprocess(emptyToUndefined, uuid.optional()),
  deliveryType: z.enum(['OPENING', 'ADDITIONAL']),
  amount: money,
  lines: z.array(denominationLineSchema).min(1).max(30),
  reason,
  /**
   * Autorización previa cuando la operación excede un límite configurado.
   * Sin ella, exceder el límite nunca se aprueba de forma automática.
   */
  limitExceptionId: uuid.optional(),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  if (!data.branchId && !data.cashRegisterId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['branchId'],
      message: 'Indica la sucursal del cajero que recibe el fondo.'
    });
  }
  assertUniqueDenominations(data.lines, context, 'lines');
});

export const registerReturnSchema = z.object({
  cashSessionId: uuid,
  amount: money,
  lines: z.array(denominationLineSchema).min(1).max(30),
  reason,
  /**
   * Autorización previa cuando la operación excede un límite configurado.
   * Sin ella, exceder el límite nunca se aprueba de forma automática.
   */
  limitExceptionId: uuid.optional(),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.lines, context, 'lines');
});

export const confirmDeliverySchema = z.object({
  confirmedAmount: money,
  lines: z.array(denominationLineSchema).min(1).max(30),
  reason: optionalText(1000)
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.lines, context, 'lines');
});

export const cancelDeliverySchema = z.object({
  reason
}).strict();

/**
 * Código humano del cajero (quién atendió): CAJ0001, CAJEPRUEBA, CAJ-MARIA.
 *
 * Se normaliza a mayúsculas, así la unicidad por empresa no distingue
 * mayúsculas de minúsculas (la base exige la misma forma, 158). Letras,
 * números, guion y subrayado; de 2 a 20 caracteres, sin empezar ni terminar
 * en separador. No es un consecutivo ni depende de sucursal, caja o jornada.
 */
export const cashierCodeSchema = z.object({
  code: z.string().trim().toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,18}[A-Z0-9]$/, 'Usa de 2 a 20 letras, números, guiones o subrayados, sin empezar ni terminar en separador.'),
  reason
}).strict();

export const deliveryListSchema = z.object({
  status: z.preprocess(
    emptyToUndefined,
    z.enum(['PENDING_CONFIRMATION', 'CONFIRMED', 'REJECTED', 'CANCELLED']).optional()
  ),
  cashierUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  cashSessionId: z.preprocess(emptyToUndefined, uuid.optional())
}).strict();

const cashLimitScopes = ['TENANT', 'BRANCH', 'VAULT', 'OFFICER', 'CASHIER'] as const;
const cashLimitKinds = ['SINGLE', 'DAILY', 'CUSTODY_CASH'] as const;
const cashOperationTypes = [
  'PAYMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'FUND_DELIVERY', 'FUND_RETURN',
  'VAULT_FUND', 'VAULT_WITHDRAWAL', 'CUSTODY_OPEN'
] as const;

export const cashLimitPolicySchema = z.object({
  scopeType: z.enum(cashLimitScopes),
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  vaultId: z.preprocess(emptyToUndefined, uuid.optional()),
  subjectUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  currency,
  operationType: z.enum(['ANY', ...cashOperationTypes]),
  maxSingleAmount: z.preprocess(emptyToUndefined, moneyText.optional()),
  maxDailyTotal: z.preprocess(emptyToUndefined, moneyText.optional()),
  maxCustodyCash: z.preprocess(emptyToUndefined, moneyText.optional()),
  effectiveFrom: z.preprocess(emptyToUndefined, dateText.optional()),
  effectiveUntil: z.preprocess(emptyToUndefined, dateText.optional()),
  changeReason: reason
}).strict().superRefine((data, context) => {
  if (!data.maxSingleAmount && !data.maxDailyTotal && !data.maxCustodyCash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maxSingleAmount'],
      message: 'Configura al menos un tope: por operación, diario o de efectivo en custodia.'
    });
  }
  if (data.effectiveFrom && data.effectiveUntil && data.effectiveUntil < data.effectiveFrom) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['effectiveUntil'],
      message: 'La vigencia hasta no puede ser anterior a la vigencia desde.'
    });
  }
  // Cada alcance exige exactamente sus identificadores, igual que el CHECK
  // de PostgreSQL: así el error llega como validación y no como fallo de base.
  const shapes: Record<string, boolean> = {
    TENANT: !data.branchId && !data.vaultId && !data.subjectUserId,
    BRANCH: !!data.branchId && !data.vaultId && !data.subjectUserId,
    VAULT: !!data.branchId && !!data.vaultId && !data.subjectUserId,
    OFFICER: !!data.subjectUserId && !data.vaultId,
    CASHIER: !!data.subjectUserId && !data.vaultId
  };
  if (!shapes[data.scopeType]) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['scopeType'],
      message: 'El alcance seleccionado no coincide con la sucursal, bóveda o usuario indicados.'
    });
  }
  if (data.maxCustodyCash && data.scopeType === 'CASHIER') {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maxCustodyCash'],
      message: 'El efectivo máximo bajo custodia solo aplica a empresa, sucursal, bóveda u oficial.'
    });
  }
});

export const cashLimitPolicyRetireSchema = z.object({
  reason
}).strict();

export const cashLimitPolicyListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  scopeType: z.preprocess(emptyToUndefined, z.enum(cashLimitScopes).optional()),
  currency: z.preprocess(emptyToUndefined, currency.optional()),
  operationType: z.preprocess(
    emptyToUndefined,
    z.enum(['ANY', ...cashOperationTypes]).optional()
  ),
  status: z.preprocess(emptyToUndefined, z.enum(['ACTIVE', 'INACTIVE']).optional()),
  subjectUserId: z.preprocess(emptyToUndefined, uuid.optional())
}).strict();

export const cashLimitExceptionSchema = z.object({
  branchId: uuid,
  vaultId: z.preprocess(emptyToUndefined, uuid.optional()),
  subjectUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  currency,
  operationType: z.enum(cashOperationTypes),
  limitKind: z.enum(cashLimitKinds),
  requestedAmount: moneyText,
  reason,
  idempotencyKey: uuid
}).strict();

export const cashLimitExceptionDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reason,
  password: z.string().min(1, 'Confirma tu contraseña.').max(200),
  totpCode: z.preprocess(
    emptyToUndefined,
    z.string().trim().regex(/^\d{6}$/, 'El código debe tener 6 dígitos.').optional()
  )
}).strict();

export const cashLimitExceptionListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CONSUMED', 'CANCELLED']).optional()
  ),
  subjectUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  operationalDate: z.preprocess(emptyToUndefined, dateText.optional())
}).strict();

const cashTransferTypes = [
  'VAULT_TO_OFFICER', 'OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER',
  'OFFICER_TO_VAULT', 'VAULT_TO_VAULT', 'EXTRAORDINARY'
] as const;

const cashTransferStatuses = [
  'REQUESTED', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'RECONCILED',
  'REJECTED', 'CANCELLED', 'REVERSED'
] as const;

export const cashTransferRequestSchema = z.object({
  transferType: z.enum(cashTransferTypes),
  sourceBranchId: uuid,
  destinationBranchId: uuid,
  senderUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  receiverUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  cashRegisterId: z.preprocess(emptyToUndefined, uuid.optional()),
  amount: money,
  reason,
  evidenceUrls,
  isExtraordinary: z.boolean().optional(),
  extraordinaryReason: z.preprocess(
    emptyToUndefined,
    notesText(1000).optional()
  ),
  recoverySessionId: uuid.optional(),
  idempotencyKey: uuid
}).strict().superRefine((data, context) => {
  if (data.recoverySessionId && (data.transferType !== 'CASHIER_TO_OFFICER' || !data.isExtraordinary)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['recoverySessionId'],
      message: 'La recuperación exige una devolución extraordinaria de cajero a oficial.'
    });
  }
  // Una transferencia extraordinaria rompe el circuito habitual y por eso
  // exige su propia justificación, además del motivo general.
  if (data.isExtraordinary && !data.extraordinaryReason) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['extraordinaryReason'],
      message: 'Explica por qué esta transferencia es extraordinaria.'
    });
  }
  if (data.transferType === 'EXTRAORDINARY' && !data.isExtraordinary) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['isExtraordinary'],
      message: 'Una transferencia extraordinaria debe marcarse como tal.'
    });
  }
  const needsSender = ['OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER', 'OFFICER_TO_VAULT'];
  if (needsSender.includes(data.transferType) && !data.senderUserId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['senderUserId'],
      message: 'Indica quién entrega el efectivo.'
    });
  }
  const needsReceiver = ['VAULT_TO_OFFICER', 'OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER'];
  if (needsReceiver.includes(data.transferType) && !data.receiverUserId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['receiverUserId'],
      message: 'Indica quién recibe el efectivo.'
    });
  }
  if (['VAULT_TO_OFFICER', 'OFFICER_TO_VAULT', 'OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER'].includes(data.transferType)
    && data.sourceBranchId !== data.destinationBranchId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['destinationBranchId'],
      message: 'Este flujo exige la misma sucursal. Para otra sucursal utiliza el traslado entre bóvedas.'
    });
  }
  if (data.transferType === 'VAULT_TO_VAULT'
    && data.sourceBranchId === data.destinationBranchId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['destinationBranchId'],
      message: 'Un traslado entre bóvedas exige sucursales distintas.'
    });
  }
});

export const cashTransferDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason
}).strict();

export const cashTransferDispatchSchema = z.object({
  lines: z.array(denominationLineSchema).min(1).max(30)
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.lines, context, 'lines');
});

export const cashTransferReceiveSchema = z.object({
  lines: z.array(denominationLineSchema).min(1).max(30)
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.lines, context, 'lines');
});

export const cashTransferReversalSchema = z.object({
  reason,
  idempotencyKey: uuid
}).strict();

export const cashTransferListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  status: z.preprocess(emptyToUndefined, z.enum(cashTransferStatuses).optional()),
  transferType: z.preprocess(emptyToUndefined, z.enum(cashTransferTypes).optional()),
  participantUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  operationalDate: z.preprocess(emptyToUndefined, dateText.optional())
}).strict();

const cashAuditTypes = ['CASHIER', 'OFFICER', 'VAULT'] as const;
const cashAuditStatuses = ['OPEN', 'DECLARED', 'RESOLVED', 'CANCELLED'] as const;

/**
 * Solicitar un arqueo abre un bloqueo operativo sobre una caja o bóveda en
 * producción, así que exige reautenticación además del permiso.
 */
export const cashAuditRequestSchema = z.object({
  auditType: z.enum(cashAuditTypes),
  branchId: uuid,
  cashRegisterId: z.preprocess(emptyToUndefined, uuid.optional()),
  custodianUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  witnessUserIds: z.array(uuid).max(5).optional(),
  password: z.string().min(1, 'Confirma tu contraseña.').max(200),
  totpCode: z.preprocess(
    emptyToUndefined,
    z.string().trim().regex(/^\d{6}$/, 'El código debe tener 6 dígitos.').optional()
  ),
  idempotencyKey: uuid
}).strict();

export const cashAuditDeclarationSchema = z.object({
  lines: z.array(denominationLineSchema).min(1).max(30),
  observations: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(2000).optional()
  ),
  evidenceUrls
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.lines, context, 'lines');
});

export const cashAuditSignatureSchema = z.object({
  note: z.preprocess(emptyToUndefined, z.string().trim().max(1000).optional())
}).strict();

export const cashAuditResolutionSchema = z.object({
  result: z.enum(['APPROVED', 'OBSERVED', 'ESCALATED']),
  resolutionNotes: notesText(2000),
  password: z.string().min(1, 'Confirma tu contraseña.').max(200),
  totpCode: z.preprocess(
    emptyToUndefined,
    z.string().trim().regex(/^\d{6}$/, 'El código debe tener 6 dígitos.').optional()
  )
}).strict();

export const cashAuditListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  status: z.preprocess(emptyToUndefined, z.enum(cashAuditStatuses).optional()),
  auditType: z.preprocess(emptyToUndefined, z.enum(cashAuditTypes).optional()),
  custodianUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  operationalDate: z.preprocess(emptyToUndefined, dateText.optional()),
  from: z.preprocess(emptyToUndefined, dateText.optional()),
  to: z.preprocess(emptyToUndefined, dateText.optional()),
  /** Paginación opcional: sin `page` la respuesta sigue siendo la lista completa. */
  page: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(100000).optional()),
  pageSize: z.preprocess(emptyToUndefined, z.coerce.number().int().refine(
    (value) => [10, 25, 50, 100].includes(value), 'Tamaño de página no permitido.'
  ).optional()),
}).strict().superRefine((data, context) => {
  if (data.from && data.to && data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});

const cashDifferenceOrigins = [
  'CASHIER_CLOSURE', 'OFFICER_CLOSURE', 'VAULT_CLOSURE',
  'SURPRISE_AUDIT', 'CASH_TRANSFER', 'DENOMINATION_COUNT', 'FUND_DELIVERY'
] as const;

const cashDifferenceStatuses = [
  'PENDING_EXPLANATION', 'UNDER_REVIEW', 'JUSTIFIED', 'APPROVED',
  'REJECTED', 'ESCALATED', 'CLOSED'
] as const;

const cashDifferenceClassifications = [
  'COUNTING_ERROR', 'REGISTRATION_ERROR', 'PENDING_DEPOSIT', 'ROUNDING',
  'SYSTEM_ERROR', 'CASH_LOSS', 'UNDER_INVESTIGATION', 'OTHER'
] as const;

export const cashDifferenceExplanationSchema = z.object({
  classification: z.enum(cashDifferenceClassifications),
  explanation: notesText(2000),
  evidenceUrls
}).strict();

export const cashDifferenceDecisionSchema = z.object({
  decision: z.enum(['JUSTIFY', 'APPROVED', 'REJECTED', 'ESCALATED']),
  notes: notesText(2000),
  escalatedTo: z.preprocess(emptyToUndefined, uuid.optional())
}).strict();

export const cashDifferenceClosureSchema = z.object({
  resolution: notesText(2000),
  /**
   * Registra el asiento compensatorio en la bóveda. La diferencia nunca se
   * corrige editando el movimiento original.
   */
  registerCompensation: z.boolean().default(true),
  /**
   * Billetes del compensatorio.
   *
   * Normalmente no hace falta: el conteo que abrió la diferencia ya dice qué
   * denominaciones sobraban o faltaban, y de ahí se deduce. Solo se declara
   * cuando el conteo mezcla sentidos —aparecieron billetes de una
   * denominación y desaparecieron de otra— y por tanto no hay una única
   * composición que explique el movimiento.
   */
  compensationLines: z.array(denominationLineSchema).max(30).default([])
}).strict().superRefine((data, context) => {
  assertUniqueDenominations(data.compensationLines, context, 'compensationLines');
});

export const cashDifferenceTolerancePolicySchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  currency,
  origin: z.preprocess(
    emptyToUndefined,
    z.enum(cashDifferenceOrigins).optional()
  ),
  toleranceAmount: moneyText,
  additionalApprovalAmount: z.preprocess(emptyToUndefined, moneyText.optional()),
  recurrenceWindowDays: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(365).default(30),
  recurrenceAlertThreshold: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(3),
  shortageAccountCode: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(40).optional()
  ),
  overageAccountCode: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(40).optional()
  ),
  changeReason: reason
}).strict().superRefine((data, context) => {
  if (data.additionalApprovalAmount
    && Number(data.additionalApprovalAmount) < Number(data.toleranceAmount)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['additionalApprovalAmount'],
      message: 'El monto de aprobación adicional no puede ser menor que la tolerancia.'
    });
  }
});

/**
 * Conteo físico de una bóveda. El total declarado se compara contra el saldo
 * del libro de la bóveda, y el desglose contra las cantidades esperadas por
 * denominación. Una diferencia en el desglose importa aunque el total cuadre.
 */
/*
 * Conteo físico de una bóveda.
 *
 * El desglose declara únicamente lo que se contó. La cantidad esperada no se
 * recibe: aceptarla convertía el control en una afirmación de quien contaba
 * —enviaba las dos caras de la comparación— y el servidor no puede hoy
 * calcularla, porque la bóveda no lleva inventario por denominación.
 */
export const cashVaultCountSchema = z.object({
  declaredTotal: moneyText,
  denominationLines: z.array(z.object({
    denominationId: uuid,
    declaredQuantity: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(1_000_000)
  }).strict()).max(60).default([]),
  observations: notesText(2000),
  evidenceUrls
}).strict();

export const cashDifferenceListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(cashDifferenceStatuses).optional()
  ),
  origin: z.preprocess(emptyToUndefined, z.enum(cashDifferenceOrigins).optional()),
  responsibleUserId: z.preprocess(emptyToUndefined, uuid.optional()),
  differenceType: z.preprocess(
    emptyToUndefined,
    z.enum(['SHORTAGE', 'OVERAGE']).optional()
  ),
  from: z.preprocess(emptyToUndefined, dateText.optional()),
  to: z.preprocess(emptyToUndefined, dateText.optional()),
  /** Paginación opcional: sin `page` la respuesta sigue siendo la lista completa. */
  page: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(100000).optional()),
  pageSize: z.preprocess(emptyToUndefined, z.coerce.number().int().refine(
    (value) => [10, 25, 50, 100].includes(value), 'Tamaño de página no permitido.'
  ).optional()),
}).strict().superRefine((data, context) => {
  if (data.from && data.to && data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});

export const cashDifferenceReportSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  from: dateText,
  to: dateText,
  groupBy: z.enum(['BRANCH', 'USER', 'ORIGIN', 'TYPE']).default('BRANCH')
}).strict().superRefine((data, context) => {
  if (data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});

/**
 * Efectivo histórico anterior al módulo de Caja (128, M-legacy).
 *
 * El importe no se elige: lo dicen los cobros que lo dejaron en la cuenta de
 * control. Si viene, se comprueba contra lo pendiente y se rechaza cuando no
 * coincide; el motivo es obligatorio porque el trámite es administrativo y
 * queda en la auditoría.
 */
export const cashLegacyListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  currency: z.preprocess(emptyToUndefined, currency.optional())
}).strict();

export const cashLegacyRegularizationSchema = z.object({
  branchId: uuid,
  currency,
  custody: z.enum(['VAULT', 'CASHIER', 'OFFICER']),
  amount: money.optional(),
  reason: sensitiveReasonText(500)
}).strict();
