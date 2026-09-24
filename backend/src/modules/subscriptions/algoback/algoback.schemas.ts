import { z } from 'zod';
import type { RequestOperation } from './algoback.types.js';
import { ALGOBACK_PLAN_CONTRACT, EXTERNAL_PLAN_CODES } from '../plan-catalog.contract.js';

export const externalIdSchema = z.number().int().positive().safe();
export const contextSchema = z.object({ correlationId: z.string().uuid(), tenantId: z.string().uuid() }).strict();
export const emptyBodySchema = z.object({}).strict();
export const createCustomerSchema = z.object({
  nombre: z.string().trim().min(1).max(200),
  rnc: z.string().regex(/^\d{9}$/),
  email_notificaciones: z.string().email().optional()
}).strict();
export const externalPlanSchema = z.enum(EXTERNAL_PLAN_CODES);
export const commercialModuleSchema = z.enum([
  'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
]);
export const externalCycleSchema = z.enum(['mensual', 'anual']);
export const externalStateSchema = z.enum([
  'activa', 'suspendida', 'cancelada', 'cancelada_pendiente', 'expirada', 'vencida'
]);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const createSubscriptionSchema = z.object({
  tenant_id: externalIdSchema,
  plan: externalPlanSchema,
  ciclo: externalCycleSchema,
  fecha_primer_cobro: date,
  referencia_externa: z.string().uuid()
}).strict();
export const changeSubscriptionStateSchema = z.object({
  accion: z.enum(['activar', 'suspender', 'cancelar']),
  motivo: z.string().trim().min(1).max(500)
}).strict();
export const changeSubscriptionPlanSchema = z.object({
  plan: externalPlanSchema,
  ciclo: externalCycleSchema,
  aplicar: z.enum(['inmediato', 'proximo_ciclo'])
}).strict();
export const paymentSessionPurposeSchema = z.enum(['agregar_tarjeta', 'elegir_tarjeta']);
export const createPaymentSessionSchema = z.object({
  tenant_id: externalIdSchema,
  proposito: paymentSessionPurposeSchema
}).strict();
export const voidManualSchema = z.object({ motivo: z.string().trim().min(1).max(500) }).strict();
const pagination = z.object({ page: z.number().int().positive(), limit: z.number().int().positive(), total: z.number().int().nonnegative() });
const decimal = z.number().finite().nonnegative();
const maskedCard = z.string().trim().min(8).max(40)
  .regex(/^[A-Za-z][A-Za-z0-9 ]*\*{4}\d{4}$/);
const payment = z.object({
  pago_id: externalIdSchema, fecha: z.string().min(10).max(40), monto: decimal,
  moneda: z.enum(['USD', 'DOP']), estado: z.enum(['completado', 'anulado', 'fallido', 'pendiente']),
  metodo: z.string().max(40).optional(), encf: z.string().max(40).nullable().optional(),
  monto_origen: decimal.optional(), moneda_origen: z.enum(['USD', 'DOP']).optional(), tasa: decimal.optional()
});
const limit = z.number().int().positive().nullable();
/*
 * GET /api/w/planes, tal como lo publica AlgoBack (contrato centralizado, no
 * se adapta a AlgoCrédito): `codigo`, `precios`, `limites` con claves en
 * inglés y `modulos`. Estricto en todos los niveles: un campo nuevo o
 * renombrado es una respuesta inválida (ALGOBACK_RESPONSE_INVALID), no un
 * valor que se ignora. La traducción al modelo interno vive en el mapper.
 */
