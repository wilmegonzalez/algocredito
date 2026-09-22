import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import pg, { type PoolClient } from 'pg';
import { postLoans } from '../src/modules/loans/loans.service.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const { Pool } = pg;
const databaseUrl = new URL(connectionString);
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const poolOptions = useLocalSocket
  ? {
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

function requestFor(input: {
  tenantId: string;
  userId: string;
  membershipId: string;
  roleId: string;
  clientId: string;
  productId: string;
  branch: { id: string; code: string; name: string };
  firstPaymentDate: string;
}): Request {
  return {
    body: {
      clientId: input.clientId,
      productId: input.productId,
      principal: 1000,
      annualInterestRate: 12,
      installmentCount: 2,
      frequency: 'MONTHLY',
      firstPaymentDate: input.firstPaymentDate,
      purpose: 'Prueba de límite concurrente'
    },
    auth: {
      userId: input.userId,
      tenantId: input.tenantId,
      membershipId: input.membershipId,
      sessionId: randomUUID(),
      role: 'OWNER',
      roleId: input.roleId,
      roleCode: 'OWNER',
      roleName: 'Propietario',
      permissions: ['*'],
      authVersion: 1,
      requiresPasswordChange: false,
      username: 'integration-owner',
      email: 'integration-owner@example.test',
      sessionDurationMinutes: 240,
      cnf: { jkt: 'postgres-integration' }
    },
    // En producción lo inyecta el middleware de sucursales; al invocar el
    // handler directamente hay que aportarlo, o toda escritura se queda sin
    // sucursal operativa.
    branchContext: {
      mode: 'BRANCH',
      branchId: input.branch.id,
      canViewAll: true,
      allowedBranchIds: [input.branch.id],
      branches: [
        {
          id: input.branch.id,
          code: input.branch.code,
          name: input.branch.name,
          isMain: true,
          isPrimary: true
        }
      ]
    }
  } as unknown as Request;
}

async function invoke(req: Request): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let nextError: unknown;
  const response = {
    status(value: number) {
      status = value;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    }
  } as unknown as Response;
  await postLoans(req, response, (error?: unknown) => {
    nextError = error;
  });
  if (nextError) throw nextError;
  return { status, body };
}

