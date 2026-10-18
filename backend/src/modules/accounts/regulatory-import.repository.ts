import pg from 'pg';
import { config } from '../../core/config/environment.js';
import { AuthorizationError, type VerifiedAuthorization } from './regulatory-authorization.js';

/**
 * Conexión del rol regulatorio dedicado (161). Es el único que puede ejecutar
 * account_authorization_import_161: el runtime de la aplicación no puede
 * escribir autorizaciones. Solo se abre para importar documentos ya
 * verificados criptográficamente.
 */
let regulatoryPool: pg.Pool | null = null;

function poolFor(url: string | undefined): pg.Pool {
  if (!url) throw new AuthorizationError('REGULATORY_IMPORT_UNAVAILABLE', 503);
  regulatoryPool ??= new pg.Pool({
    connectionString: url, max: 2, idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: config.DB_CONNECTION_TIMEOUT_MS,
    statement_timeout: config.DB_STATEMENT_TIMEOUT_MS,
    application_name: `${config.APP_SLUG}-regulatory`
  });
  return regulatoryPool;
}

const DOMAIN_CODES = new Set([
  'ACCOUNT_AUTHORIZATION_TENANT_MISMATCH', 'ACCOUNT_AUTHORIZATION_DOCUMENT_INVALID',
  'ACCOUNT_AUTHORIZATION_INSTALLATION_MISMATCH', 'ACCOUNT_AUTHORIZATION_LEGAL_ID_MISMATCH',
  'ACCOUNT_AUTHORIZATION_CLASS_INVALID', 'ACCOUNT_AUTHORIZATION_EXPIRED', 'ACCOUNT_AUTHORIZATION_REPLAYED',
  'ACCOUNT_AUTHORIZATION_SEQUENCE_INVALID', 'ACCOUNT_AUTHORIZATION_NOT_GRANTED',
  'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID'
]);

export async function importVerifiedAuthorization(input: {
  tenantId: string; verified: VerifiedAuthorization; via: 'PLATFORM_API' | 'ON_PREMISES_IMPORT';
  importedBy: string; url?: string;
}): Promise<string> {
  const client = await poolFor(input.url ?? config.REGULATORY_DATABASE_URL).connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [input.tenantId]);
    const result = await client.query<{ id: string }>(
      'SELECT account_authorization_import_161($1,$2,$3,$4,$5,$6) AS id',
      [input.tenantId, input.verified.canonical, input.verified.signature, input.verified.documentSha256,
        input.via, input.importedBy]);
    await client.query('COMMIT');
    return result.rows[0]!.id;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const message = (error as { message?: string }).message ?? '';
    if (DOMAIN_CODES.has(message)) throw new AuthorizationError(message, message === 'ACCOUNT_AUTHORIZATION_REPLAYED' ? 409 : 422);
    if ((error as { code?: string }).code === '42501') throw new AuthorizationError('REGULATORY_IMPORT_FORBIDDEN', 403);
    throw error;
  } finally {
    client.release();
  }
}

export async function regulatoryInstallationId(url?: string): Promise<string> {
  const client = await poolFor(url ?? config.REGULATORY_DATABASE_URL).connect();
  try {
    const result = await client.query<{ id: string }>('SELECT platform_installation_id_161() AS id');
    return result.rows[0]!.id;
  } finally {
    client.release();
  }
}

/** Identidad legal declarada de la empresa, para generar la solicitud. */
export async function regulatoryTenantIdentity(tenantId: string, url?: string) {
  const client = await poolFor(url ?? config.REGULATORY_DATABASE_URL).connect();
  try {
    const result = await client.query<{ legal_name: string | null; tax_id_type: string | null; tax_id: string | null }>(
      `SELECT legal_name, tax_id_type, regexp_replace(COALESCE(tax_id,''),'[^0-9]','','g') AS tax_id
         FROM organizations WHERE id=$1`, [tenantId]);
    return result.rows[0] ?? null;
  } finally {
    client.release();
  }
}

export async function closeRegulatoryPool(): Promise<void> {
  const current = regulatoryPool;
  regulatoryPool = null;
  await current?.end();
}