const remoteLimitsSchema = z.object({
  users: limit, clients: limit, activeLoans: limit, branches: limit, loanProducts: limit
}).strict();
/** Límite remoto -> clave de ALGOBACK_PLAN_CONTRACT. */
export const REMOTE_LIMIT_KEYS = {
  users: 'usuarios', clients: 'clientes', activeLoans: 'prestamos_activos',
  branches: 'sucursales', loanProducts: 'productos'
} as const satisfies Record<keyof z.infer<typeof remoteLimitsSchema>, string>;
const catalogPlanSchema = z.object({
  codigo: externalPlanSchema,
  nombre: z.string().trim().min(1).max(120),
  moneda: z.literal('USD'),
  precios: z.object({
    mensual: decimal.positive(),
    anual: decimal.positive(),
    equivalente_mensual_anual: decimal.positive()
  }).strict(),
  limites: remoteLimitsSchema,
  modulos: z.array(commercialModuleSchema).max(6)
    .refine(items => new Set(items).size === items.length, 'DUPLICATE_MODULE_CODE'),
  /*
   * Campos de compatibilidad que AlgoBack publica junto al contrato canónico.
   * Se declaran uno por uno (el objeto sigue siendo .strict(): cualquier otro
   * campo invalida la respuesta) y son opcionales, para no depender de que
   * AlgoBack los mantenga. Si vienen, tienen que decir lo mismo que el campo
   * canónico; después no se usan: el mapper lee codigo, precios, limites y
   * modulos. `incluye` es texto comercial; AlgoCrédito usa el suyo
   * (INCLUDED_FEATURES_BY_EXTERNAL_PLAN) y nunca autoriza con él.
   */
  plan: externalPlanSchema.optional(),
  precio_mensual: decimal.positive().optional(),
  precio_anual_por_mes: decimal.positive().optional(),
  incluye: z.array(z.string().trim().min(1).max(200)).max(40).optional()
}).strict().superRefine((plan, context) => {
  if ((plan.plan !== undefined && plan.plan !== plan.codigo)
      || (plan.precio_mensual !== undefined && plan.precio_mensual !== plan.precios.mensual)
      || (plan.precio_anual_por_mes !== undefined
          && plan.precio_anual_por_mes !== plan.precios.equivalente_mensual_anual)) {
    context.addIssue({ code: 'custom', message: 'ALGOBACK_PLAN_ALIAS_MISMATCH' });
  }
  const expected = ALGOBACK_PLAN_CONTRACT[plan.codigo];
  const mismatch = plan.nombre !== expected.name
    || plan.precios.mensual !== expected.priceMonthly
    || plan.precios.anual !== expected.priceYearly
    || plan.precios.equivalente_mensual_anual !== expected.priceYearlyPerMonth
    || (Object.keys(REMOTE_LIMIT_KEYS) as Array<keyof typeof REMOTE_LIMIT_KEYS>)
      .some(key => plan.limites[key] !== expected.limits[REMOTE_LIMIT_KEYS[key]]);
  if (mismatch) context.addIssue({ code: 'custom', message: 'ALGOBACK_PLAN_CONTRACT_MISMATCH' });
  const actual = [...plan.modulos].sort();
  const modules = [...expected.modules].sort();
  if (actual.length !== modules.length || actual.some((item, index) => item !== modules[index])) {
    context.addIssue({ code: 'custom', message: 'ALGOBACK_PLAN_MODULES_MISMATCH' });
  }
});
const catalogDataSchema = z.array(catalogPlanSchema).length(EXTERNAL_PLAN_CODES.length)
  .superRefine((plans, context) => {
    const codes = plans.map(plan => plan.codigo);
    if (new Set(codes).size !== EXTERNAL_PLAN_CODES.length
        || EXTERNAL_PLAN_CODES.some(code => !codes.includes(code))) {
      context.addIssue({ code: 'custom', message: 'ALGOBACK_CATALOG_INCOMPLETE' });
    }
  });
export const responseSchemas = {
  GET_PLANS: z.object({ success: z.literal(true), data: catalogDataSchema }).strict(),
  GET_SUBSCRIPTION: z.object({ success: z.literal(true), data: z.object({
    suscripcion_id: externalIdSchema, cliente: z.string().trim().min(1).max(200).optional(),
    estado: externalStateSchema, plan: externalPlanSchema, ciclo: externalCycleSchema,
    monto: decimal, moneda: z.literal('USD'), proximo_cobro: date.nullable(),
    tarjeta_recurrente: maskedCard.nullable().optional(),
    pagos_recientes: z.array(payment).max(20).optional()
  }) }),
  GET_PAYMENTS: z.object({ success: z.literal(true), data: z.array(payment), paginacion: pagination }),
  CREATE_CUSTOMER: z.object({ success: z.literal(true), data: z.object({
    tenant_id: externalIdSchema, nombre: z.string().trim().min(1).max(200).optional(),
    rnc: z.string().regex(/^\d{9}$/).optional()
  }) }),
  CREATE_SUBSCRIPTION: z.object({ success: z.literal(true), data: z.object({
    suscripcion_id: externalIdSchema, tenant_id: externalIdSchema,
    servicio: z.string().trim().min(1).max(120), plan: externalPlanSchema,
    ciclo: externalCycleSchema, monto: decimal, moneda: z.literal('USD'),
    estado: externalStateSchema, proximo_cobro: date.nullable()
  }) }),
  CHANGE_SUBSCRIPTION_STATE: z.object({ success: z.literal(true), data: z.object({
    suscripcion_id: externalIdSchema, estado: externalStateSchema
  }) }),
  CHANGE_SUBSCRIPTION_PLAN: z.object({ success: z.literal(true), data: z.object({
    suscripcion_id: externalIdSchema, plan: externalPlanSchema,
    ciclo: externalCycleSchema, aplicar: z.enum(['inmediato', 'proximo_ciclo']),
    prorrateo: z.null()
  }) }),
  CREATE_PAYMENT_SESSION: z.object({ success: z.literal(true), data: z.object({
    token: z.string().min(16).max(2048),
    expira_en: z.string().datetime({ offset: true })
  }).strict() }).strict(),
  CHARGE_SUBSCRIPTION: z.object({ success: z.literal(true), data: z.object({
    pago_id: externalIdSchema, resultado: z.enum(['aprobado', 'declinado'])
  }) }),
  VOID_MANUAL_PAYMENT: z.object({ success: z.literal(true), data: z.object({
    pago_id: externalIdSchema, estado: z.literal('anulado')
  }) })
} satisfies Record<RequestOperation, z.ZodTypeAny>;
export type AlgoBackResponse<O extends RequestOperation> = z.infer<(typeof responseSchemas)[O]>;
export const minimalResultSchema = z.object({
  tenantId: externalIdSchema.optional(), subscriptionId: externalIdSchema.optional(),
  paymentId: externalIdSchema.optional(),
  outcome: z.enum(['APPROVED', 'DECLINED', 'VOIDED', 'CREATED']).optional()
}).strict();
