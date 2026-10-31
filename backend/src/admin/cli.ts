import './bootstrap-env.js';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { closeDatabase } from '../core/database/connection.js';
import { generateTotpSecret, validateTotp } from '../modules/mfa/mfa-totp.service.js';
import { adminPasswordProblem, hashAdminPassword, totpUri } from './auth.js';
import { loadAdminConfig } from './config.js';
import { sealSecret } from './crypto.js';
import { adminQuery, adminTx,closeAdminDatabase } from './db.js';
import { recoverAdminTotp } from './local-mfa-recovery.js';
import { evidenceCapability } from '../institution-evidence/channel.js';

/**
 * Operaciones locales explícitas del panel. No hay administrador por omisión ni
 * privilegios automáticos al arrancar: el primero se crea aquí, una sola vez,
 * por quien opera el servidor. Contraseña y código MFA se leen por stdin.
 *
 *   npm run admin -- bootstrap --email ana@example.com --name "Ana Pérez"
 *   npm run admin -- list
 *   npm run admin -- unlock --email ana@example.com
 */
const [command, ...rest] = process.argv.slice(2);
const option = (name: string) => {
  const index = rest.indexOf(`--${name}`);
  return index >= 0 ? rest[index + 1] : undefined;
};

function lines() {
  const reader = createInterface({ input: process.stdin, terminal: false });
  const queue: string[] = [];
  const waiting: Array<{ resolve: (line: string) => void; reject: (error: Error) => void }> = [];
  let closed = false;
  reader.on('line', (line) => { const next = waiting.shift(); if (next) next.resolve(line); else queue.push(line); });
  reader.on('close', () => {
    closed = true;
    for (const next of waiting.splice(0)) next.reject(new Error('Entrada cerrada; operación cancelada.'));
  });
  return {
    next(prompt: string): Promise<string> {
      process.stderr.write(prompt);
      const line = queue.shift();
      if (line !== undefined) return Promise.resolve(line);
      if (closed) return Promise.reject(new Error('Entrada cerrada; operación cancelada.'));
      return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    },
    close: () => reader.close()
  };
}

async function audit(action: string, adminId: string | null, metadata: Record<string, unknown> = {}) {
  await adminQuery(`INSERT INTO platform_admin_audit_log(admin_user_id,action,outcome,request_id,metadata)
    VALUES($1,$2,'SUCCESS',$3,$4)`, [adminId, action, randomUUID(), { ...metadata, via: 'LOCAL_CLI' }]);
}

