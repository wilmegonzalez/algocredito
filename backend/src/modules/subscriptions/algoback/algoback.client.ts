import { z } from 'zod';
import { signAlgoBack } from './algoback.signature.js';
import { AlgoBackError, safeRemoteCode } from './algoback.errors.js';
import {
  changeSubscriptionPlanSchema, changeSubscriptionStateSchema, contextSchema,
  createCustomerSchema, createPaymentSessionSchema, createSubscriptionSchema, emptyBodySchema, externalIdSchema,
  responseSchemas, voidManualSchema, type AlgoBackResponse
} from './algoback.schemas.js';
import type { AlgoBackClientOptions, RequestContext, RequestOperation, SafeRequestLog } from './algoback.types.js';

export interface RequestInput<O extends RequestOperation> extends RequestContext {
  operation: O;
  externalId?: number;
  body?: unknown;
  idempotencyKey?: string;
  query?: { desde?: string; hasta?: string; page?: number };
  /** Called and committed before EACH transport attempt by the operation service. */
  beforeAttempt?: (attempt: number) => Promise<void>;
}
interface Dependencies {
  fetch?: typeof fetch;
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (event: SafeRequestLog) => void;
}
export function retryAfterMilliseconds(value: string | null, now: number): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value)) {
    const milliseconds = Number(value) * 1000;
    return Number.isSafeInteger(milliseconds) ? milliseconds : null;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}
const HTTP_CODES: Record<number, string> = {
  401: 'ALGOBACK_UNAUTHORIZED', 404: 'ALGOBACK_NOT_FOUND', 409: 'ALGOBACK_CONFLICT',
  422: 'ALGOBACK_VALIDATION_FAILED', 429: 'ALGOBACK_RATE_LIMITED'
};
const MAX_RESPONSE_BYTES = 1_048_576;

// Only static contract names and types: never Zod messages, input values,
// unknown object keys, response bodies or raw headers supplied by the provider.
const DIAGNOSTIC_FIELDS = new Set(['success','data','suscripcion_id','tenant_id','estado',
  'plan','ciclo','monto','moneda','proximo_cobro','pago_id','resultado','token','expira_en']);
// Zod4 omits `received`; retain only its type for the existing safe diagnostic.
function receivedType(payload:unknown,path:PropertyKey[]):string {
  let value=payload;
  for(const key of path) value=value!==null&&typeof value==='object'
    ? (value as Record<PropertyKey,unknown>)[key] : undefined;
  return value===null?'null':Array.isArray(value)?'array':typeof value;
}
function schemaDiagnosticIssues(error:z.ZodError, payload:unknown):NonNullable<NonNullable<SafeRequestLog['responseDiagnostic']>['issues']> {
  return error.issues.slice(0,8).map(issue=>({
    path:issue.path.slice(0,6).map(part=>typeof part==='number'?'[item]'
      :typeof part==='string'&&DIAGNOSTIC_FIELDS.has(part)?part:'[field]').join('.') || '[root]',
    code:issue.code,
    expected:issue.code==='invalid_type'?issue.expected:'contract',
    received:issue.code==='invalid_type'?receivedType(payload,issue.path):'invalid'
  }));
}
function diagnosticContentType(response:Response):NonNullable<SafeRequestLog['responseDiagnostic']>['contentType'] {
  const mediaType=response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  return !mediaType?'MISSING':mediaType==='application/json'?'JSON':mediaType==='text/html'?'HTML':'OTHER';
}

/** Provider text is untrusted even on an otherwise documented rejection. */
function safeUserMessage(value: unknown, credentials: readonly string[]): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  const message = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  if (!message || credentials.some(secret => message.includes(secret))
      || /(?:\d[ -]?){12,19}/.test(message)
      || /\b(?:cvc|cvv)\s*[:=]?\s*\d{3,4}\b/i.test(message)
      || /\bsp_[A-Za-z0-9_-]+/.test(message)) return null;
  return message;
}

