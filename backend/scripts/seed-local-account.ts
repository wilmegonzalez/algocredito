/**
 * Crea una empresa y un propietario para trabajar en local.
 *
 * Reproduce lo que hace `registration.service.ts` al registrar una empresa,
 * reutilizando sus mismos ayudantes —roles por defecto, producto de préstamo,
 * contabilidad, horario, versión de políticas y suscripción de prueba— para
 * que la cuenta quede idéntica a una registrada por la aplicación. Copiar el
 * SQL a mano se desviaría en cuanto el registro cambie.
 *
 * Existe porque el barrido de la base de pruebas borra también las cuentas de
 * trabajo local: son indistinguibles del residuo que dejan las pruebas. Esto
 * las devuelve en un comando.
 *
 * Uso:
 *   npm run seed:local
 *   CORREO=... CLAVE=... EMPRESA=... npm run seed:local
 */
import bcrypt from 'bcryptjs';
import { createDefaultTenantRoles } from '../src/core/security/permissions.js';
import { createDefaultLoanProduct } from '../src/core/tenancy/default-loan-product.js';
import { recordTenantPolicyVersion } from '../src/core/policies/tenant-policy.service.js';
import { seedDefaultAccounting } from '../src/modules/accounting/accounting.repository.js';
import { repository } from '../src/core/database/repository.js';
import { slugify } from '../src/shared/utils.js';

const empresa = process.env.EMPRESA ?? 'Empresa Demo';
const nombre = process.env.NOMBRE ?? 'Usuario Demo';
const usuario = process.env.USUARIO ?? 'usuario.demo';
const correo = process.env.CORREO ?? 'demo.20260724@example.com';
const clave = process.env.CLAVE ?? 'DemoSeguro2026!';

const cliente = await repository.connect();
try {
  await cliente.query('BEGIN');

  const yaExiste = await cliente.query(
    'SELECT 1 FROM users WHERE lower(btrim(email)) = lower(btrim($1))',
    [correo]
  );
  if (yaExiste.rowCount) {
    console.log(`${correo} ya existe. No se toca nada.`);
    await cliente.query('ROLLBACK');
    process.exit(0);
  }

  const organizacion = await cliente.query(
    'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
    [empresa, slugify(empresa)]
  );
  const tenantId = organizacion.rows[0].id;
  await cliente.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
  await createDefaultTenantRoles(cliente, tenantId);

  const usuarioCreado = await cliente.query(
    `INSERT INTO users (name, username, email, password_hash)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [nombre, usuario, correo, await bcrypt.hash(clave, 12)]
  );
  const userId = usuarioCreado.rows[0].id;

  await cliente.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id)
     SELECT $1, $2, 'OWNER', id FROM roles WHERE tenant_id = $1 AND code = 'OWNER'`,
    [tenantId, userId]
  );
  await createDefaultLoanProduct(cliente, tenantId, userId);
  await seedDefaultAccounting(cliente, tenantId, userId);

  const horario = await cliente.query(
    `INSERT INTO access_schedules (
       tenant_id, name, description, restrictions_enabled,
       access_start_time, access_end_time, access_days, allow_holidays, created_by
     ) VALUES (
       $1, 'Horario predeterminado', 'Horario general de la empresa.',
       false, '08:00'::time, '18:00'::time,
       ARRAY[1, 2, 3, 4, 5]::smallint[], true, $2
     ) RETURNING id`,
    [tenantId, userId]
  );
  await cliente.query(
    'UPDATE organizations SET default_access_schedule_id = $2 WHERE id = $1',
    [tenantId, horario.rows[0].id]
  );
  await recordTenantPolicyVersion(
    cliente, tenantId, userId, 'Políticas seguras iniciales de la nueva empresa.'
  );

  const suscripcion = await cliente.query(
    `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
     SELECT $1, id, 'TRIALING', now() + interval '14 days'
     FROM plans WHERE code = 'ESSENTIAL'
     RETURNING id, created_at, trial_ends_at`,
    [tenantId]
  );
  if (!suscripcion.rowCount) {
    throw new Error('No existe el plan ESSENTIAL: la base no está sembrada del todo.');
  }
  await cliente.query(
    `INSERT INTO subscription_trial_periods
       (tenant_id, subscription_id, starts_at, ends_at, grant_type)
     VALUES ($1, $2, $3, $4, 'INITIAL_REGISTRATION')`,
    [
      tenantId, suscripcion.rows[0].id,
      suscripcion.rows[0].created_at, suscripcion.rows[0].trial_ends_at
    ]
  );

  await cliente.query('COMMIT');
  console.log(`Cuenta local lista.
  empresa:  ${empresa}
  correo:   ${correo}
  clave:    ${clave}
  caja y correo saliente: desactivados (valor por defecto)`);
} catch (error) {
  await cliente.query('ROLLBACK').catch(() => undefined);
  console.error('No se pudo crear la cuenta local.', error);
  process.exitCode = 70;
} finally {
  cliente.release();
  await repository.end?.();
}
