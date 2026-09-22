import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cash from '../src/modules/cash/cash.repository.js';
import * as vault from '../src/modules/cash/cash-vault.repository.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

/**
 * Un hecho económico registrado no se reescribe ni desaparece.
 *
 * El saldo de una bóveda es la suma de sus movimientos y el esperado de una
 * caja es la suma de los suyos, así que un UPDATE sobre el importe de una
 * fila ya escrita cambia el saldo sin dejar rastro, y un DELETE lo cambia sin
 * dejar ni la fila. Que la aplicación no lo haga nunca no es lo mismo que no
 * poder hacerse: basta una consulta suelta, una herramienta de soporte o un
 * script de mantenimiento.
 *
 * La corrección legítima existe y es otra: reversar y registrar el movimiento
 * correcto, que deja las dos filas y el vínculo entre ellas.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const databaseUrl = new URL(connectionString);
const { Pool } = pg;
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

/** Ejecuta algo que debe fallar y deja la transacción utilizable después. */
async function rechazado(
  client: PoolClient,
  etiqueta: string,
  sql: string,
  valores: unknown[]
): Promise<string> {
  await client.query(`SAVEPOINT ${etiqueta}`);
  try {
    await client.query(sql, valores);
    await client.query(`ROLLBACK TO SAVEPOINT ${etiqueta}`);
    return '';
  } catch (causa: any) {
    await client.query(`ROLLBACK TO SAVEPOINT ${etiqueta}`);
    return String(causa.message ?? '');
  }
}

test('PostgreSQL: el libro de efectivo no admite reescritura ni borrado', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 113);

    const suffix = randomUUID().slice(0, 8);
    const tenantId = randomUUID();
    const owner = randomUUID();
    const ownerRole = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Inmutable',$2,'DOP','America/Santo_Domingo')`,
      [tenantId, `immutable-${suffix}`]
    );
    await client.query(
      `SELECT set_config('app.tenant_id', $1, false),
              set_config('app.branch_scope_enabled', 'true', false),
              set_config('app.branch_all', 'true', false),
              set_config('app.branch_ids', '', false)`,
      [tenantId]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Propietario',$2,$3,'integration-test')`,
      [owner, `immutable-owner-${suffix}`, `immutable-owner-${suffix}@example.test`]
    );
    await client.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [ownerRole, tenantId]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3)`,
      [tenantId, owner, ownerRole]
    );

    const branchResult = await client.query(
      'SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true', [tenantId]
    );
    const branchId = branchResult.rows[0].id as string;
    const registerResult = await client.query(
      `SELECT id, currency FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantId, branchId]
    );
    const registerId = registerResult.rows[0].id as string;
    const currency = registerResult.rows[0].currency as string;

    // --- Movimiento de bóveda ----------------------------------------------
    const catalogo = await client.query(
      `SELECT id FROM currency_denominations
        WHERE currency = $1 AND face_value = 2000.00`,
      [currency]
    );
    const den2000 = catalogo.rows[0].id as string;
    const branchVault = await vault.ensureVault(client, {
      tenantId, branchId, currency, actorId: owner
    });
    const vaultMovement = await vault.createVaultMovement(client, {
      tenantId, branchId, vaultId: branchVault.id, currency,
      movementType: 'FUND_IN', direction: 'INFLOW', amount: '500000.00',
      operationalDate: '2026-09-01', reason: 'Fondeo de prueba',
      sourceType: 'VAULT_FUNDING',
      lines: [{ denominationId: den2000, quantity: 250 }],
      actorId: owner, idempotencyKey: randomUUID()
    });
    assert.equal(
      await vault.vaultBalance(client, tenantId, branchVault.id), '500000.00'
    );

    assert.match(
      await rechazado(client, 'sp_vault_amount',
        'UPDATE cash_vault_movements SET amount = $2 WHERE id = $1',
        [vaultMovement.id, '999999.00']),
      /CASH_VAULT_MOVEMENT_IMMUTABLE/,
      'Cambiar el importe reescribiría el saldo de la bóveda sin rastro.'
    );
    assert.match(
      await rechazado(client, 'sp_vault_direction',
        "UPDATE cash_vault_movements SET direction = 'OUTFLOW' WHERE id = $1",
        [vaultMovement.id]),
      /CASH_VAULT_MOVEMENT_IMMUTABLE/
    );
    assert.match(
      await rechazado(client, 'sp_vault_delete',
        'DELETE FROM cash_vault_movements WHERE id = $1', [vaultMovement.id]),
      /CASH_VAULT_MOVEMENT_CANNOT_BE_DELETED/
    );
    // El reverso sí: es la corrección prevista, y deja la fila.
    await client.query(
      `UPDATE cash_vault_movements
       SET status='REVERSED', reversed_at=CURRENT_TIMESTAMP, reversed_by=$2,
           reversal_reason='Reverso legítimo de prueba'
       WHERE id=$1`,
      [vaultMovement.id, owner]
    );
    assert.equal(
      await vault.vaultBalance(client, tenantId, branchVault.id), '0',
      'Reversado, el movimiento deja de contar sin haberse borrado.'
    );
    assert.match(
      await rechazado(client, 'sp_vault_unrevert',
        "UPDATE cash_vault_movements SET status='POSTED' WHERE id = $1",
        [vaultMovement.id]),
      /CASH_VAULT_MOVEMENT_INVALID_TRANSITION/,
      'Un reverso no se deshace volviendo la fila a POSTED.'
    );

    // --- Movimiento de caja -------------------------------------------------
    const session = await cash.openSession(client, {
      tenantId, branchId, registerId, actorId: owner,
      responsibleUserId: owner, currency, operationalDate: '2026-09-01',
      openingAmount: 1000, idempotencyKey: randomUUID(),
      sessionCode: `CAJ-IMM-${suffix.toUpperCase()}`
    });
    const movement = await cash.createMovement(client, {
      tenantId, branchId, sessionId: session.id,
      movementType: 'AUTHORIZED_EXPENSE', direction: 'OUTFLOW',
      category: 'Gasto de prueba', amount: 250, currency,
      operationalDate: '2026-09-01', reason: 'Movimiento de prueba',
      evidenceUrls: [], actorId: owner, idempotencyKey: randomUUID(),
      sequenceCode: null
    });

    assert.match(
      await rechazado(client, 'sp_cash_amount',
        'UPDATE cash_movements SET amount = $2 WHERE id = $1',
        [movement.id, '900.00']),
      /CASH_MOVEMENT_IMMUTABLE/
    );
    assert.match(
      await rechazado(client, 'sp_cash_delete',
        'DELETE FROM cash_movements WHERE id = $1', [movement.id]),
      /CASH_MOVEMENT_CANNOT_BE_DELETED/
    );
    const summary = await cash.sessionSummary(client, tenantId, session.id);
    assert.equal(
      summary.find((line: any) => line.code === 'CASH').expectedAmount,
      '750.00',
      'El esperado sigue siendo apertura menos el gasto, sin haber tocado nada.'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
