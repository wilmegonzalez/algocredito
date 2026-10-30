import {dateTimeText} from '../../../shared/zod-compat.js';
import { z } from 'zod';
import { OPTIONAL_FEATURE_KEYS } from '../../../shared/entitlements.contract.js';
import type { RequestOperation } from './algoback.types.js';
import { EXTERNAL_PLAN_CODES, EXTERNAL_SUBSCRIPTION_PLAN_CODES, INTERNAL_FULL_PLAN } from '../plan-catalog.contract.js';

export const externalIdSchema = z.number().refine(Number.isInteger, 'Expected integer, received float').positive().safe();
export const contextSchema = z.object({ correlationId: z.string().guid('Invalid uuid'), tenantId: z.string().guid('Invalid uuid') }).strict();
export const emptyBodySchema = z.object({}).strict();
export const createCustomerSchema = z.object({
  nombre: z.string().trim().min(1).max(200),
  rnc: z.string().max(100),
  email_notificaciones: z.string().email()
}).strict();
export const externalPlanSchema = z.enum(EXTERNAL_PLAN_CODES);
export const subscriptionPlanSchema = z.enum(EXTERNAL_SUBSCRIPTION_PLAN_CODES);
export const commercialModuleSchema = z.enum(OPTIONAL_FEATURE_KEYS as [typeof OPTIONAL_FEATURE_KEYS[number], ...typeof OPTIONAL_FEATURE_KEYS[number][]]);
export const externalCycleSchema = z.enum(['mensual', 'anual']);
export const externalStateSchema = z.enum([
  'activa', 'suspendida', 'cancelada', 'cancelada_pendiente', 'expirada', 'vencida', 'pendiente_pago'
]);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const createSubscriptionSchema = z.object({
  tenant_id: externalIdSchema,
  plan: externalPlanSchema,
  ciclo: externalCycleSchema,
  fecha_primer_cobro: date.optional(),
  cobrar_ahora:z.boolean().optional(),
  referencia_externa: z.string().guid('Invalid uuid')
}).strict().refine(value=>!value.cobrar_ahora||value.fecha_primer_cobro===undefined,'IMMEDIATE_CHARGE_DATE_FORBIDDEN');
export const changeSubscriptionStateSchema = z.object({
  accion: z.enum(['activar', 'suspender', 'cancelar']),
  motivo: z.string().trim().min(1).max(500).optional()
}).strict();
export const changeSubscriptionPlanSchema = z.object({
  plan: externalPlanSchema,
  ciclo: externalCycleSchema,
  aplicar: z.enum(['inmediato', 'proximo_ciclo'])
}).strict();
export const paymentSessionPurposeSchema = z.enum([
  'agregar_tarjeta', 'elegir_tarjeta', 'eliminar_tarjeta'
]);
export const createPaymentSessionSchema = z.object({
  tenant_id: externalIdSchema,
  proposito: paymentSessionPurposeSchema
}).strict();
export const voidManualSchema = z.object({ motivo: z.string().trim().min(1).max(500) }).strict();
const pagination = z.object({ page: z.number().refine(Number.isInteger, 'Expected integer, received float').positive(), limit: z.number().refine(Number.isInteger, 'Expected integer, received float').positive(), total: z.number().refine(Number.isInteger, 'Expected integer, received float').nonnegative() });
const decimal = z.number().finite().nonnegative();
const maskedCard = z.string().trim().min(8).max(40)
  .regex(/^[A-Za-z][A-Za-z0-9 ]*\*{4}\d{4}$/);
const payment = z.object({
  pago_id: externalIdSchema, fecha: z.string().min(10).max(40), monto: decimal,
  moneda: z.enum(['USD', 'DOP']), estado: z.enum(['completado', 'anulado', 'fallido', 'pendiente']),
  metodo: z.string().max(40).optional(), encf: z.string().max(40).nullable().optional(),
  monto_origen: decimal.optional(), moneda_origen: z.enum(['USD', 'DOP']).optional(), tasa: decimal.optional()
});
const limit = z.number().refine(Number.isInteger, 'Expected integer, received float').positive().nullable();
/*
 * GET /api/w/planes, tal como lo publica AlgoBack (contrato centralizado, no
 * se adapta a AlgoCrédito): `codigo`, `precios`, `limites` con claves en
 * inglés y `modulos`. Estricto en todos los niveles: un campo nuevo o
 * renombrado es una respuesta inválida (ALGOBACK_RESPONSE_INVALID), no un
 * valor que se ignora. La traducción al modelo interno vive en el mapper.
 *
 * AlgoBack es la autoridad comercial: nombre, precios, límites y módulos de
 * cada plan se aceptan tal como vengan, sin compararlos con valores locales.
 * Aquí solo se valida que la respuesta sea técnicamente compatible con esta
 * versión de AlgoCrédito (forma, tipos, códigos y módulos conocidos, y que
 * los tres precios sean coherentes entre sí como exige la base de datos).
 */
