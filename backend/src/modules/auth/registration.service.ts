import { initializeOnboarding } from '../onboarding/onboarding.repository.js';
import bcrypt from 'bcryptjs';
import type { Response, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { createDefaultTenantRoles } from '../../core/security/permissions.js';
import {
  createLoginSession,
  createSession,
  organizationOptions,
  recordAuthEvent,
  requireInitialDpop,
  sendSession
} from './auth-flow.service.js';
import { beginMfaLogin } from '../mfa/mfa.service.js';
import { withTenant } from '../../core/database/database.js';
import { audit, slugify } from '../../shared/utils.js';
import { authRepository as repository } from './auth.repository.js';
import {
  registerSchema
} from './auth.schemas.js';
import { normalizeDocumentNumber, registrationNames } from './auth-flow.service.js';
import { config } from '../../core/config/environment.js';
import { createDefaultLoanProduct } from '../../core/tenancy/default-loan-product.js';
import {
  recordTenantPolicyVersion
} from '../../core/policies/tenant-policy.service.js';
import { seedDefaultAccounting } from '../accounting/accounting.repository.js';
import { TRIAL_DURATION_DAYS } from '../subscriptions/plan-limits.service.js';
import { enqueueJob } from '../operations/operations.repository.js';
import { provisioningJobKey } from '../subscriptions/algoback/algoback-provisioning.service.js';

type RegisterInput = ReturnType<typeof registerSchema.parse>;

/**
 * El vínculo con AlgoBack y su job de alta, idempotentes.
 *
 * Se llaman dentro de la transacción del registro y otra vez al reconocer un
 * reintento: un alta anterior que quedó sin vínculo o sin job se completa, y
 * una que ya los tiene no cambia (ON CONFLICT y clave de idempotencia).
 * AlgoBack no se llama aquí: el job lo hace después, así que una
 * indisponibilidad de AlgoBack no puede tumbar el registro.
 */
async function scheduleAlgoBackProvisioning(
  client: PoolClient,
  input: { tenantId: string; userId: string; data: RegisterInput; documentNumber: string }
): Promise<void> {
  if (config.SUBSCRIPTION_BILLING_AUTHORITY !== 'ALGOBACK') return;
  await client.query(
    `INSERT INTO algoback_tenant_links(
       tenant_id,external_reference,provisioning_status,last_stage
     ) VALUES($1,$1,'PENDING','CREATE_CUSTOMER')
     ON CONFLICT(tenant_id) DO NOTHING`, [input.tenantId]
  );
  await enqueueJob(client, {
    tenantId: input.tenantId, jobType: 'ALGOBACK_PROVISIONING', payload: {},
    idempotencyKey: provisioningJobKey({
      tenantId: input.tenantId, entityType: input.data.customerType,
      taxIdType: input.data.documentType, taxId: input.documentNumber
    }),
    requestedBy: input.userId, maxAttempts: 3
  });
}

/**
 * ¿Es este registro el mismo que ya quedó guardado?
 *
 * Mismo correo, mismo usuario, misma identidad fiscal de una empresa de la
 * que es propietario, y la misma contraseña. Con todo eso, repetir el alta
 * es de quien la hizo: el caso de una respuesta perdida o de un alta anterior
 * que falló después de guardar. Si algo no coincide sigue siendo un 409 y no
 * se revela cuál de los datos pertenece a otra cuenta.
 */
async function registeredOwnerFor(
  data: RegisterInput,
  documentNumber: string
): Promise<{ userId: string; tenantId: string } | null> {
  const found = await repository.query<{
    id: string; username: string; password_hash: string; is_active: boolean;
  }>(
    `SELECT id, username, password_hash, is_active
       FROM users WHERE lower(btrim(email)) = $1
      LIMIT 1`,
    [data.email]
  );
  const user = found.rows[0];
  if (!user?.is_active || user.username.trim().toLowerCase() !== data.username) return null;
  if (!await bcrypt.compare(data.password, user.password_hash)) return null;
  for (const organization of await organizationOptions(user.id)) {
    const ownership = await repository.withTenant(organization.id, db => db.query(
      'SELECT membership_is_owner_237($1,$2) AS owner',
      [organization.id, organization.membershipId]
    ));
    if (!ownership.rows[0]?.owner) continue;
    const same = await repository.query(
      `SELECT 1 FROM organizations
        WHERE id = $1 AND identity_declared_at IS NOT NULL
          AND tax_id_type = $2 AND tax_id = $3`,
      [organization.id, data.documentType, documentNumber]
    );
    if (same.rowCount) return { userId: user.id, tenantId: organization.id };
  }
  return null;
}

/**
 * Respuesta a un reintento reconocido: la misma que un inicio de sesión con
 * esas credenciales (MFA, horario y cupos incluidos), nunca un atajo.
 */
async function answerRegistrationRetry(
  res: Response,
  owner: { userId: string; tenantId: string },
  data: RegisterInput,
  documentNumber: string
): Promise<void> {
  await withTenant(owner.tenantId, client => scheduleAlgoBackProvisioning(client, {
    tenantId: owner.tenantId, userId: owner.userId, data, documentNumber
  }));
  const mfaChallenge = await beginMfaLogin(
    owner.userId, owner.tenantId, data.dpopPublicJwk, data.deviceName, data.clientType
  );
  if (mfaChallenge) {
    res.json(mfaChallenge);
    return;
  }
  const session = await createLoginSession(
    owner.userId, owner.tenantId, 'REGISTRATION_RETRY',
    data.dpopPublicJwk, data.deviceName, undefined, data.clientType
  );
  if (!session) {
    res.status(403).json({ message: 'Tu acceso a esa empresa ya no está activo.' });
    return;
  }
  await recordAuthEvent(owner.tenantId, owner.userId, 'LOGIN_SUCCESS', {
    method: 'REGISTRATION_RETRY',
    deviceName: data.deviceName?.trim().slice(0, 160) || null
  });
  sendSession(res, session);
}

export const postRegister: RequestHandler = async (req, res, next) => {
  try {
    if (!config.DEPLOYMENT.publicRegistrationEnabled) {
      res.status(404).json({
        code: 'PUBLIC_REGISTRATION_DISABLED',
        message: 'El registro público de empresas no está disponible en esta instalación.'
      });
      return;
    }
    const data = registerSchema.parse(req.body);
    requireInitialDpop(req, data.dpopPublicJwk);
    /*
     * Identidad del titular, ya validada y normalizada: PERSON→CEDULA,
     * COMPANY→RNC, número en dígitos. Es lo que queda en `organizations`
     * como identidad declarada (migración 133) y lo que AlgoBack recibirá.
     */
    const names = registrationNames(data);
    const documentNumber = normalizeDocumentNumber(data.documentNumber);
    const client = await repository.connect();
    let userId = '';
    let tenantId = '';
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT
           EXISTS (
             SELECT 1 FROM users WHERE lower(btrim(email)) = $1
           ) AS "emailExists",
           EXISTS (
             SELECT 1 FROM users WHERE lower(btrim(username)) = $2
           ) AS "usernameExists",
           EXISTS (
             SELECT 1 FROM organizations
              WHERE identity_declared_at IS NOT NULL
                AND tax_id_type = $3 AND tax_id = $4
           ) AS "identityExists"`,
        [data.email, data.username, data.documentType, documentNumber]
      );
      if (existing.rows[0].emailExists || existing.rows[0].usernameExists || existing.rows[0].identityExists) {
        await client.query('ROLLBACK');
        const owner = existing.rows[0].emailExists && existing.rows[0].usernameExists
          && existing.rows[0].identityExists
          ? await registeredOwnerFor(data, documentNumber)
          : null;
        if (owner) {
          await answerRegistrationRetry(res, owner, data, documentNumber);
          return;
        }
        const code = existing.rows[0].emailExists
          ? 'EMAIL_ALREADY_REGISTERED'
          : existing.rows[0].usernameExists
            ? 'USERNAME_ALREADY_REGISTERED'
            : 'TAX_ID_ALREADY_REGISTERED';
        res.status(409).json({
          code,
          message: code === 'EMAIL_ALREADY_REGISTERED'
            ? 'Este correo electrónico ya está registrado.'
            : code === 'USERNAME_ALREADY_REGISTERED'
              ? 'Este nombre de usuario ya está registrado.'
              : data.customerType === 'PERSON'
                ? 'Esta cédula ya tiene una cuenta registrada. Inicia sesión o pide acceso a su propietario.'
                : 'Este RNC ya tiene una cuenta registrada. Inicia sesión o pide acceso a su propietario.'
        });
        return;
      }

      const organization = await client.query(
        `INSERT INTO organizations (
           name, slug, legal_name, entity_type, tax_id_type, tax_id,
           contact_email, contact_phone, identity_declared_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
         RETURNING id`,
        [
          names.organizationName, slugify(names.organizationName), names.legalName,
          data.customerType, data.documentType, documentNumber,
          data.email, data.phone ?? null
        ]
      );
      tenantId = organization.rows[0].id;
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      await initializeOnboarding(client, tenantId);
      await createDefaultTenantRoles(client, tenantId);

      const passwordHash = await bcrypt.hash(data.password, 12);
      const userResult = await client.query(
        `INSERT INTO users (name, username, email, password_hash)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [names.ownerName, data.username, data.email, passwordHash]
      );
      userId = userResult.rows[0].id;

      const ownerMembership = await client.query(
        `INSERT INTO memberships (tenant_id, user_id, role, role_id)
         SELECT $1, $2, 'OWNER', id FROM roles WHERE tenant_id=$1 AND is_owner
         RETURNING id,role_id`,
        [tenantId,userId]
      );
      await client.query(`INSERT INTO membership_roles(tenant_id,membership_id,user_id,role_id)
        VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id,membership_id,role_id) DO NOTHING`,
        [tenantId,ownerMembership.rows[0].id,userId,ownerMembership.rows[0].role_id]);
      await createDefaultLoanProduct(client, tenantId, userId);
      await seedDefaultAccounting(client, tenantId, userId);
      const defaultSchedule = await client.query(
        `INSERT INTO access_schedules (
           tenant_id, name, description, restrictions_enabled,
           access_start_time, access_end_time, access_days,
           allow_holidays, created_by
         )
         VALUES (
           $1, 'Horario predeterminado',
           'Horario general de la empresa.',
           false, '08:00'::time, '18:00'::time,
           ARRAY[1, 2, 3, 4, 5]::smallint[], true, $2
         )
         RETURNING id`,
        [tenantId, userId]
      );
      await client.query(
        `UPDATE organizations
         SET default_access_schedule_id = $2
         WHERE id = $1`,
        [tenantId, defaultSchedule.rows[0].id]
      );
      await recordTenantPolicyVersion(
        client,
        tenantId,
        userId,
        'Políticas seguras iniciales de la nueva empresa.'
      );
      const initialSubscription = await client.query(
        /*
         * La duración sale de `TRIAL_DURATION_DAYS`, no de un literal en el
         * SQL: los límites de la prueba se leen y se prueban en un solo
         * sitio. Los límites de préstamos, clientes, sucursales y usuarios
         * los pone el valor por defecto de la columna (migración 097).
         *
         * El plan es TRIAL, no el más barato de pago. Antes la prueba
         * apuntaba a STARTER y la pantalla la anunciaba como «Emprendedor»,
         * con los cupos de Emprendedor al lado de los de la prueba: la misma
         * tarjeta decía 2 usuarios y 1, 100 préstamos y 5.
         */
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at,billing_authority)
         SELECT $1, id, 'TRIALING', now() + ($2::integer * interval '1 day'),$3
         FROM plans WHERE code = 'TRIAL'
         RETURNING id,created_at,trial_ends_at`,
        [tenantId, TRIAL_DURATION_DAYS,
          config.SUBSCRIPTION_BILLING_AUTHORITY==='ALGOBACK'?'ALGOBACK':'LOCAL_LEGACY']
      );
      if (!initialSubscription.rowCount) {
        throw new Error('No existe un plan TRIAL para crear el trial inicial.');
      }
      await client.query(
        `INSERT INTO subscription_trial_periods
           (tenant_id,subscription_id,starts_at,ends_at,grant_type)
         VALUES ($1,$2,$3,$4,'INITIAL_REGISTRATION')`,
        [
          tenantId,
          initialSubscription.rows[0].id,
          initialSubscription.rows[0].created_at,
          initialSubscription.rows[0].trial_ends_at
        ]
      );
      await audit(
        client,
        tenantId,
        userId,
        'ORGANIZATION_REGISTERED',
        'organization',
        tenantId,
        {
          organizationName: names.organizationName,
          username: data.username,
          customerType: data.customerType,
          documentType: data.documentType
        }
      );
      await scheduleAlgoBackProvisioning(client, { tenantId, userId, data, documentNumber });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    /*
     * Desde aquí la cuenta existe. Un fallo al abrir la sesión ya no puede
     * contestarse como error: el cliente creería que el alta no ocurrió, y el
     * reintento chocaría con «ya registrado». Se dice la verdad —cuenta
     * creada, falta iniciar sesión— y el login, o repetir este mismo alta, la
     * abren.
     */
    let session: Awaited<ReturnType<typeof createSession>> = null;
    try {
      session = await createSession(userId, tenantId, {
        dpopPublicJwk: data.dpopPublicJwk,
        deviceName: data.deviceName,
        clientType: data.clientType
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error desconocido';
      console.error(`Registro ${tenantId} guardado; la sesión inicial falló: ${message}`);
    }
    if (!session) {
      res.status(201).json({
        registered: true,
        code: 'REGISTRATION_COMPLETED_SIGN_IN_REQUIRED',
        message: 'Tu cuenta quedó creada. Inicia sesión para continuar.',
        username: data.username
      });
      return;
    }
    sendSession(res, session, 201);
  } catch (error) {
    next(error);
  }
};
