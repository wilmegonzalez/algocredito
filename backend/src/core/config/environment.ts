import {dateTimeText} from '../../shared/zod-compat.js';
import 'dotenv/config';
import path from 'node:path';
import { z } from 'zod';
import { buildDeploymentPolicy } from './deployment.js';
import { isAdministrativeProcess } from './process-role.js';

const booleanValue = z.enum(['true', 'false']).transform((value) => value === 'true');
// Enlaces opcionales de «Acerca de»: una variable definida pero vacía
// (`VENDOR_URL=` en el .env) equivale a no configurada. Sin esto el texto
// vacío fallaba como URL o correo inválido y el API no arrancaba.
const emptyAsUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;
const optionalPublicUrl = z.preprocess(emptyAsUndefined, z.string().trim().url().max(300).optional());
const optionalPublicEmail = z.preprocess(emptyAsUndefined, z.string().trim().email().max(254).optional());
const knownUnsafeSecrets = new Set([
  'desarrollo-clave-cambiar',
  'cambia-esta-clave-por-una-frase-muy-larga-y-segura',
  'coloca-una-clave-muy-larga-y-segura'
]);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DEPLOYMENT_MODE: z.enum(['CLOUD', 'ON_PREMISES']).default('CLOUD'),
  TENANCY_MODE: z.enum(['MULTI_TENANT', 'SINGLE_TENANT']).default('MULTI_TENANT'),
  SINGLE_TENANT_ID: z.string().guid('Invalid uuid').optional(),
  SINGLE_TENANT_NAME: z.string().trim().min(3).max(140).optional(),
  ON_PREMISES_SETUP_TOKEN: z.string().min(32).optional(),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(65_535).default(3000),
  DATABASE_URL: z.string().min(1),
  DB_POOL_MAX: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20),
  // Opt-in until the deployment's connection budget and load policy are approved.
  DB_ADMISSION_ENABLED: booleanValue.prefault('false'),
  DB_ADMISSION_MAX_ACTIVE: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).optional(),
  DB_ADMISSION_MAX_PER_TENANT: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(4),
  DB_ADMISSION_MAX_QUEUED: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(10000).default(128),
  DB_ADMISSION_MAX_QUEUED_PER_TENANT: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(1000).default(8),
  DB_ADMISSION_WAIT_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10000).default(500),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1000).default(5000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1000).default(15000),
  /*
   * Límites de sesión que cada conexión del pool fija al abrirse.
   *
   * `lock_timeout`: cuánto espera una sentencia por un cerrojo antes de
   * fallar. Sin él, un cobro que espera el préstamo bloqueado por otra
   * transacción se queda hasta agotar el statement_timeout entero, y la
   * petición HTTP con él. `idle_in_transaction_session_timeout`: una
   * transacción abierta sin actividad —un proceso muerto a medias, una
   * petición abandonada— suelta sus cerrojos y deja de retener VACUUM.
   * `work_mem`: memoria por operación de ordenación/hash; los 4 MB por
   * defecto de PostgreSQL mandan a disco la cartera vencida y los reportes
   * (medido: 42 MB de ordenación en disco por página). Cero deja el valor del
   * servidor.
   */
  DB_LOCK_TIMEOUT_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).default(5000),
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).default(30000),
  DB_WORK_MEM_MB: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(1024).default(16),
  /**
   * Umbral de transacción lenta: una transacción de la aplicación que lo
   * supere queda en el registro con su duración, la petición y la empresa
   * —nunca con sus parámetros— para localizar la pantalla que degrada.
   */
  DB_SLOW_TRANSACTION_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(50).default(1000),
  // Ventana hacia atrás de la generación de notificaciones programadas.
  //
  // La consulta que arma el buzón de salida no tenía cota inferior: miraba
  // toda cuota impaga de la historia en cada ciclo, para cada empresa, y con
  // suficientes cuotas vencidas agotaba DB_STATEMENT_TIMEOUT_MS.
  //
  // Acotarla no cambia qué se notifica: la clave de deduplicación incluye la
  // fecha de vencimiento, así que una cuota que ya cruzó el umbral generó su
  // aviso en un ciclo anterior y volver a mirarla solo produce filas que
  // `ON CONFLICT DO NOTHING` descarta.
  //
  // El único caso en que la ventana importa es si el trabajo estuvo parado
  // más días que este número: lo vencido en ese hueco no se avisaría. 90 días
  // cubre cualquier parada realista. Nunca mira más atrás que
  // NOTIFICATION_REMINDER_DEDUP_DAYS (abajo): para subirla por encima, sigue
  // el procedimiento de ese valor.
  NOTIFICATION_LOOKBACK_DAYS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(90),
  // Horizonte de deduplicación de recordatorios (auditoría 13.2). La clave de
  // un recordatorio lleva su fecha y es lo único que impide repetirlo: la
  // retención conserva las claves cuya fecha cae dentro de este horizonte y
  // el planificador nunca mira más atrás que él, así que un cambio de
  // NOTIFICATION_LOOKBACK_DAYS o de la anticipación no recrea un aviso ya
  // purgado. Bajarlo es seguro. Subirlo de H1 a H2 después de haber borrado
  // exige esperar H2 − H1 días antes de subir NOTIFICATION_LOOKBACK_DAYS por
  // encima de H1; lo purgado antes no se recupera.
  NOTIFICATION_REMINDER_DEDUP_DAYS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(3650).default(90),
  // Retención operacional de notificaciones (auditoría 13.1): eventos del
  // outbox procesados y entregas push terminadas, 90 días; fallos definitivos
  // (8 intentos agotados u omitidos por el proveedor), 180. Nunca se purgan
  // pendientes, en proceso, reintentables ni eventos con avisos aún en la
  // bandeja. DRY_RUN solo cuenta y registra; DELETE borra por lotes.
  NOTIFICATION_RETENTION_MODE: z.enum(['DRY_RUN', 'DELETE']).default('DRY_RUN'),
  NOTIFICATION_OUTBOX_RETENTION_DAYS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(30).default(90),
  NOTIFICATION_PUSH_RETENTION_DAYS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(30).default(90),
  NOTIFICATION_FAILED_RETENTION_DAYS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(30).default(180),
  // Vigencia de una entrega push (auditoría 13.4): días desde su creación.
  // Pasado ese plazo una entrega que FCM no aceptó termina SKIPPED con
  // DELIVERY_EXPIRED; el aviso sigue en la bandeja. No se renueva con los
  // reintentos ni con la recuperación de un reclamo.
  NOTIFICATION_PUSH_TTL_DAYS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(28).default(7),
  DB_SSL: z.enum(['disable', 'require']).default('disable'),
  DB_SSL_REJECT_UNAUTHORIZED: booleanValue.prefault('true'),
  JWT_SECRET: z.string().min(32),
  JWT_SECRET_PREVIOUS: z.string().min(32).optional(),
  REFRESH_TOKEN_PEPPER: z.string().min(32).optional(),
  REFRESH_TOKEN_PEPPER_PREVIOUS: z.string().min(32).optional(),
  JWT_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/i).default('8h'),
  ACCESS_TOKEN_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/i).default('5m'),
  JWT_ISSUER: z.string().trim().min(3).max(120).default('algocredito-api'),
  JWT_AUDIENCE: z.string().trim().min(3).max(120).default('algocredito-web'),
  /*
   * El nombre que ve la gente: pantallas, correos, PDF y el emisor del código
   * de doble factor. Sale de aquí y no del código para que renombrar la
   * aplicación sea cambiar una variable, no editar cien cadenas.
   *
   * El valor por defecto conserva el nombre anterior: una instalación que no
   * declare nada sigue diciendo exactamente lo mismo que antes.
   */
  APP_DISPLAY_NAME: z.string().trim().min(2).max(60).default('AlgoCredito'),
  /** Identificador en el sistema. Solo para diagnóstico y trazas. */
  APP_SLUG: z.string().regex(/^[a-z][a-z0-9]{1,30}$/).default('algocredito'),
  JWT_COOKIE_NAME: z.string().regex(/^[A-Za-z0-9_-]+$/).default('algocredito_session'),
  REFRESH_COOKIE_NAME: z.string().regex(/^[A-Za-z0-9_-]+$/).default('algocredito_refresh'),
  JWT_COOKIE_MAX_AGE_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(60_000).max(604_800_000).default(28_800_000),
  REFRESH_COOKIE_MAX_AGE_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(60_000).max(2_592_000_000).default(28_800_000),
  DPOP_PROOF_MAX_AGE_SECONDS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(15).max(300).default(60),
  COOKIE_SECURE: booleanValue.optional(),
  COOKIE_SAME_SITE: z.enum(['strict', 'lax', 'none']).default('strict'),
  WEB_URL: z.string().min(1).default('http://localhost:4200'),
  /** De dónde cuelga esta API vista desde fuera. */
  PUBLIC_API_URL: z.string().trim().url().optional(),
  TRUST_PROXY: booleanValue.prefault('false'),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10_000).default(900_000),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(1000).default(20),
  API_RATE_LIMIT_WINDOW_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10_000).default(60_000),
  API_RATE_LIMIT_MAX: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(10_000).default(300),
  INTERNAL_PLATFORM_API_ENABLED: booleanValue.prefault('false'),
  INTERNAL_PLATFORM_CLIENT_ID: z.string().trim().min(3).max(120).optional(),
  INTERNAL_PLATFORM_CURRENT_KEY_ID: z.string().trim().min(3).max(120).optional(),
  INTERNAL_PLATFORM_CURRENT_SECRET: z.string().min(43)
    .regex(/^[A-Za-z0-9_-]+$/).optional(),
  INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT: dateTimeText({ offset: true }).optional(),
  INTERNAL_PLATFORM_PREVIOUS_KEY_ID: z.string().trim().min(3).max(120).optional(),
  INTERNAL_PLATFORM_PREVIOUS_SECRET: z.string().min(43)
    .regex(/^[A-Za-z0-9_-]+$/).optional(),
  INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT: dateTimeText({ offset: true }).optional(),
  INTERNAL_PLATFORM_MAX_SKEW_SECONDS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(15).max(300).default(60),
  INTERNAL_PLATFORM_RATE_LIMIT_WINDOW_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10_000)
    .default(60_000),
  INTERNAL_PLATFORM_RATE_LIMIT_MAX: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(1000).default(122),
  MFA_ENCRYPTION_KEY: z.string().min(43).optional(),
  MFA_ENCRYPTION_KEY_PREVIOUS: z.string().min(43).optional(),
  MFA_ENCRYPTION_KEY_VERSION: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  MFA_PREAUTH_EXPIRES_IN_SECONDS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(120).max(900).default(300),
  MFA_TOTP_WINDOW: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(1).default(1),
  MFA_MAX_ATTEMPTS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(3).max(20).default(5),
  MFA_LOCK_BASE_SECONDS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(30).max(3600).default(60),
  FILE_STORAGE_ROOT: z.string().trim().min(1).default('./var/private-files'),
  REPORT_EXPORT_ASYNC_ENABLED: z.stringbool().default(true),
  REPORT_EXPORT_MAX_ROWS: z.coerce.number().int().min(5001).max(20000).default(12000),
  REPORT_EXPORT_MAX_BYTES: z.coerce.number().int().min(1024).max(12 * 1024 * 1024).default(6 * 1024 * 1024),
  REPORT_EXPORT_TTL_MINUTES: z.coerce.number().int().min(5).max(120).default(30),
  REPORT_EXPORT_SQL_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(12000),
  REPORT_EXPORT_TENANT_ACTIVE: z.coerce.number().int().min(1).max(3).default(2),
  // Private, local health signal for the independent OS supervisor. Off unless configured.
  OPERATIONAL_SNAPSHOT_PATH: z.preprocess(emptyAsUndefined, z.string().trim().refine(path.isAbsolute, 'Absolute snapshot path required').optional()),
  MAX_UPLOAD_BYTES: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1024).max(25 * 1024 * 1024)
    .default(10 * 1024 * 1024),
  MALWARE_SCANNER: z.enum(['disabled', 'clamdscan']).default('disabled'),
  CLAMAV_CONFIG_PATH: z.string().trim().min(1).default('/etc/clamav/clamd.conf'),
  CLAMAV_SOCKET: z.string().trim().min(1).optional(),
  CLAMAV_DATABASE_PATH: z.string().trim().min(1).default('/var/lib/clamav'),
  CLAMAV_MAX_SIGNATURE_AGE_HOURS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(24).max(336)
    .default(72),
  MALWARE_SCAN_TIMEOUT_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1000).max(120_000)
    .default(30_000),
  /**
   * Estado de los respaldos. El script `deployment/scripts/backup.sh`
   * escribe este archivo tras cada corrida; el checklist de producción lo
   * lee para saber si hay una copia reciente y si la restauración se probó.
   * No se toca desde la aplicación: solo se lee.
   */
  BACKUP_STATUS_PATH: z.string().trim().min(1)
    .default('/var/lib/algocredito/backup-status.json'),
  /** Antigüedad máxima aceptable de la última copia, en horas. */
  BACKUP_MAX_AGE_HOURS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(720).default(48),
  /**
   * Interruptor de las alertas de respaldo (`BACKUP_NOT_CONFIGURED`,
   * `BACKUP_STALE`, `RESTORE_NEVER_TESTED`).
   *
   * Viene encendido: apagar por omisión convertiría un servidor sin copias en
   * un servidor que además no avisa. Se pone en `false` solo en entornos donde
   * no hay respaldo que vigilar —desarrollo local— o mientras el respaldo aún
   * no está configurado y probado, y entonces la decisión queda escrita en el
   * `.env` en vez de perdida en el código.
   */
  BACKUP_ALERTS_ENABLED: booleanValue.prefault('true'),
  /** Compatibilidad de despliegue: AlgoCredito nunca opera un proveedor web directo. */
  BILLING_PROVIDER: z.enum(['NONE', 'STRIPE', 'AZUL']).default('NONE'),
  SUBSCRIPTION_BILLING_AUTHORITY: z.enum(['LOCAL', 'ALGOBACK']).default('LOCAL'),
  DEV_SUBSCRIPTION_SIMULATOR: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  ALGOBACK_BILLING_API_BASE_URL: z.string().url().optional(),
  ALGOBACK_BILLING_MODAL_BASE_URL: z.string().url().optional(),
  ALGOBACK_BILLING_API_KEY: z.string().min(16).max(256).regex(/^[A-Za-z0-9_-]+$/).optional(),
  ALGOBACK_BILLING_HMAC_SECRET: z.string().min(32).max(512).optional(),
  // Enable only after the owner confirms deployment of the updated API W contract.
  ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED: booleanValue.prefault('false'),
  ALGOBACK_RECOVERY_ESCALATION_DAYS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(90).default(5),
  ALGOBACK_BILLING_TIMEOUT_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(100).max(180_000).default(130_000),
  ALGOBACK_BILLING_MAX_RETRIES: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(5).default(2),
  ALGOBACK_BILLING_BACKOFF_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(30_000).default(500),
  /**
   * Cuánto se sirve el catálogo de planes persistido sin volver a pedirlo a
   * AlgoBack. Pasado ese tiempo la siguiente lectura lo refresca; si AlgoBack
   * no responde, las lecturas siguen con el último catálogo confirmado.
   * Contratar o cambiar de plan siempre lo confirma en el momento.
   */
  ALGOBACK_CATALOG_TTL_SECONDS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(30).max(86_400).default(300),
  /**
   * Vigencia de un entitlement confirmado antes de volver a consultarlo (el
   * nombre es histórico: ya no gobierna el catálogo, ver
   * ALGOBACK_CATALOG_TTL_SECONDS).
   */
  ALGOBACK_PLAN_CATALOG_FRESH_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(60_000)
    .max(604_800_000).default(21_600_000),
  /** Edad máxima del entitlement para autorizar escrituras sin confirmación remota. */
  ALGOBACK_ENTITLEMENT_MAX_AGE_MS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(60_000)
    .max(2_592_000_000).default(604_800_000),
  FIREBASE_PROJECT_ID: z.string().trim().min(3).max(200).optional(),
  PUSH_TOKEN_ENCRYPTION_KEY: z.string().min(43)
    .regex(/^[A-Za-z0-9_-]+$/).optional(),
  APPLE_IAP_BUNDLE_ID: z.string().trim().min(3).max(200).optional(),
  APPLE_IAP_APP_ID: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').positive().optional(),
  APPLE_IAP_ROOT_CERT_PATHS: z.string().trim().min(1).optional(),
  GOOGLE_PLAY_PACKAGE_NAME: z.string().trim().min(3).max(200).optional(),
  GOOGLE_PLAY_PUBSUB_AUDIENCE: z.string().trim().min(3).max(500).optional(),
  GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL: z.string().trim().email().optional(),
  /** Versión del esquema que esta release espera encontrar aplicada. */
  EXPECTED_SCHEMA_VERSION: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(238),
  /** 189: días que un depósito por transferencia o cheque espera su confirmación antes de vencer sin efecto (D11). */
  ACCOUNT_BANK_DEPOSIT_PENDING_DAYS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(90).default(30),
  /**
   * 161: conexión del rol de importación de autorizaciones regulatorias
   * firmadas. Opcional: sin ella la ruta interna responde 503. Nunca el runtime.
   */
  REGULATORY_DATABASE_URL: z.string().url().optional(),
  /**
   * Almacén de claves públicas de prueba. Solo development/test: en producción
   * las claves de confianza viajan dentro del release firmado y no se pueden
   * reemplazar por configuración.
   */
  REGULATORY_TRUST_FILE: z.string().min(1).optional(),

  /*
   * Quién desarrolla el producto, dónde se pide ayuda y dónde están los
   * documentos legales.
   *
   * Vive en la configuración y no en la pantalla por dos razones. La primera es
   * la marca blanca: el mismo binario se instala con nombres distintos y sus
   * enlaces no pueden estar cocidos en el bundle. La segunda es que los
   * documentos legales cambian sin que cambie el producto, y obligar a publicar
   * una versión nueva para corregir una URL termina con la URL sin corregir.
   *
   * Todos son opcionales: lo que no se configure sencillamente no se enseña, en
   * vez de enseñar un enlace roto.
   */
  VENDOR_NAME: z.string().trim().min(2).max(80).default('ALGOBACK'),
  VENDOR_URL: optionalPublicUrl,
  SUPPORT_HELP_URL: optionalPublicUrl,
  SUPPORT_EMAIL: optionalPublicEmail,
  SUPPORT_ISSUE_URL: optionalPublicUrl,
  LEGAL_PRIVACY_URL: optionalPublicUrl,
  LEGAL_TERMS_URL: optionalPublicUrl,
  LEGAL_COOKIES_URL: optionalPublicUrl,
  LEGAL_LICENSES_URL: optionalPublicUrl
});