const remoteLimitsSchema = z.object({
  users: limit, clients: limit, activeLoans: limit, branches: limit, loanProducts: limit
}).strict();
/** Límite remoto -> clave del modelo interno del mapper. */
export const REMOTE_LIMIT_KEYS = {
  users: 'usuarios', clients: 'clientes', activeLoans: 'prestamos_activos',
  branches: 'sucursales', loanProducts: 'productos'
} as const satisfies Record<keyof z.infer<typeof remoteLimitsSchema>, string>;
/* Importes en USD con céntimos: numeric(12,2) en algoback_plan_catalog. */
const cents = (value: number) => Math.round(value * 100);
const price = decimal.max(9_999_999_999.99)
  .refine(value => Math.abs(value * 100 - cents(value)) < 1e-6, 'ALGOBACK_PLAN_PRICE_PRECISION');
const catalogPlanSchema = z.object({
  codigo: subscriptionPlanSchema,
  acepta_sin_rnc: z.boolean(),
  nombre: z.string().trim().min(1).max(120),
  moneda: z.literal('USD'),
  precios: z.object({
    mensual: price,
    anual: price,
    equivalente_mensual_anual: price
  }).strict(),
  limites: remoteLimitsSchema,
  /* Qué módulos trae cada plan lo decide AlgoBack; que existan en esta
   * versión de AlgoCrédito, no: un módulo desconocido es incompatible. */
  modulos: z.array(commercialModuleSchema).max(commercialModuleSchema.options.length)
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
  plan: subscriptionPlanSchema.optional(),
  precio_mensual: decimal.optional(),
  precio_anual_por_mes: decimal.optional(),
  incluye: z.array(z.string().trim().min(1).max(200)).max(40).optional()
}).strict().superRefine((plan, context) => {
  if ((plan.plan !== undefined && plan.plan !== plan.codigo)
      || (plan.precio_mensual !== undefined && plan.precio_mensual !== plan.precios.mensual)
      || (plan.precio_anual_por_mes !== undefined
          && plan.precio_anual_por_mes !== plan.precios.equivalente_mensual_anual)) {
    context.addIssue({ code: 'custom', message: 'ALGOBACK_PLAN_ALIAS_MISMATCH' });
  }
  /*
   * Coherencia interna entre los tres precios, no un valor fijo: la misma
   * regla que algoback_plan_catalog y subscription_entitlement_snapshots
   * (migraciones 107 y 137):
   *
   *   price_yearly = round(price_yearly_per_month*12,2)
   *   OR price_yearly_per_month = round(price_yearly/12,2)
   *   AND price_yearly_per_month <= price_monthly
   *
   * Con importes de dos decimales la primera implica la segunda, así que en
   * la práctica manda «equivalente = anual / 12 redondeado a céntimos»:
   * 12/120/10, 10/100/8,33 y 39/390/32,50 valen; 10/100/8,32 no.
   *
   * Se calcula en céntimos enteros para no depender de la coma flotante:
   * anual/12 en céntimos es un racional cuyo .5 exacto es representable, y
   * Math.round redondea .5 hacia arriba como `round(numeric)` de PostgreSQL
   * con valores positivos. Sin esta comprobación el catálogo fallaría igual,
   * pero al guardarlo y con un error de base de datos en vez de uno de
   * contrato.
   */
  const { mensual, anual, equivalente_mensual_anual: equivalente } = plan.precios;
  if (plan.codigo === INTERNAL_FULL_PLAN.externalCode) {
    if (mensual !== 0 || anual !== 0 || equivalente !== 0
        || Object.values(plan.limites).some(limit => limit !== null)
        || plan.modulos.length !== commercialModuleSchema.options.length) {
      context.addIssue({ code: 'custom', message: 'ALGOBACK_INTERNAL_FULL_INVALID' });
    }
  } else if (mensual <= 0 || anual <= 0 || equivalente <= 0) {
    context.addIssue({ code: 'custom', message: 'ALGOBACK_COMMERCIAL_PRICE_REQUIRED' });
  }
  const anualDesdeEquivalente = cents(anual) === cents(equivalente) * 12;
  const equivalenteDesdeAnual = cents(equivalente) === Math.round(cents(anual) / 12);
  if (cents(equivalente) > cents(mensual) || !(anualDesdeEquivalente || equivalenteDesdeAnual)) {
    context.addIssue({ code: 'custom', message: 'ALGOBACK_PLAN_PRICES_INCOHERENT' });
  }
});
const catalogDataSchema = z.array(catalogPlanSchema).min(EXTERNAL_PLAN_CODES.length).max(EXTERNAL_SUBSCRIPTION_PLAN_CODES.length)
  .superRefine((plans, context) => {
    const codes = plans.map(plan => plan.codigo);
    if (new Set(codes).size !== codes.length
        || EXTERNAL_PLAN_CODES.some(code => !codes.includes(code))) {
      context.addIssue({ code: 'custom', message: 'ALGOBACK_CATALOG_INCOMPLETE' });
    }
  });