test('PostgreSQL real enforces global identities, tenant client documents and trial concurrency', {
  skip: !enabled
}, async (t) => {
  const pool = new Pool({ ...poolOptions, max: 8 });
  const setup = await pool.connect();
  const suffix = randomUUID().slice(0, 8);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const roleA = randomUUID();
  const roleB = randomUUID();
  const membershipA = randomUUID();
  const membershipB = randomUUID();
  const clientA = randomUUID();

  try {
    await setup.query(
      `INSERT INTO organizations (id, name, slug, currency, timezone)
       VALUES
         ($1, 'Identidad A', $3, 'DOP', 'America/Santo_Domingo'),
         ($2, 'Identidad B', $4, 'DOP', 'America/Santo_Domingo')`,
      [tenantA, tenantB, `identity-a-${suffix}`, `identity-b-${suffix}`]
    );
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES
         ($1, 'Owner A', $3, $5, 'integration-test'),
         ($2, 'Owner B', $4, $6, 'integration-test')`,
      [
        userA,
        userB,
        `identity-a-${suffix}`,
        `identity-b-${suffix}`,
        `identity-a-${suffix}@example.test`,
        `identity-b-${suffix}@example.test`
      ]
    );

    await setTenant(setup, tenantA);
    await setup.query(
      `INSERT INTO roles
        (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
      [roleA, tenantA]
    );
    await setup.query(
      `INSERT INTO memberships (id, tenant_id, user_id, role, role_id)
       VALUES ($1, $2, $3, 'OWNER', $4)`,
      [membershipA, tenantA, userA, roleA]
    );
    await setup.query(
      `INSERT INTO subscriptions (
         tenant_id, plan_id, status, trial_ends_at, trial_loan_limit
       )
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '7 days', 5
       FROM plans WHERE code = 'TRIAL'`,
      [tenantA]
    );
    // Un cliente nace bajo la política vigente de su empresa, igual que en
    // producción: la referencia se resuelve desde la organización.
    await setup.query(
      `INSERT INTO tenant_policy_versions (
         id, tenant_id, version, config, config_hash, change_reason, created_by
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [randomUUID(), tenantA, userA]
    );
    await setup.query(
      `UPDATE organizations SET current_policy_version_id = (
         SELECT id FROM tenant_policy_versions WHERE tenant_id = $1
       ) WHERE id = $1`,
      [tenantA]
    );
    await setup.query(
      `INSERT INTO clients (
         id, tenant_id, document_type, document_number,
         policy_version_id, policy_snapshot,
         first_name, last_name, phone, email,
         created_by, reviewed_by, reviewed_at, approval_status, status
       )
       VALUES (
         $1, $2, 'CEDULA', '001-1234567-8',
         (SELECT current_policy_version_id FROM organizations WHERE id=$2),
         '{}'::jsonb,
         'Ana', 'Prueba', '8095550101', $3,
         $4, $4, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE'
       )`,
      [clientA, tenantA, `cliente-${suffix}@example.test`, userA]
    );

    await setTenant(setup, tenantB);
    await setup.query(
      `INSERT INTO roles
        (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
      [roleB, tenantB]
    );
    await setup.query(
      `INSERT INTO memberships (id, tenant_id, user_id, role, role_id)
       VALUES ($1, $2, $3, 'OWNER', $4)`,
      [membershipB, tenantB, userB, roleB]
    );
    // Un cliente nace bajo la política vigente de su empresa, igual que en
    // producción: la referencia se resuelve desde la organización.
    await setup.query(
      `INSERT INTO tenant_policy_versions (
         id, tenant_id, version, config, config_hash, change_reason, created_by
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [randomUUID(), tenantB, userB]
    );
    await setup.query(
      `UPDATE organizations SET current_policy_version_id = (
         SELECT id FROM tenant_policy_versions WHERE tenant_id = $1
       ) WHERE id = $1`,
      [tenantB]
    );


    await t.test('global email and username indexes normalize case and whitespace', async () => {
      await assert.rejects(
        setup.query(
          `INSERT INTO users (name, username, email, password_hash)
           VALUES ('Duplicado', $1, $2, 'integration-test')`,
          [`other-${suffix}`, ` IDENTITY-A-${suffix}@EXAMPLE.TEST `]
        ),
        (error: unknown) => (
          error as { code?: string; constraint?: string; }
        ).constraint === 'users_normalized_email_key'
      );
      await assert.rejects(
        setup.query(
          `INSERT INTO users (name, username, email, password_hash)
           VALUES ('Duplicado', $1, $2, 'integration-test')`,
          [` IDENTITY-A-${suffix.toUpperCase()} `, `other-${suffix}@example.test`]
        ),
        // `users_username_format_024` exige minúsculas, así que se dispara
        // antes que la comprobación de normalización: PostgreSQL evalúa los
        // CHECK por orden alfabético y el de formato es el más estricto.
        (error: unknown) => (
          error as { code?: string; constraint?: string; }
        ).code === '23514'
          && (error as { constraint?: string; }).constraint
            === 'users_username_format_024'
      );
      await assert.rejects(
        setup.query(
          `INSERT INTO users (name, username, email, password_hash)
           VALUES ('Duplicado', $1, $2, 'integration-test')`,
          [`identity-a-${suffix}`, `other-2-${suffix}@example.test`]
        ),
        (error: unknown) => (
          error as { constraint?: string; }
        ).constraint === 'users_normalized_username_key'
      );
      await assert.rejects(
        setup.query(
          `INSERT INTO users (name, username, email, password_hash)
           VALUES ('Reservado', 'admin', $1, 'integration-test')`,
          [`reserved-${suffix}@example.test`]
        ),
        (error: unknown) => (
          error as { constraint?: string; }
        ).constraint === 'users_username_reserved_095'
      );
    });

    await t.test('concurrent global email creation succeeds exactly once', async () => {
      const email = `race-${suffix}@example.test`;
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        const attempts = await Promise.allSettled([
          first.query(
            `INSERT INTO users (name, username, email, password_hash)
             VALUES ('Race A', $1, $2, 'integration-test')`,
            [`race-a-${suffix}`, ` ${email.toUpperCase()} `]
          ),
          second.query(
            `INSERT INTO users (name, username, email, password_hash)
             VALUES ('Race B', $1, $2, 'integration-test')`,
            [`race-b-${suffix}`, email]
          )
        ]);
        assert.equal(attempts.filter((item) => item.status === 'fulfilled').length, 1);
        assert.equal(attempts.filter((item) => item.status === 'rejected').length, 1);
      } finally {
        first.release();
        second.release();
      }
    });

    await t.test('client duplicates are tenant scoped and passport country aware', async () => {
      await setTenant(setup, tenantA);
      await assert.rejects(
        setup.query(
          `INSERT INTO clients (
             tenant_id, document_type, document_number,
             first_name, last_name, phone, email, created_by,
             policy_version_id, policy_snapshot
           )
           VALUES ($1, 'CEDULA', '00112345678', 'Otra', 'Persona',
                   '8095550102', $2, $3,
                   (SELECT current_policy_version_id
                    FROM organizations WHERE id=$1),
                   '{}'::jsonb)`,
          [tenantA, ` CLIENTE-${suffix}@EXAMPLE.TEST `, userA]
        ),
        (error: unknown) => (error as { code?: string }).code === '23505'
      );

      await setup.query(
        `INSERT INTO clients (
           tenant_id, document_type, document_number, issuing_country,
           first_name, last_name, phone, created_by,
           policy_version_id, policy_snapshot
         )
         VALUES
           ($1, 'PASSPORT', 'AB-123 456', 'DO', 'Pasaporte', 'DO', '8095550103', $2,
            (SELECT current_policy_version_id FROM organizations WHERE id=$1),
            '{}'::jsonb),
           ($1, 'PASSPORT', 'AB123456', 'US', 'Pasaporte', 'US', '8095550104', $2,
            (SELECT current_policy_version_id FROM organizations WHERE id=$1),
            '{}'::jsonb)`,
        [tenantA, userA]
      );
      await assert.rejects(
        setup.query(
          `INSERT INTO clients (
             tenant_id, document_type, document_number, issuing_country,
             first_name, last_name, phone, created_by,
             policy_version_id, policy_snapshot
           )
           VALUES ($1, 'PASSPORT', 'ab 123-456', 'DO',
                   'Pasaporte', 'Duplicado', '8095550105', $2,
                   (SELECT current_policy_version_id
                    FROM organizations WHERE id=$1),
                   '{}'::jsonb)`,
          [tenantA, userA]
        ),
        (error: unknown) => (
          error as { constraint?: string; }
        ).constraint === 'clients_tenant_passport_key'
      );

      await setTenant(setup, tenantB);
      await setup.query(
        `INSERT INTO clients (
           tenant_id, document_type, document_number,
           first_name, last_name, phone, email, created_by,
           policy_version_id, policy_snapshot
         )
         VALUES ($1, 'CEDULA', '00112345678', 'Misma', 'Persona',
                 '8095550106', $2, $3,
                 (SELECT current_policy_version_id
                  FROM organizations WHERE id=$1),
                 '{}'::jsonb)`,
        [tenantB, `cliente-${suffix}@example.test`, userB]
      );
    });

    await t.test('dos préstamos aún no activos no consumen el cupo de cartera viva', async () => {
      await setTenant(setup, tenantA);
      const values: unknown[] = [];
      const rows: string[] = [];
      for (let index = 0; index < 4; index += 1) {
        const offset = index * 5;
        rows.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5})`);
        values.push(
          randomUUID(),
          tenantA,
          randomUUID(),
          `HIST-${suffix}-${index + 1}`,
          userA
        );
      }
      await setup.query(
        `INSERT INTO trial_loan_usage (
           id, tenant_id, loan_id, loan_number, created_by
         ) VALUES ${rows.join(',')}`,
        values
      );
      const operational = await setup.query(
        `SELECT (
           (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date
           + interval '1 month'
         )::date::text AS first_payment_date`
      );
      // Un préstamo nace siempre de un producto, y toda escritura necesita
      // una sucursal operativa: la principal la siembra un disparador al
      // crear la empresa.
      const productId = randomUUID();
      await setup.query(
        `INSERT INTO loan_products
          (id, tenant_id, name, minimum_amount, maximum_amount,
           annual_interest_rate, calculation_method,
           minimum_installments, maximum_installments, allowed_frequencies,
           created_by, updated_by)
         VALUES (
           $1, $2, 'Producto de prueba', 100, 1000000,
           12, 'FLAT_INTEREST', 1, 60, ARRAY['MONTHLY']::text[], $3, $3
         )`,
        [productId, tenantA, userA]
      );
      const branch = await setup.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM branches
         WHERE tenant_id = $1 AND is_main = true`,
        [tenantA]
      );
      const input = {
        tenantId: tenantA,
        userId: userA,
        membershipId: membershipA,
        roleId: roleA,
        clientId: clientA,
        productId,
        branch: branch.rows[0]!,
        firstPaymentDate: operational.rows[0].first_payment_date
      };
      const attempts = await Promise.all([
        invoke(requestFor(input)),
        invoke(requestFor(input))
      ]);
      // El alta crea expedientes pendientes, no préstamos activos. El cupo
      // vigente es de cartera viva; ambos pueden prepararse sin consumirlo.
      assert.equal(attempts.filter((item) => item.status === 201).length, 2);
      await setTenant(setup, tenantA);
      const usage = await setup.query(
        'SELECT COUNT(*)::int AS count FROM trial_loan_usage WHERE tenant_id = $1',
        [tenantA]
      );
      assert.equal(usage.rows[0].count, 6);
      const loan = await setup.query(
        `UPDATE loans SET status = 'CANCELED'
         WHERE tenant_id = $1
         RETURNING id`,
        [tenantA]
      );
      assert.ok(loan.rowCount);
      const afterCancellation = await invoke(requestFor(input));
      assert.equal(afterCancellation.status, 201);
      const finalUsage = await setup.query(
        'SELECT COUNT(*)::int AS count FROM trial_loan_usage WHERE tenant_id = $1',
        [tenantA]
      );
      assert.equal(finalUsage.rows[0].count, 7);
    });
  } finally {
    for (const tenantId of [tenantA, tenantB]) {
      try {
        await setTenant(setup, tenantId);
        await setup.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
        await setup.query('DELETE FROM trial_loan_usage WHERE tenant_id = $1', [tenantId]);
        await setup.query(
          `DELETE FROM installments
           WHERE tenant_id = $1`,
          [tenantId]
        );
        await setup.query('DELETE FROM loans WHERE tenant_id = $1', [tenantId]);
        await setup.query('DELETE FROM clients WHERE tenant_id = $1', [tenantId]);
        await setup.query('DELETE FROM subscriptions WHERE tenant_id = $1', [tenantId]);
        await setup.query('DELETE FROM memberships WHERE tenant_id = $1', [tenantId]);
        await setup.query('DELETE FROM roles WHERE tenant_id = $1', [tenantId]);
        await setup.query('DELETE FROM organizations WHERE id = $1', [tenantId]);
      } catch {
        // La base de pruebas puede conservar el fixture para diagnóstico.
      }
    }
    await setup.query(
      `DELETE FROM users
       WHERE email ILIKE $1
          OR username ILIKE $2`,
      [`%${suffix}%`, `%${suffix}%`]
    ).catch(() => undefined);
    setup.release();
    await pool.end();
  }
});
