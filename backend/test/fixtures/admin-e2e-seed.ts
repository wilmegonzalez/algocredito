import '../../src/admin/bootstrap-env.js';
import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { loadAdminConfig } from '../../src/admin/config.js';
import { sealSecret } from '../../src/admin/crypto.js';
import { createDefaultTenantRoles } from '../../src/core/security/permissions.js';
import { closeDatabase } from '../../src/core/database/connection.js';
import {closeAdminDatabase} from '../../src/admin/db.js';

/**
 * Siembra sintética para el E2E del panel (solo en el clúster desechable de
 * admin-panel-local.test.sh). Un juego de administradores por proyecto de
 * Playwright, para que cada navegador use sus propios pasos TOTP.
 */
if (process.env.APP_TEST_DISPOSABLE_DATABASE !== '1') throw new Error('Solo en bases desechables.');
const PROJECTS = ['chromium-desktop', 'chromium-tablet', 'chromium-mobile', 'webkit-desktop', 'webkit-mobile'];
const PASSWORD = 'E2E-Admin-Clave-178!';
const config = loadAdminConfig();
const owner = new pg.Client({ connectionString: process.env.ADMIN_TEST_OWNER_URL });
  const adminOwner = new pg.Client({ connectionString: process.env.ADMIN_TEST_ADMIN_OWNER_URL });
await owner.connect(); await adminOwner.connect();
function base32(bytes: Buffer): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0; let value = 0; let output = '';
  for (const byte of bytes) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { output += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}
const tenantId = randomUUID(); const userId = randomUUID();
await owner.query("SELECT set_config('app.tenant_id',$1,false)", [tenantId]);
await owner.query(`INSERT INTO organizations(id,name,slug,legal_name,contact_email) VALUES($1,'Empresa E2E Admin',$2,'Empresa E2E Admin SRL',$3)`,
  [tenantId, `e2e-${tenantId.slice(0, 8)}`, `e2e-${tenantId.slice(0, 8)}@example.test`]);
await createDefaultTenantRoles(owner as never, tenantId);
await owner.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Usuaria E2E',$2,$3,$4)`,
  [userId, `e2e-user-${userId.slice(0, 6)}`, `e2e-user-${userId.slice(0, 6)}@example.test`, await bcrypt.hash(randomUUID(), 4)]);
await owner.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER'`, [tenantId, userId]);
const sub = (await owner.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at,billing_authority)
  SELECT $1,id,'TRIALING',now()+interval '5 days','LOCAL_LEGACY' FROM plans WHERE code='TRIAL' RETURNING id`, [tenantId])).rows[0];
await owner.query(`INSERT INTO subscription_trial_periods(tenant_id,subscription_id,starts_at,ends_at,grant_type)
  VALUES($1,$2,now(),now()+interval '5 days','INITIAL_REGISTRATION')`, [tenantId, sub.id]);
const projects: Record<string, Record<string, { email: string; secret: string }>> = {};
const hash = await bcrypt.hash(PASSWORD, 4);
for (const project of PROJECTS) {
  projects[project] = {};
  for (const [label, role] of [['super', 'SUPERADMIN'], ['support', 'SUPPORT_OPERATOR'], ['security', 'SECURITY_ADMIN'], ['passkey', 'SUPERADMIN']] as const) {
    const secret = base32(randomBytes(20));
    const sealed = sealSecret(config.mfaKey, secret);
    const email = `${label}.${project}.${randomUUID().slice(0, 6)}@platform.test`;
    const id = (await adminOwner.query(`INSERT INTO platform_admin_users(email,display_name,status,password_hash,password_changed_at,mfa_secret_ciphertext,
        mfa_secret_iv,mfa_secret_auth_tag,mfa_key_version,mfa_enabled_at,created_via) VALUES($1,$2,'ACTIVE',$3,now(),$4,$5,$6,1,now(),'LOCAL_CLI') RETURNING id`,
      [email, `${label === 'super' ? 'Superadmin' : label === 'support' ? 'Soporte' : label === 'passkey' ? 'Acceso con llave' : 'Seguridad'} ${project}`, hash, sealed.ciphertext, sealed.iv, sealed.authTag])).rows[0].id;
    await adminOwner.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason) VALUES($1,$2,'LOCAL_CLI','Fixture E2E 178')`, [id, role]);
    projects[project]![label] = { email, secret };
  }
}
await owner.end(); await adminOwner.end();
await closeDatabase();await closeAdminDatabase();
console.log(JSON.stringify({ password: PASSWORD, tenantId, userId, projects }));