const normalizeLegacyDisplayName = (value: string | undefined): string | undefined => {
  const normalized = value?.trim();
  return normalized === 'AlgoCredito' ? 'AlgoCredito' : normalized;
};
const legacyDisplayName = normalizeLegacyDisplayName(process.env.APP_NAME);
const requestedDisplayName = normalizeLegacyDisplayName(process.env.APP_DISPLAY_NAME);
if (legacyDisplayName && requestedDisplayName && legacyDisplayName !== requestedDisplayName) {
  throw new Error('APP_DISPLAY_NAME y APP_NAME no pueden tener valores distintos.');
}
const parsed = envSchema.parse({
  ...process.env,
  APP_DISPLAY_NAME: requestedDisplayName || legacyDisplayName
});
const deployment = buildDeploymentPolicy({
  deploymentMode: parsed.DEPLOYMENT_MODE,
  tenancyMode: parsed.TENANCY_MODE,
  singleTenantId: parsed.SINGLE_TENANT_ID
});

if (parsed.BILLING_PROVIDER !== 'NONE') {
  throw new Error(
    'BILLING_PROVIDER debe ser NONE: AlgoCredito no opera proveedores de billing web directos.'
  );
}
if (parsed.DEV_SUBSCRIPTION_SIMULATOR && (parsed.NODE_ENV === 'production'
    || parsed.SUBSCRIPTION_BILLING_AUTHORITY !== 'LOCAL'
    || deployment.deploymentMode !== 'CLOUD')) {
  throw new Error('DEV_SUBSCRIPTION_SIMULATOR solo está permitido en development/test CLOUD con authority LOCAL.');
}
if (parsed.REGULATORY_TRUST_FILE && !['development', 'test'].includes(parsed.NODE_ENV)) {
  throw new Error('REGULATORY_TRUST_FILE solo está permitido en development/test.');
}
if (parsed.REGULATORY_DATABASE_URL && parsed.REGULATORY_DATABASE_URL === parsed.DATABASE_URL) {
  throw new Error('REGULATORY_DATABASE_URL debe usar un rol distinto del runtime.');
}
if (parsed.SUBSCRIPTION_BILLING_AUTHORITY === 'ALGOBACK') {
  if (!parsed.ALGOBACK_BILLING_API_BASE_URL || !parsed.ALGOBACK_BILLING_API_KEY
      || !parsed.ALGOBACK_BILLING_MODAL_BASE_URL || !parsed.ALGOBACK_BILLING_HMAC_SECRET) {
    throw new Error('AlgoBack requiere URLs de API/modal, API key y secreto HMAC en el backend.');
  }
}
if (deployment.deploymentMode === 'ON_PREMISES'
    && parsed.SUBSCRIPTION_BILLING_AUTHORITY !== 'LOCAL') {
  throw new Error('ON_PREMISES requiere SUBSCRIPTION_BILLING_AUTHORITY=LOCAL.');
}
if (parsed.ALGOBACK_ENTITLEMENT_MAX_AGE_MS < parsed.ALGOBACK_PLAN_CATALOG_FRESH_MS) {
  throw new Error(
    'ALGOBACK_ENTITLEMENT_MAX_AGE_MS no puede ser menor que ALGOBACK_PLAN_CATALOG_FRESH_MS.'
  );
}
for (const name of ['ALGOBACK_BILLING_API_BASE_URL', 'ALGOBACK_BILLING_MODAL_BASE_URL'] as const) {
  const value = parsed[name];
  if (!value) continue;
  const url = new URL(value);
  const localTest = parsed.NODE_ENV !== 'production'
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(localTest && url.protocol === 'http:'))
      || url.username || url.password || url.search || url.hash
      || url.pathname !== '/') {
    throw new Error(`${name} debe ser un origen HTTPS sin credenciales, ruta ni querystring.`);
  }
}