export const responseSchemas = {
  GET_PLANS: z.object({ success: z.literal(true), data: catalogDataSchema }).strict(),
  GET_PAYMENT_METHOD: z.object({ success: z.literal(true), data: z.object({
    tenant_id: externalIdSchema,
    tiene_tarjeta: z.boolean(),
    apta_para_cobro: z.boolean(),
    tarjeta: z.object({
      metodo_pago_id: externalIdSchema,
      marca: z.string().trim().min(1).max(40),
      ultimos_4: z.string().regex(/^\d{4}$/),
      texto: z.string().trim().min(1).max(80),
      vence: z.string().regex(/^(0[1-9]|1[0-2])\/\d{4}$/).nullable(),
      vencida: z.boolean().nullable(),
      predeterminada: z.boolean()
    }).strict().nullable(),
    tarjetas_activas: z.number().refine(Number.isInteger, 'Expected integer, received float').nonnegative()
  }).strict().superRefine((value, context) => {
    if (!value.tiene_tarjeta) {
      if (value.tarjeta !== null || value.tarjetas_activas !== 0 || value.apta_para_cobro) {
        context.addIssue({ code: 'custom', message: 'ALGOBACK_PAYMENT_METHOD_STATE_INVALID' });
      }
      return;
    }
    if (!value.tarjeta || value.tarjetas_activas < 1
        || value.apta_para_cobro !== (value.tarjeta.vencida === false)
        || (value.apta_para_cobro && value.tarjeta.vence === null)) {
      context.addIssue({ code: 'custom', message: 'ALGOBACK_PAYMENT_METHOD_STATE_INVALID' });
    }
  }) }).strict(),
  GET_SUBSCRIPTION: z.object({ success: z.literal(true), data: z.object({
    suscripcion_id: externalIdSchema, tenant_id: externalIdSchema.optional(),
    cliente: z.string().trim().min(1).max(200).optional(),
    estado: externalStateSchema, plan: subscriptionPlanSchema, ciclo: externalCycleSchema,
    monto: decimal, monto_ciclo:decimal.optional(), alta_pagada:z.boolean().optional(),
    moneda: z.literal('USD'), proximo_cobro: date.nullable(),
    tarjeta_recurrente: maskedCard.nullable().optional(),
    intentos_cobro_fallidos: z.number().refine(Number.isInteger, 'Expected integer, received float').nonnegative().optional(),
    ultimo_error_cobro: z.string().max(500).nullable().optional(),
    pagos_recientes: z.array(payment).max(20).optional()
  }).superRefine((subscription, context) => {
    if (subscription.plan === INTERNAL_FULL_PLAN.externalCode
        && (subscription.monto !== 0 || subscription.proximo_cobro !== null)) {
      context.addIssue({ code: 'custom', message: 'ALGOBACK_INTERNAL_BILLING_INVALID' });
    }
  }) }),
  GET_PAYMENTS: z.object({ success: z.literal(true), data: z.array(payment), paginacion: pagination }),
  CREATE_CUSTOMER: z.object({ success: z.literal(true), data: z.object({
    tenant_id: externalIdSchema, nombre: z.string().trim().min(1).max(200).optional(),
    rnc: z.string().max(100).optional(),
    sin_rnc: z.boolean().optional(), existia: z.boolean().optional()
  }) }),
  CREATE_SUBSCRIPTION: z.object({ success: z.literal(true), data: z.object({
    suscripcion_id: externalIdSchema, tenant_id: externalIdSchema,
    servicio: z.string().trim().min(1).max(120).optional(), plan: externalPlanSchema,
    ciclo: externalCycleSchema, monto: decimal, moneda: z.literal('USD'),
    estado: externalStateSchema, proximo_cobro: date.nullable(),
    monto_ciclo:decimal.optional(),reutilizada:z.boolean().optional(),
    cobro:z.object({resultado:z.enum(['aprobado','declinado','desconocido']),
      pago_id:externalIdSchema.optional(),monto:decimal.optional(),moneda:z.enum(['USD','DOP']).optional(),
      codigo_resultado:z.string().max(40).optional()}).refine(payment=>payment.resultado!=='aprobado'||payment.pago_id!==undefined,'APPROVED_PAYMENT_ID_REQUIRED').optional()
  }) }),
  CHANGE_SUBSCRIPTION_STATE: z.object({ success: z.literal(true), data: z.object({
    suscripcion_id: externalIdSchema, estado: externalStateSchema
  }) }),
  CHANGE_SUBSCRIPTION_PLAN: z.object({ success: z.literal(true), data: z.object({
    suscripcion_id: externalIdSchema, plan: externalPlanSchema,
    ciclo: externalCycleSchema, aplicar: z.enum(['inmediato', 'proximo_ciclo']).optional(),
    monto:decimal.optional(),moneda:z.literal('USD').optional(),
    prorrateo: z.object({cargo:decimal,detalle:z.string().max(1000)}).nullable()
  }) }),
  CREATE_PAYMENT_SESSION: z.object({ success: z.literal(true), data: z.object({
    token: z.string().min(16).max(2048),
    expira_en: dateTimeText({ offset: true })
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
