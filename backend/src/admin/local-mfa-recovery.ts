import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import type { AdminConfig } from './config.js';
import { sealSecret } from './crypto.js';
import { adminTx } from './db.js';
import { validateTotp } from '../modules/mfa/mfa-totp.service.js';

/** Recuperación presencial por CLI; nunca se expone como ruta HTTP. */
export async function recoverAdminTotp(config: AdminConfig, input: {
  email: string; password: string; secret: string; code: string; reason: string;
}) {
  const email = input.email.trim().toLowerCase();
  const reason = input.reason.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || reason.length < 10 || reason.length > 500) {
    throw new Error('Indica correo y motivo de recuperación (10–500 caracteres).');
  }
  return adminTx(async (client) => {
    const user = (await client.query(`SELECT id,status,password_hash,locked_until FROM platform_admin_users
      WHERE email=$1 FOR UPDATE`, [email])).rows[0];
    if (!user || user.status !== 'ACTIVE' || !user.password_hash ||
        (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) ||
        !await bcrypt.compare(input.password, user.password_hash)) {
      throw new Error('Recuperación denegada: cuenta no disponible o contraseña incorrecta.');
    }
    const check = await validateTotp(input.secret, input.code);
    if (!check.valid || check.counter === null) throw new Error('El código del NUEVO factor no coincide.');
    const sealed = sealSecret(config.mfaKey, input.secret);
    await client.query(`UPDATE platform_admin_users SET mfa_secret_ciphertext=$2,mfa_secret_iv=$3,
      mfa_secret_auth_tag=$4,mfa_key_version=$5,mfa_enabled_at=now(),mfa_last_counter=$6,
      auth_version=auth_version+1,updated_at=now() WHERE id=$1`,
    [user.id, sealed.ciphertext, sealed.iv, sealed.authTag, sealed.keyVersion, check.counter]);
    const sessions = await client.query(`UPDATE platform_admin_sessions SET revoked_at=now(),
      revoked_reason='LOCAL_MFA_RECOVERY' WHERE admin_user_id=$1 AND revoked_at IS NULL`, [user.id]);
    await client.query(`INSERT INTO platform_admin_audit_log(admin_user_id,action,outcome,target_type,
      target_id,reason,request_id,metadata) VALUES($1,'ADMIN_MFA_RECOVERED_LOCALLY','SUCCESS',
      'ADMIN_USER',$5,$2,$3,$4)`, [user.id, reason, randomUUID(),
    { via: 'LOCAL_CLI', sessionsRevoked: sessions.rowCount }, user.id]);
    return { recovered: true, email, sessionsRevoked: sessions.rowCount };
  });
}