if (deployment.deploymentMode === 'ON_PREMISES') {
  if (!parsed.SINGLE_TENANT_NAME) {
    throw new Error('SINGLE_TENANT_NAME es obligatorio en modo ON_PREMISES.');
  }
  if (!parsed.ON_PREMISES_SETUP_TOKEN) {
    throw new Error('ON_PREMISES_SETUP_TOKEN es obligatorio en modo ON_PREMISES.');
  }
  if (parsed.ON_PREMISES_SETUP_TOKEN === parsed.JWT_SECRET) {
    throw new Error('ON_PREMISES_SETUP_TOKEN debe ser distinto de JWT_SECRET.');
  }
}

function parseWebOrigins(value: string): string[] {
  const origins = value.split(',').map((item) => item.trim()).filter(Boolean);
  if (!origins.length) {
    throw new Error('WEB_URL debe contener al menos un origen permitido.');
  }

  return origins.map((item) => {
    const url = new URL(item);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error(`Origen no permitido en WEB_URL: ${item}`);
    }
    if (url.pathname !== '/' || url.search || url.hash) {
      throw new Error(`WEB_URL solo acepta orígenes, sin rutas ni parámetros: ${item}`);
    }
    return url.origin;
  });
}

const webOrigins = [...new Set(parseWebOrigins(parsed.WEB_URL))];
const databaseUrl = new URL(parsed.DATABASE_URL);
const databaseIsLocal = ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const cookieSecure = parsed.COOKIE_SECURE ?? parsed.NODE_ENV === 'production';
const durationUnitSeconds = { s: 1, m: 60, h: 3600, d: 86_400 } as const;
function durationSeconds(value: string): number {
  const match = value.toLowerCase().match(/^(\d+)([smhd])$/);
  return Number(match?.[1])
    * durationUnitSeconds[match?.[2] as keyof typeof durationUnitSeconds];
}
const jwtLifetimeSeconds = durationSeconds(parsed.JWT_EXPIRES_IN);
const accessTokenLifetimeSeconds = durationSeconds(parsed.ACCESS_TOKEN_EXPIRES_IN);

