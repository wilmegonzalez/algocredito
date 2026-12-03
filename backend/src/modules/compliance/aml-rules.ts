import { z } from 'zod';

export const amlKinds = ['PAYMENT','DISBURSEMENT','DEPOSIT','BANK_DEPOSIT','WITHDRAWAL','TRANSFER_OUT','TRANSFER_IN','CASH_IN','CASH_OUT','REVERSAL'] as const;
export const amlStrategies = ['STRUCTURING','ACCUMULATION','PREPAYMENT','THIRD_PARTY','PROFILE_DEVIATION','ACTIVITY_SPIKE','REGULATORY_THRESHOLD'] as const;
const money = z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/).refine(value => /[1-9]/.test(value), 'El importe debe ser positivo.');
const cents = (amount:string) => {
  const [whole,fraction='']=amount.split('.');
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2,'0'));
};
const optionalBand = money.optional();
export const amlConfiguration = z.object({
  strategy: z.enum(amlStrategies),
  currency: z.string().regex(/^[A-Z]{3}$/),
  kinds: z.array(z.enum(amlKinds)).min(1).max(amlKinds.length),
  channel: z.enum(['CASH','TRANSFER','CHECK','CARD','INTERNAL']).optional(),
  windowDays: z.number().int().min(1).max(31),
  minTotal: money,
  regulatoryAggregation: z.enum(['SINGLE','ACCUMULATED']).optional(),
  maxIndividual: money.optional(),
  minCount: z.number().int().min(2).max(100000).optional(),
  multiplier: z.string().regex(/^(?:[1-9]\d{0,2})(?:\.\d{1,2})?$/).refine(value => Number(value)>1).optional(),
  bands: z.object({UP_TO_25K:optionalBand,UP_TO_100K:optionalBand,UP_TO_500K:optionalBand,OVER_500K:optionalBand}).strict().optional(),
  periodic: z.object({ intervalDays:z.number().int().min(1).max(31), scanDays:z.number().int().min(1).max(90) }).strict().optional()
}).strict().superRefine((rule,ctx) => {
  const issue = (message:string,path:string) => ctx.addIssue({code:'custom',path:[path],message});
  if (rule.periodic && rule.periodic.scanDays < rule.periodic.intervalDays)
    issue('La ventana de revisión debe cubrir al menos el intervalo entre ejecuciones.','periodic');
  if (new Set(rule.kinds).size!==rule.kinds.length) issue('Cada operación solo debe seleccionarse una vez.','kinds');
  const {strategy}=rule;
  if ((strategy==='STRUCTURING') !== Boolean(rule.maxIndividual) || (strategy==='STRUCTURING') !== Boolean(rule.minCount))
    issue('Fraccionamiento requiere un límite individual exclusivo y un número mínimo de operaciones.','maxIndividual');
  if ((strategy==='ACTIVITY_SPIKE') !== Boolean(rule.multiplier)) issue('El aumento de actividad requiere un factor superior a uno.','multiplier');
  if ((strategy==='PROFILE_DEVIATION') !== Boolean(rule.bands && Object.values(rule.bands).some(Boolean)))
    issue('Indica límites autorizados por banda del perfil.','bands');
  if ((strategy==='REGULATORY_THRESHOLD') !== Boolean(rule.regulatoryAggregation)) issue('Indica si el umbral aplica por operación o monto acumulado.','regulatoryAggregation');
  const single=strategy==='PREPAYMENT' || strategy==='THIRD_PARTY' || rule.regulatoryAggregation==='SINGLE';
  if(single && rule.windowDays!==1) issue('Una regla por operación usa un solo día operativo.','windowDays');
  if (strategy==='PREPAYMENT' && rule.kinds.some(kind=>kind!=='PAYMENT')) issue('El prepago se evalúa sobre pagos de préstamos.','kinds');
  if (strategy==='THIRD_PARTY' && rule.kinds.some(kind=>kind!=='BANK_DEPOSIT'))
    issue('La señal de terceros solo está disponible en depósitos bancarios.','kinds');
  if (rule.maxIndividual && money.safeParse(rule.maxIndividual).success && money.safeParse(rule.minTotal).success && cents(rule.maxIndividual)>=cents(rule.minTotal))
    issue('El límite individual debe ser inferior al acumulado.','maxIndividual');
});
export type AmlConfiguration = z.infer<typeof amlConfiguration>;