async function bootstrap() {
  const config = loadAdminConfig();
  const email = (option('email') ?? '').trim().toLowerCase();
  const name = (option('name') ?? '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || name.length < 2) throw new Error('Indica --email y --name válidos.');
  const existing = Number((await adminQuery('SELECT count(*) FROM platform_admin_users')).rows[0]?.count ?? 0);
  if (existing > 0) throw new Error('Ya existen administradores: el alta inicial solo se hace una vez. Usa el panel (Seguridad).');
  const input = lines();
  const password = await input.next('Contraseña del superadministrador (mín. 14, mayúscula, minúscula, número y símbolo): ');
  const problem = adminPasswordProblem(password);
  if (problem) throw new Error(problem);
  const presetSecret = option('totp-secret');
  if (presetSecret && process.env.NODE_ENV !== 'test') throw new Error('--totp-secret solo se admite en pruebas.');
  const secret = presetSecret ?? await generateTotpSecret();
  process.stderr.write(`\nAgrega este factor en tu aplicación autenticadora:\n  ${totpUri(config.ADMIN_MFA_ISSUER, email, secret)}\n  Secreto: ${secret}\n\n`);
  const code = (await input.next('Código de 6 dígitos de la aplicación: ')).trim();
  input.close();
  const check = await validateTotp(secret, code);
  if (!check.valid || check.counter === null) throw new Error('El código MFA no coincide.');
  const hash = await hashAdminPassword(password);
  const sealed = sealSecret(config.mfaKey, secret);
  const id = await adminTx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,178))', ['platform-admin-bootstrap']);
    if (Number((await client.query('SELECT count(*) FROM platform_admin_users')).rows[0].count) > 0) {
      throw new Error('Otro proceso creó un administrador; el alta inicial no se repite.');
    }
    const row = (await client.query(`INSERT INTO platform_admin_users(email,display_name,status,password_hash,password_changed_at,
        mfa_secret_ciphertext,mfa_secret_iv,mfa_secret_auth_tag,mfa_key_version,mfa_enabled_at,mfa_last_counter,created_via)
      VALUES($1,$2,'ACTIVE',$3,now(),$4,$5,$6,$7,now(),$8,'LOCAL_CLI') RETURNING id`,
      [email, name, hash, sealed.ciphertext, sealed.iv, sealed.authTag, sealed.keyVersion, check.counter])).rows[0];
    await client.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason)
      VALUES($1,'SUPERADMIN','LOCAL_CLI','Alta inicial local explícita del primer superadministrador')`, [row.id]);
    return row.id as string;
  });
  await audit('ADMIN_BOOTSTRAP', id, { email });
  console.log(JSON.stringify({ created: true, id, email, role: 'SUPERADMIN' }));
}

async function list() {
  const rows = (await adminQuery(`SELECT u.email,u.display_name,u.status,(u.locked_until>now()) AS locked,
      coalesce((SELECT string_agg(role,',' ORDER BY role) FROM platform_admin_role_grants g WHERE g.admin_user_id=u.id AND g.revoked_at IS NULL),'') AS roles
    FROM platform_admin_users u ORDER BY u.created_at`)).rows;
  console.log(JSON.stringify(rows, null, 2));
}

/** Levanta un bloqueo temporal por intentos (operación de servidor, auditada). */
async function unlock() {
  const email = (option('email') ?? '').trim().toLowerCase();
  const row = (await adminQuery(`UPDATE platform_admin_users SET failed_attempts=0,locked_until=NULL,updated_at=now()
    WHERE email=$1 AND locked_until IS NOT NULL RETURNING id`, [email])).rows[0];
  if (!row) throw new Error('No hay un administrador bloqueado con ese correo.');
  await audit('ADMIN_UNLOCKED_LOCALLY', row.id);
  console.log(JSON.stringify({ unlocked: true, email }));
}

async function main() {
  switch (command) {
    case 'check-institution-evidence':
      if (!await evidenceCapability()) throw new Error('Custodio documental no disponible o incompatible. Las aprobaciones permanecen bloqueadas.');
      console.log('Custodio documental: protocolo, credencial, socket, almacenamiento, schema y auditoría verificados.');
      return;
    case 'recover-mfa': {
      const email = (option('email') ?? '').trim().toLowerCase();
      if (!process.stdin.isTTY || !process.stderr.isTTY || option('confirm-email') !== email || !email) {
        throw new Error('Recuperación solo en terminal interactiva; confirma --confirm-email con el correo exacto.');
      }
      const config = loadAdminConfig();
      const input = lines();
      try {
        const password = await input.next('Contraseña ACTUAL del administrador: ');
        const reason = await input.next('Motivo de recuperación (10–500 caracteres, sin secretos): ');
        const secret = await generateTotpSecret();
        process.stderr.write(`\nNO copies ni compartas esta pantalla. Inscribe un NUEVO factor:\n${totpUri(config.ADMIN_MFA_ISSUER, email, secret)}\n\n`);
        const code = (await input.next('Código de 6 dígitos del NUEVO factor: ')).trim();
        console.log(JSON.stringify(await recoverAdminTotp(config, { email, password, reason, secret, code })));
      } finally { input.close(); }
      return;
    }
    case 'bootstrap': await bootstrap(); return;
    case 'list': await list(); return;
    case 'unlock': await unlock(); return;
    default: throw new Error('Uso: admin <bootstrap|list|unlock|recover-mfa|check-institution-evidence> [opciones]');
  }
}

main().then(() => closeAdminDatabase()).then(() => closeDatabase()).then(() => process.exit(0)).catch(async (error: unknown) => {
  console.error(`Error: ${(error as Error).message}`);
  await closeDatabase().catch(() => undefined);
  await closeAdminDatabase().catch(() => undefined);
  process.exit(1);
});