if (Boolean(parsed.FIREBASE_PROJECT_ID) !== Boolean(parsed.PUSH_TOKEN_ENCRYPTION_KEY)) {
  throw new Error(
    'FIREBASE_PROJECT_ID y PUSH_TOKEN_ENCRYPTION_KEY deben configurarse juntos.'
  );
}
if (parsed.PUSH_TOKEN_ENCRYPTION_KEY) {
  decodeInternalSecret(parsed.PUSH_TOKEN_ENCRYPTION_KEY, 'PUSH_TOKEN_ENCRYPTION_KEY');
}
const appleIapValues = [
  parsed.APPLE_IAP_BUNDLE_ID,
  parsed.APPLE_IAP_APP_ID,
  parsed.APPLE_IAP_ROOT_CERT_PATHS
];
if (appleIapValues.some(Boolean) && !appleIapValues.every(Boolean)) {
  throw new Error(
    'Apple IAP requiere APPLE_IAP_BUNDLE_ID, APPLE_IAP_APP_ID y '
    + 'APPLE_IAP_ROOT_CERT_PATHS juntos.'
  );
}
if (
  Boolean(parsed.GOOGLE_PLAY_PUBSUB_AUDIENCE)
  !== Boolean(parsed.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL)
) {
  throw new Error(
    'Google Play RTDN requiere GOOGLE_PLAY_PUBSUB_AUDIENCE y '
    + 'GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL juntos.'
  );
}

