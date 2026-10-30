import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { z } from 'zod';
import {
  AuthorizationError, REQUEST_FORMAT, verifyEnvelope, type VerifiedAuthorization
} from '../modules/accounts/regulatory-authorization.js';

/**
 * Autorizaciones regulatorias ON_PREMISES (161).
 *
 * Herramienta administrativa del operador. Nunca firma ni contiene claves
 * privadas: verifica documentos firmados por la plataforma con las claves
 * públicas del release y los importa con el rol regulatorio dedicado
 * (REGULATORY_DATABASE_URL), nunca con el runtime. La base valida tenant,
 * instalación, identidad legal, clase, orden y vigencia y registra auditoría.
 */
const usage = `Autorizaciones regulatorias firmadas (sin claves privadas, sin dinero).
installation-id
request --tenant UUID --class DEPOSIT_TAKING|CUSTOMER_BALANCE --output FILE
verify --file FILE
import --file FILE --operator TEXT --execute
Las órdenes con base usan REGULATORY_DATABASE_URL (rol regulatorio, nunca el runtime).
Cada archivo de salida debe ser nuevo.`;

const uuid = z.string().guid('Invalid uuid');
const regulatoryClass = z.enum(['DEPOSIT_TAKING', 'CUSTOMER_BALANCE']);
const operator = z.string().trim().min(2).max(80).regex(/^[\p{L}\p{N} ._@-]+$/u);

function fail(code: string): never { throw new Error(code); }

function readEnvelope(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 65536) fail('INVALID_FILE');
    return JSON.parse(readFileSync(fd).toString('utf8'));
  } finally { closeSync(fd); }
}

function outputFile(path: string, value: unknown) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try { writeSync(fd, JSON.stringify(value, null, 2) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function withRegulatory<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.REGULATORY_DATABASE_URL;
  if (!url) fail('REGULATORY_DATABASE_URL_REQUIRED');
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) fail('REGULATORY_ROLE_MUST_DIFFER_FROM_RUNTIME');
  const client = new pg.Client({ connectionString: url, application_name: 'algocredito-regulatory-cli' });
  await client.connect();
  try { return await work(client); } finally { await client.end(); }
}

function summary(verified: VerifiedAuthorization) {
  const doc = verified.document;
  return { authorizationId: doc.authorizationId, tenantId: doc.tenantId, installationId: doc.installationId,
    regulatoryClass: doc.regulatoryClass, action: doc.action, sequence: doc.sequence, validFrom: doc.validFrom,
    validUntil: doc.validUntil, legalValidUntil: doc.legalValidUntil, keyId: verified.keyId,
    documentSha256: verified.documentSha256 };
}

export async function run(args: string[], print: (value: unknown) => void = value => console.log(JSON.stringify(value, null, 2))) {
  const [command] = args;
  if (command === 'installation-id') {
    print(await withRegulatory(async client => ({ installationId:
      (await client.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id })));
    return;
  }
  if (command === 'request') {
    const tenantId = uuid.parse(option(args, '--tenant'));
    const cls = regulatoryClass.parse(option(args, '--class'));
    const output = option(args, '--output') ?? fail('OUTPUT_REQUIRED');
    const request = await withRegulatory(async client => {
      const installationId = (await client.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
      const org = (await client.query<{ legal_name: string | null; tax_id_type: string | null; tax_id: string }>(
        `SELECT legal_name, tax_id_type, regexp_replace(COALESCE(tax_id,''),'[^0-9]','','g') AS tax_id
           FROM organizations WHERE id=$1`, [tenantId])).rows[0];
      if (!org || !org.tax_id_type || !org.tax_id) fail('TENANT_LEGAL_IDENTITY_REQUIRED');
      // Solo datos públicos de identificación: sin secretos ni evidencia.
      return { format: REQUEST_FORMAT, installationId, tenantId, regulatoryClass: cls,
        tenantLegalId: { type: org.tax_id_type, number: org.tax_id }, legalName: org.legal_name,
        generatedAt: new Date().toISOString() };
    });
    outputFile(resolve(output), request);
    print({ written: output, installationId: request.installationId });
    return;
  }
  if (command === 'verify') {
    const file = option(args, '--file') ?? fail('FILE_REQUIRED');
    print({ verified: true, ...summary(verifyEnvelope(readEnvelope(file))) });
    return;
  }
  if (command === 'import') {
    const file = option(args, '--file') ?? fail('FILE_REQUIRED');
    const who = operator.parse(option(args, '--operator'));
    if (!args.includes('--execute')) fail('EXECUTE_FLAG_REQUIRED');
    const verified = verifyEnvelope(readEnvelope(file));
    const id = await withRegulatory(async client => {
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [verified.document.tenantId]);
        const result = await client.query<{ id: string }>('SELECT account_authorization_import_161($1,$2,$3,$4,$5,$6) AS id',
          [verified.document.tenantId, verified.canonical, verified.signature, verified.documentSha256,
            'ON_PREMISES_IMPORT', `operator:${who}`]);
        await client.query('COMMIT');
        return result.rows[0]!.id;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
    print({ imported: true, id, ...summary(verified) });
    return;
  }
  console.error(usage);
  process.exitCode = 64;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch((error: unknown) => {
    const code = error instanceof AuthorizationError ? error.code
      : (error as { message?: string }).message?.match(/^[A-Z][A-Z0-9_]+$/) ? (error as Error).message : 'REGULATORY_CLI_FAILED';
    console.error(JSON.stringify({ error: code }));
    process.exitCode = 1;
  });
}