/** Single outbound boundary. No arbitrary URLs, redirects, card or modal calls. */
export class AlgoBackClient {
  private readonly origin: string;
  private readonly transport: typeof fetch;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (event: SafeRequestLog) => void;
  private readonly options: Readonly<AlgoBackClientOptions>;
  constructor(options: AlgoBackClientOptions, dependencies: Dependencies = {}) {
    const parsed = z.object({
      baseUrl: z.string().url(), apiKey: z.string().min(16).max(256).regex(/^[A-Za-z0-9_-]+$/),
      secret: z.string().min(32).max(512), timeoutMs: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(180_000),
      maxRetries: z.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(5), backoffMs: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(30_000),
      allowLocalHttp: z.boolean().optional()
    }).safeParse(options);
    if (!parsed.success) throw new AlgoBackError('CONTRACT', 'ALGOBACK_CONFIGURATION_INVALID');
    this.options = Object.freeze({ ...parsed.data });
    const url = new URL(options.baseUrl);
    const local = options.allowLocalHttp && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
        || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new AlgoBackError('CONTRACT', 'ALGOBACK_CONFIGURATION_INVALID');
    }
    this.origin = url.origin;
    this.transport = dependencies.fetch ?? fetch;
    this.now = dependencies.now ?? Date.now;
    this.random = dependencies.random ?? Math.random;
    this.sleep = dependencies.sleep ?? ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
    this.log = dependencies.log ?? (event => console.info(JSON.stringify(event)));
  }

  async request<O extends RequestOperation>(input: RequestInput<O>): Promise<AlgoBackResponse<O>> {
    const context = contextSchema.safeParse({ tenantId: input.tenantId, correlationId: input.correlationId });
    if (!context.success) throw new AlgoBackError('CONTRACT', 'ALGOBACK_CONTEXT_INVALID');
    // Snapshot request identity: callers cannot change a key mid-backoff.
    const operation = input.operation;
    const idempotencyKey = input.idempotencyKey;
    const beforeAttempt = input.beforeAttempt;
    const request = this.prepare(input);
    const canRetry = request.method === 'GET' || Boolean(idempotencyKey)
      && (operation!=='CREATE_SUBSCRIPTION'||JSON.parse(request.body).cobrar_ahora===true);
    let hadUncertainAttempt = false;
    for (let attempt = 1; ; attempt++) {
      await beforeAttempt?.(attempt);
      const started = this.now();
      const controller = new AbortController();
      const limit=['CREATE_SUBSCRIPTION','CHARGE_SUBSCRIPTION'].includes(operation)?this.options.timeoutMs:Math.min(10_000,this.options.timeoutMs);
      const timer = setTimeout(() => controller.abort(), limit);
      let status: number | null = null;
      let code = 'OK';
      let failure: AlgoBackError | undefined;
      let responseDiagnostic:SafeRequestLog['responseDiagnostic'];
      try {
        const timestamp = this.now();
        const headers: Record<string, string> = {
          'X-Api-Key': this.options.apiKey,
          'X-Timestamp': String(timestamp),
          'X-Firma': signAlgoBack({ method: request.method, pathWithQuery: request.path,
            timestamp, body: request.body, secret: this.options.secret })
        };
        if (request.method === 'POST') headers['Content-Type'] = 'application/json';
        if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
        const response = await this.transport(this.origin + request.path, {
          method: request.method, headers, signal: controller.signal, redirect: 'manual',
          ...(request.method === 'POST' ? { body: request.body } : {})
        });
        status = response.status;
        const payload = await this.readJson(response,reason=>{
          responseDiagnostic={reason,contentType:diagnosticContentType(response)};
        });
        if (!response.ok) {
          const fallback = HTTP_CODES[response.status] ?? 'ALGOBACK_HTTP_ERROR';
          const remoteCode = typeof payload === 'object' && payload !== null && 'code' in payload
            ? payload.code : undefined;
          const remote = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
          const rawMessage = remote['message'];
          const customerMessage = operation === 'CREATE_CUSTOMER' && [400, 409].includes(response.status)
            ? safeUserMessage(rawMessage, [this.options.apiKey, this.options.secret]) : null;
          const existingCandidate=remote['suscripcion_id'] ?? (remote['data'] && typeof remote['data']==='object'
            ? (remote['data'] as Record<string,unknown>)['suscripcion_id'] : undefined);
          const existingId = operation === 'CREATE_SUBSCRIPTION' && response.status === 409
            && remoteCode === 'YA_SUSCRITO' && externalIdSchema.safeParse(existingCandidate).success
            ? existingCandidate as number : null;
          const transient = response.status === 429 || response.status >= 500;
          const definiteRejection=['COBRO_DECLINADO','PLATAFORMA','SIN_TARJETA','TARJETA_VENCIDA','PLAN_SOLO_CON_RNC','RNC_EN_USO'].includes(String(remoteCode));
          const uncertain = request.method === 'POST' && !definiteRejection && (remoteCode==='RESULTADO_DESCONOCIDO'||response.status >= 500
            || (response.status === 409 && existingId === null && remoteCode !== 'RNC_EN_USO' && remoteCode !== 'PLAN_SOLO_CON_RNC'));
          const chargeMessage=operation==='CHARGE_SUBSCRIPTION' && response.status===402
            ? safeUserMessage(rawMessage, [this.options.apiKey, this.options.secret]) : null;
          const userMessage=remoteCode==='PLAN_SOLO_CON_RNC'
            ? 'Este plan requiere RNC o cédula. Elige un plan que admita clientes sin RNC.'
            : customerMessage ?? chargeMessage;
          throw new AlgoBackError('HTTP', safeRemoteCode(remoteCode, fallback), response.status,
            transient && canRetry && !(request.method==='POST'&&response.status===500&&remoteCode!==undefined), uncertain, retryAfterMilliseconds(response.headers.get('retry-after'), this.now()),
            userMessage, existingId);
        }
        if(operation==='CREATE_SUBSCRIPTION'&&JSON.parse(request.body).cobrar_ahora===true&&response.status!==201)
          throw new AlgoBackError('INVALID_RESPONSE','ALGOBACK_RESPONSE_INVALID',response.status,false,true);
        const validated = responseSchemas[operation].safeParse(payload);
        if (!validated.success) {
          responseDiagnostic={reason:'SCHEMA_MISMATCH',contentType:diagnosticContentType(response),
            issues:schemaDiagnosticIssues(validated.error,payload)};
          throw new AlgoBackError('INVALID_RESPONSE', 'ALGOBACK_RESPONSE_INVALID', response.status,
            false, request.method === 'POST');
        }
        return validated.data as AlgoBackResponse<O>;
      } catch (error) {
        failure = error instanceof AlgoBackError ? error
          : new AlgoBackError('TRANSPORT', controller.signal.aborted ? 'ALGOBACK_TIMEOUT' : 'ALGOBACK_NETWORK',
            status, canRetry, request.method === 'POST');
        if (request.method === 'POST' && failure.kind === 'INVALID_RESPONSE' && !failure.uncertain) {
          failure = new AlgoBackError(failure.kind, failure.code, status, false, true);
        }
        hadUncertainAttempt ||= failure.uncertain;
        code = failure.code;
      } finally {
        clearTimeout(timer);
        // Logging failure must never turn a committed remote result into a retry.
        try { this.log({ ...context.data, operation, route: request.path.split('?')[0]!,
          status, code, durationMs: Math.max(0, this.now() - started), attempt,
          ...(responseDiagnostic?{responseDiagnostic}:{}) }); } catch { /* no payload logging */ }
      }
      if (!failure) throw new AlgoBackError('UNCERTAIN', 'ALGOBACK_UNCERTAIN', status, false, true);
      const delay = Math.max(failure.retryAfterMs ?? 0,
        Math.floor(this.options.backoffMs * 2 ** (attempt - 1) * (0.5 + this.random() * 0.5)));
      if (!canRetry || !failure.retryable || attempt > this.options.maxRetries || delay > 60_000) {
        throw new AlgoBackError(failure.kind, failure.code, failure.httpStatus,
          failure.retryable, hadUncertainAttempt, failure.retryAfterMs,
          failure.remoteMessage, failure.existingSubscriptionId);
      }
      await this.sleep(delay);
    }
  }

  private prepare<O extends RequestOperation>(input: RequestInput<O>) {
    const post = ['CREATE_CUSTOMER', 'CREATE_SUBSCRIPTION', 'CREATE_PAYMENT_SESSION', 'CHANGE_SUBSCRIPTION_STATE',
      'CHANGE_SUBSCRIPTION_PLAN', 'CHARGE_SUBSCRIPTION', 'VOID_MANUAL_PAYMENT'].includes(input.operation);
    const money = ['CHARGE_SUBSCRIPTION', 'VOID_MANUAL_PAYMENT'].includes(input.operation);
    const keyedCreate=input.operation==='CREATE_SUBSCRIPTION'&&input.idempotencyKey!==undefined;
    if (money || keyedCreate ? !z.string().guid('Invalid uuid').safeParse(input.idempotencyKey).success : input.idempotencyKey !== undefined) {
      throw new AlgoBackError('CONTRACT', 'ALGOBACK_IDEMPOTENCY_REQUIRED');
    }
    if ((money || keyedCreate) && typeof input.beforeAttempt !== 'function') {
      throw new AlgoBackError('CONTRACT', 'ALGOBACK_DURABLE_OPERATION_REQUIRED');
    }
    const requiresId = !['GET_PLANS', 'CREATE_CUSTOMER', 'CREATE_SUBSCRIPTION',
      'CREATE_PAYMENT_SESSION'].includes(input.operation);
    if (requiresId && !externalIdSchema.safeParse(input.externalId).success) {
      throw new AlgoBackError('CONTRACT', 'ALGOBACK_TARGET_INVALID');
    }
    const paths: Record<RequestOperation, string> = {
      GET_PLANS: '/api/w/planes', CREATE_CUSTOMER: '/api/w/clientes',
      CREATE_SUBSCRIPTION: '/api/w/suscripciones',
      CREATE_PAYMENT_SESSION: '/api/w/sesiones-pago',
      GET_PAYMENT_METHOD: `/api/w/clientes/${input.externalId}/metodo-pago`,
      GET_SUBSCRIPTION: `/api/w/suscripciones/${input.externalId}`,
      GET_PAYMENTS: `/api/w/suscripciones/${input.externalId}/pagos`,
      CHANGE_SUBSCRIPTION_STATE: `/api/w/suscripciones/${input.externalId}/estado`,
      CHANGE_SUBSCRIPTION_PLAN: `/api/w/suscripciones/${input.externalId}/plan`,
      CHARGE_SUBSCRIPTION: `/api/w/suscripciones/${input.externalId}/cobrar`,
      VOID_MANUAL_PAYMENT: `/api/w/pagos/${input.externalId}/anular`
    };
    let path = paths[input.operation];
    if (!path) throw new AlgoBackError('CONTRACT', 'ALGOBACK_OPERATION_BLOCKED');
    if (input.query !== undefined) {
      const query = z.object({ desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), page: z.number().refine(Number.isInteger, 'Expected integer, received float').positive().optional()
      }).strict().safeParse(input.query);
      if (input.operation !== 'GET_PAYMENTS' || !query.success) throw new AlgoBackError('CONTRACT', 'ALGOBACK_QUERY_INVALID');
      const values = new URLSearchParams();
      for (const [key, value] of Object.entries(query.data)) values.append(key, String(value));
      if (values.size) path += `?${values.toString()}`;
    }
    if (!post && input.body !== undefined) throw new AlgoBackError('CONTRACT', 'ALGOBACK_BODY_INVALID');
    const schema = input.operation === 'CREATE_CUSTOMER' ? createCustomerSchema
      : input.operation === 'CREATE_SUBSCRIPTION' ? createSubscriptionSchema
      : input.operation === 'CREATE_PAYMENT_SESSION' ? createPaymentSessionSchema
      : input.operation === 'CHANGE_SUBSCRIPTION_STATE' ? changeSubscriptionStateSchema
      : input.operation === 'CHANGE_SUBSCRIPTION_PLAN' ? changeSubscriptionPlanSchema
      : input.operation === 'VOID_MANUAL_PAYMENT' ? voidManualSchema : emptyBodySchema;
    const parsed = schema.safeParse(input.body ?? {});
    if (!parsed.success) throw new AlgoBackError('CONTRACT', 'ALGOBACK_BODY_INVALID');
    return { path, method: post ? 'POST' : 'GET', body: post ? JSON.stringify(parsed.data) : '' };
  }

  private async readJson(response: Response,
    diagnose:(reason:'INVALID_JSON'|'RESPONSE_TOO_LARGE')=>void): Promise<unknown> {
    if (!response.body) return null;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        bytes += item.value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) {
          diagnose('RESPONSE_TOO_LARGE');
          await reader.cancel();
          throw new AlgoBackError('INVALID_RESPONSE', 'ALGOBACK_RESPONSE_TOO_LARGE', response.status);
        }
        chunks.push(item.value);
      }
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch {
        // HTTP status retains its meaning even with an HTML proxy error page.
        if (!response.ok) return null;
        diagnose('INVALID_JSON');
        throw new AlgoBackError('INVALID_RESPONSE', 'ALGOBACK_RESPONSE_INVALID', response.status);
      }
    } finally { reader.releaseLock(); }
  }
}