if (parsed.COOKIE_SAME_SITE === 'none' && !cookieSecure) {
  throw new Error('COOKIE_SAME_SITE=none requiere COOKIE_SECURE=true.');
}
if (parsed.JWT_COOKIE_MAX_AGE_MS > jwtLifetimeSeconds * 1000) {
  throw new Error('JWT_COOKIE_MAX_AGE_MS no puede superar la duración de JWT_EXPIRES_IN.');
}
if (accessTokenLifetimeSeconds < 120 || accessTokenLifetimeSeconds > 900) {
  throw new Error('ACCESS_TOKEN_EXPIRES_IN debe estar entre 2 y 15 minutos.');
}

function decodeInternalSecret(value: string, name: string): Buffer {
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length < 32 || decoded.toString('base64url') !== value) {
    throw new Error(`${name} debe codificar al menos 32 bytes aleatorios en Base64URL.`);
  }
  return decoded;
}

if (parsed.INTERNAL_PLATFORM_API_ENABLED) {
  if (deployment.deploymentMode !== 'CLOUD') {
    throw new Error('API interna de plataforma solo está disponible en despliegue CLOUD.');
  }
  const required = [
    parsed.INTERNAL_PLATFORM_CLIENT_ID,
    parsed.INTERNAL_PLATFORM_CURRENT_KEY_ID,
    parsed.INTERNAL_PLATFORM_CURRENT_SECRET,
    parsed.INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT
  ];
  if (required.some((value) => !value)) {
    throw new Error(
      'API interna habilitada requiere client ID, key ID, secreto y expiración actuales.'
    );
  }
  decodeInternalSecret(
    parsed.INTERNAL_PLATFORM_CURRENT_SECRET!,
    'INTERNAL_PLATFORM_CURRENT_SECRET'
  );
  if (new Date(parsed.INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT!).getTime() <= Date.now()) {
    throw new Error('INTERNAL_PLATFORM_CURRENT_SECRET ya está vencido.');
  }
  const previousValues = [
    parsed.INTERNAL_PLATFORM_PREVIOUS_KEY_ID,
    parsed.INTERNAL_PLATFORM_PREVIOUS_SECRET,
    parsed.INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT
  ];
  const previousCount = previousValues.filter(Boolean).length;
  if (previousCount !== 0 && previousCount !== previousValues.length) {
    throw new Error('Credencial interna anterior debe configurarse completa o eliminarse.');
  }
  if (previousCount === previousValues.length) {
    decodeInternalSecret(
      parsed.INTERNAL_PLATFORM_PREVIOUS_SECRET!,
      'INTERNAL_PLATFORM_PREVIOUS_SECRET'
    );
    if (parsed.INTERNAL_PLATFORM_PREVIOUS_KEY_ID === parsed.INTERNAL_PLATFORM_CURRENT_KEY_ID) {
      throw new Error('Key IDs internos actual y anterior deben ser distintos.');
    }
    if (parsed.INTERNAL_PLATFORM_PREVIOUS_SECRET === parsed.INTERNAL_PLATFORM_CURRENT_SECRET) {
      throw new Error('Secretos internos actual y anterior deben ser distintos.');
    }
  }
  const forbiddenSecrets = [
    parsed.JWT_SECRET,
    parsed.JWT_SECRET_PREVIOUS,
    parsed.REFRESH_TOKEN_PEPPER,
    parsed.REFRESH_TOKEN_PEPPER_PREVIOUS,
    parsed.MFA_ENCRYPTION_KEY,
    parsed.MFA_ENCRYPTION_KEY_PREVIOUS,
    parsed.ON_PREMISES_SETUP_TOKEN
  ].filter(Boolean);
  if (forbiddenSecrets.includes(parsed.INTERNAL_PLATFORM_CURRENT_SECRET)) {
    throw new Error('Secreto M2M interno debe ser independiente de secretos de usuarios.');
  }
  if (
    parsed.INTERNAL_PLATFORM_PREVIOUS_SECRET
    && forbiddenSecrets.includes(parsed.INTERNAL_PLATFORM_PREVIOUS_SECRET)
  ) {
    throw new Error('Secreto M2M interno anterior debe ser independiente de secretos de usuarios.');
  }
}

