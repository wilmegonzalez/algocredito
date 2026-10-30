import { randomBytes } from 'node:crypto';
import dotenv from 'dotenv';
import { initializeAdministrativeProcess } from '../core/config/process-role.js';

/**
 * Se importa antes que cualquier módulo compartido. El proceso del panel
 * reutiliza servicios internos que cargan la configuración del API público,
 * pero no debe poseer sus secretos: con JWT_SECRET podría emitir tokens de
 * empresa y con MFA_ENCRYPTION_KEY descifrar los TOTP de los usuarios. Se
 * rechaza su presencia y se fijan valores efímeros que el panel nunca usa
 * para firmar ni descifrar (los factores de las empresas solo se anulan).
 *
 * dotenv solo lee el archivo indicado en DOTENV_CONFIG_PATH: el panel nunca
 * carga backend/.env.
 */
if (process.env.APP_PROCESS_ROLE && process.env.APP_PROCESS_ROLE !== 'admin') {
  throw new Error('APP_PROCESS_ROLE no corresponde al proceso administrativo.');
}
process.env.APP_PROCESS_ROLE = 'admin';
if (!process.env.DOTENV_CONFIG_PATH) process.env.DOTENV_CONFIG_PATH = '/dev/null';
// Solo el archivo del panel (nunca backend/.env); no sobrescribe el entorno del servicio.
dotenv.config({ path: process.env.DOTENV_CONFIG_PATH, quiet: true } as dotenv.DotenvConfigOptions);
for (const name of ['DATABASE_URL', 'REGULATORY_DATABASE_URL', 'MIGRATION_DATABASE_URL', 'ADMIN_MIGRATION_DATABASE_URL', 'JWT_SECRET', 'JWT_SECRET_PREVIOUS', 'MFA_ENCRYPTION_KEY', 'MFA_ENCRYPTION_KEY_PREVIOUS',
  'REFRESH_TOKEN_PEPPER', 'REFRESH_TOKEN_PEPPER_PREVIOUS', 'INTERNAL_PLATFORM_CURRENT_SECRET', 'INTERNAL_PLATFORM_PREVIOUS_SECRET',
  'ALGOBACK_BILLING_API_KEY', 'ALGOBACK_BILLING_HMAC_SECRET']) {
  if (process.env[name]) {
    throw new Error(`${name} no debe configurarse en el proceso administrativo; pertenece al API público.`);
  }
}
const ephemeral = () => randomBytes(48).toString('base64url');
process.env.JWT_SECRET = ephemeral();
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('base64url');
// El panel no recibe archivos; el escáner configurado solo se exige por la validación compartida.
if (process.env.NODE_ENV === 'production') process.env.MALWARE_SCANNER ??= 'clamdscan';
// La validación compartida exige orígenes HTTPS en producción; el panel solo usa el del frontend
// público para enlaces de recuperación (ADMIN_PUBLIC_WEB_URL, validado por su propia configuración).
if (!process.env.WEB_URL && process.env.ADMIN_PUBLIC_WEB_URL) process.env.WEB_URL = process.env.ADMIN_PUBLIC_WEB_URL;
// El pool compartido se usa únicamente para el puente de integración, nunca
// para credenciales/sesiones del panel. El CLI puede operar sin el puente.
if (!process.env.ADMIN_DATABASE_URL) throw new Error('ADMIN_DATABASE_URL es obligatoria.');
if (process.env.ADMIN_INTEGRATION_DATABASE_URL) {
 const own=new URL(process.env.ADMIN_DATABASE_URL),bridge=new URL(process.env.ADMIN_INTEGRATION_DATABASE_URL);
 if(own.pathname===bridge.pathname || own.username===bridge.username) throw new Error('ADMIN_DATABASE_URL y ADMIN_INTEGRATION_DATABASE_URL deben usar bases y roles distintos.');
}
process.env.DATABASE_URL=process.env.ADMIN_INTEGRATION_DATABASE_URL??'postgresql://disabled:disabled@127.0.0.1:1/disabled';
process.env.DB_POOL_MAX=process.env.ADMIN_DB_POOL_MAX??'4';
process.env.APP_SLUG ??= 'algocreditoadmin';
initializeAdministrativeProcess();
