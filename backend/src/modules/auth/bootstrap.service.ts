import bcrypt from 'bcryptjs';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { config } from '../../core/config/environment.js';
import { createDefaultTenantRoles } from '../../core/security/permissions.js';
import { createDefaultLoanProduct } from '../../core/tenancy/default-loan-product.js';
import { seedDefaultAccounting } from '../accounting/accounting.repository.js';
import {
  recordTenantPolicyVersion
} from '../../core/policies/tenant-policy.service.js';
import { audit } from '../../shared/utils.js';
import {
  normalizedEmailSchema,
  usernameSchema
} from '../../shared/identity.js';
import { authRepository as repository } from './auth.repository.js';
import {
  clientTypeSchema,
  createSession,
  deviceNameSchema,
  passwordSchema,
  publicJwkSchema,
  requireInitialDpop,
  sendSession
} from './auth-flow.service.js';

export const bootstrapSchema = z.object({
  name: z.string().trim().min(2).max(140),
  username: usernameSchema,
  email: normalizedEmailSchema,
  password: passwordSchema,
  setupToken: z.string().min(32).max(512),
  dpopPublicJwk: publicJwkSchema,
  deviceName: deviceNameSchema,
  clientType: clientTypeSchema
}).strict();

function setupTokenMatches(candidate: string): boolean {
  const expected = createHash('sha256')
    .update(config.ON_PREMISES_SETUP_TOKEN ?? '')
    .digest();
  const received = createHash('sha256').update(candidate).digest();
  return timingSafeEqual(expected, received);
}

export const postBootstrap: RequestHandler = async (req, res, next) => {
  try {
    if (config.DEPLOYMENT.deploymentMode !== 'ON_PREMISES') {
      res.status(404).json({
        code: 'LOCAL_SETUP_UNAVAILABLE',
        message: 'La configuración inicial local no está disponible.'
      });
      return;
    }

    const data = bootstrapSchema.parse(req.body);
    requireInitialDpop(req, data.dpopPublicJwk);
    if (!setupTokenMatches(data.setupToken)) {
      res.status(401).json({
        code: 'LOCAL_SETUP_TOKEN_INVALID',
        message: 'No fue posible validar la configuración inicial.'
      });
      return;
    }

    const tenantId = config.DEPLOYMENT.singleTenantId!;
    const client = await repository.connect();
    let userId = '';
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        ['algocredito:on-premises:bootstrap']
      );
      await client.query(
        `INSERT INTO organizations (id, name, slug)
         VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        [
          tenantId,
          config.SINGLE_TENANT_NAME!,
          `local-${tenantId.replaceAll('-', '')}`
        ]
      );
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);

      const owner = await client.query(
        `SELECT 1
         FROM memberships m
         JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = $1
           AND m.is_active = true
           AND u.is_active = true
           AND membership_is_owner_237(m.tenant_id,m.id)
         FOR UPDATE OF m`,
        [tenantId]
      );
      if (owner.rowCount) {
        await client.query('ROLLBACK');
        res.status(409).json({
          code: 'LOCAL_SETUP_ALREADY_COMPLETED',
          message: 'La configuración inicial ya fue completada.'
        });
        return;
      }

      const existing = await client.query(
        `SELECT
           EXISTS (
             SELECT 1 FROM users WHERE lower(btrim(email)) = $1
           ) AS "emailExists",
           EXISTS (
             SELECT 1 FROM users WHERE lower(btrim(username)) = $2
           ) AS "usernameExists"`,
        [data.email, data.username]
      );
      if (existing.rows[0].emailExists || existing.rows[0].usernameExists) {
        await client.query('ROLLBACK');
        res.status(409).json({
          code: existing.rows[0].emailExists
            ? 'EMAIL_ALREADY_REGISTERED'
            : 'USERNAME_ALREADY_REGISTERED',
          message: existing.rows[0].emailExists
            ? 'Este correo electrónico ya está registrado.'
            : 'Este nombre de usuario ya está registrado.'
        });
        return;
      }

      await createDefaultTenantRoles(client, tenantId);
      const passwordHash = await bcrypt.hash(data.password, 12);
      const user = await client.query(
        `INSERT INTO users (name, username, email, password_hash)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [data.name, data.username, data.email, passwordHash]
      );
      userId = user.rows[0].id;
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
        'Políticas predeterminadas de la instalación local.'
      );
      await audit(
        client,
        tenantId,
        userId,
        'ON_PREMISES_INITIALIZED',
        'organization',
        tenantId,
        {
          deploymentMode: 'ON_PREMISES',
          username: data.username
        }
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const session = await createSession(userId, tenantId, {
      dpopPublicJwk: data.dpopPublicJwk,
      deviceName: data.deviceName,
      clientType: data.clientType
    });
    if (!session) throw new Error('No fue posible crear la sesión inicial.');
    sendSession(res, session, 201);
  } catch (error) {
    next(error);
  }
};