if (parsed.NODE_ENV === 'production') {
  // El proceso de AlgoCrédito Admin (marca interna fijada por src/admin/bootstrap-env)
  // no factura ni recibe las credenciales de AlgoBack: la exigencia es del API público, que a su
  // vez se niega a arrancar con APP_PROCESS_ROLE definido (src/server.ts).
  if (deployment.deploymentMode === 'CLOUD' && !isAdministrativeProcess()
      && parsed.SUBSCRIPTION_BILLING_AUTHORITY !== 'ALGOBACK') {
    throw new Error(
      'CLOUD en producción requiere SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK.'
    );
  }
  if (parsed.HOST !== '127.0.0.1') {
    throw new Error('HOST debe ser 127.0.0.1 en producción.');
  }
  if (parsed.JWT_SECRET.length < 32 || knownUnsafeSecrets.has(parsed.JWT_SECRET)) {
    throw new Error('JWT_SECRET debe ser único, no predecible y tener al menos 32 caracteres en producción.');
  }
  if (databaseUrl.password === 'algocredito_dev') {
    throw new Error('DATABASE_URL no puede usar la contraseña de desarrollo en producción.');
  }
  if (!databaseIsLocal && parsed.DB_SSL !== 'require') {
    throw new Error('DB_SSL=require es obligatorio para una base de datos remota en producción.');
  }
  if (webOrigins.some((origin) => !origin.startsWith('https://'))) {
    throw new Error('Todos los orígenes WEB_URL deben usar HTTPS en producción.');
  }
  if (!cookieSecure) {
    throw new Error('COOKIE_SECURE debe estar activo en producción.');
  }
  if (jwtLifetimeSeconds < 300 || jwtLifetimeSeconds > 86_400) {
    throw new Error('JWT_EXPIRES_IN debe estar entre 5 minutos y 24 horas en producción.');
  }
  if (!parsed.MFA_ENCRYPTION_KEY) {
    throw new Error('MFA_ENCRYPTION_KEY es obligatoria en producción.');
  }
  if (
    deployment.deploymentMode === 'ON_PREMISES'
    && parsed.ON_PREMISES_SETUP_TOKEN === 'PEGA_AQUI_UN_TOKEN_SECRETO'
  ) {
    throw new Error('ON_PREMISES_SETUP_TOKEN no puede usar el valor de ejemplo.');
  }
  if (parsed.MALWARE_SCANNER !== 'clamdscan') {
    throw new Error('MALWARE_SCANNER=clamdscan es obligatorio en producción.');
  }
  if (
    !path.isAbsolute(parsed.FILE_STORAGE_ROOT)
    || !path.isAbsolute(parsed.CLAMAV_CONFIG_PATH)
    || !path.isAbsolute(parsed.CLAMAV_DATABASE_PATH)
    || (parsed.CLAMAV_SOCKET && !path.isAbsolute(parsed.CLAMAV_SOCKET))
  ) {
    throw new Error('Las rutas de archivos y ClamAV deben ser absolutas en producción.');
  }
}

/**
 * Días hacia atrás que mira el planificador de recordatorios: los
 * configurados, nunca más que el horizonte de deduplicación (13.2). Una
 * configuración más larga se trata como insegura y se acota; la retención lo
 * advierte en su resumen.
 */
export function notificationReminderLookbackDays(): number {
  return Math.min(config.NOTIFICATION_LOOKBACK_DAYS, config.NOTIFICATION_REMINDER_DEDUP_DAYS);
}

export const config = {
  ...parsed,
  /** Alias transitorio para consumidores internos anteriores al cambio de marca. */
  APP_NAME: parsed.APP_DISPLAY_NAME,
  DEPLOYMENT: deployment,
  REFRESH_TOKEN_PEPPER: parsed.REFRESH_TOKEN_PEPPER ?? parsed.JWT_SECRET,
  COOKIE_SECURE: cookieSecure,
  WEB_ORIGINS: webOrigins,
  JWT_LIFETIME_SECONDS: jwtLifetimeSeconds,
  ACCESS_TOKEN_LIFETIME_SECONDS: accessTokenLifetimeSeconds
};
