import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as audits from '../src/modules/cash/cash-audits.repository.js';
import * as vaults from '../src/modules/cash/cash-vault.repository.js';
import * as differences from '../src/modules/cash/cash-differences.repository.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

const TEST_OPERATIONAL_DATE = '2026-08-01';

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

async function context(
  client: PoolClient,
  tenantId: string,
  options: { all?: boolean; branchIds?: string[] } = {}
) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', $2, false),
            set_config('app.branch_ids', $3, false)`,
    [
      tenantId,
      options.all ? 'true' : 'false',
      (options.branchIds ?? []).join(',')
    ]
  );
}

test('PostgreSQL: arqueos sorpresa con bloqueo, conteo inmutable y diferencias enrutadas', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 61);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const supervisorA = randomUUID();
    const cashierA = randomUUID();
    const ownerRoleA = randomUUID();
    const staffRoleA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Arqueos A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `audits-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Owner Arqueo',$2,$3,'integration-test'),
              ($4,'Supervisor Arqueo',$5,$6,'integration-test'),
              ($7,'Cajero Arqueo',$8,$9,'integration-test')`,
      [
        ownerA, `arq-owner-${suffix}`, `arq-owner-${suffix}@example.test`,
        supervisorA, `arq-sup-${suffix}`, `arq-sup-${suffix}@example.test`,
        cashierA, `arq-cashier-${suffix}`, `arq-cashier-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
              ($3,$2,'STAFF','Personal',ARRAY['cash.view']::text[],false,false)`,
      [ownerRoleA, tenantA, staffRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id,operational_type)
       VALUES ($1,$2,'OWNER',$3,'GENERAL'),
              ($1,$4,'CUSTOM',$5,'GENERAL'),
              ($1,$6,'CUSTOM',$5,'CASHIER')`,
      [tenantA, ownerA, ownerRoleA, supervisorA, staffRoleA, cashierA]
    );

    const branchResult = await client.query(
      `SELECT id, currency FROM branches WHERE tenant_id=$1 AND is_main=true`,
      [tenantA]
    );
    const mainA = branchResult.rows[0].id as string;
    const currency = branchResult.rows[0].currency as string;
    const registerResult = await client.query(
      `SELECT id FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantA, mainA]
    );
    const registerMain = registerResult.rows[0].id as string;
    const denominationResult = await client.query(
      `SELECT id FROM currency_denominations WHERE currency=$1 AND face_value=1000.00`,
      [currency]
    );
    const den1000 = denominationResult.rows[0].id as string;
    const vaultMain = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: mainA, currency, actorId: ownerA
    });

    // --- 1. Antes del arqueo no hay bloqueo -------------------------------
    assert.equal(
      await audits.lockActive(client, {
        tenantId: tenantA, cashRegisterId: registerMain
      }),
      false,
      'Sin arqueo en curso, la caja opera con normalidad.'
    );

    // --- 2. Un supervisor no puede arquearse a sí mismo -------------------
    await client.query('SAVEPOINT self_audit');
    await assert.rejects(
      audits.createAudit(client, {
        tenantId: tenantA, auditCode: `ARQ-SELF-${suffix.toUpperCase()}`,
        auditType: 'CASHIER', branchId: mainA, vaultId: null,
        cashRegisterId: registerMain, cashSessionId: null,
        custodianUserId: supervisorA, currency,
        operationalDate: TEST_OPERATIONAL_DATE,
        actorId: supervisorA, idempotencyKey: randomUUID()
      }),
      (cause: any) => cause.code === '23514'
        && String(cause.constraint) === 'cash_audits_separation_of_duties_061'
    );
    await client.query('ROLLBACK TO SAVEPOINT self_audit');

    // --- 3. El arqueo abre con hora del backend y bloqueo activo ---------
    const before = new Date();
    const auditRow = await audits.createAudit(client, {
      tenantId: tenantA, auditCode: `ARQ-CAJA-${suffix.toUpperCase()}`,
      auditType: 'CASHIER', branchId: mainA, vaultId: null,
      cashRegisterId: registerMain, cashSessionId: null,
      custodianUserId: cashierA, currency,
      operationalDate: TEST_OPERATIONAL_DATE,
      actorId: supervisorA, idempotencyKey: randomUUID()
    });
    assert.equal(auditRow.status, 'OPEN');
    assert.equal(auditRow.operationsLocked, true);
    assert.ok(
      new Date(auditRow.startedAt).getTime() >= before.getTime() - 5000,
      'La hora de inicio la fija el backend, no el cliente.'
    );

    // El bloqueo alcanza a la caja y al custodio.
    assert.equal(
      await audits.lockActive(client, {
        tenantId: tenantA, cashRegisterId: registerMain
      }),
      true,
      'Con el arqueo en curso, la caja queda bloqueada.'
    );
    assert.equal(
      await audits.lockActive(client, {
        tenantId: tenantA, custodianUserId: cashierA
      }),
      true,
      'El custodio también queda bloqueado mientras se cuenta.'
    );

    // --- 4. Un solo arqueo abierto por objetivo --------------------------
    await client.query('SAVEPOINT double_audit');
    await assert.rejects(
      audits.createAudit(client, {
        tenantId: tenantA, auditCode: `ARQ-DUP-${suffix.toUpperCase()}`,
        auditType: 'CASHIER', branchId: mainA, vaultId: null,
        cashRegisterId: registerMain, cashSessionId: null,
        custodianUserId: cashierA, currency,
        operationalDate: TEST_OPERATIONAL_DATE,
        actorId: ownerA, idempotencyKey: randomUUID()
      }),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT double_audit');

    // Idempotencia: la misma clave del mismo supervisor no duplica el arqueo.
    const idempotencyKey = randomUUID();
    await audits.createAudit(client, {
      tenantId: tenantA, auditCode: `ARQ-BOV-${suffix.toUpperCase()}`,
      auditType: 'VAULT', branchId: mainA, vaultId: vaultMain.id,
      cashRegisterId: null, cashSessionId: null, custodianUserId: null,
      currency, operationalDate: TEST_OPERATIONAL_DATE,
      actorId: supervisorA, idempotencyKey
    });
    await client.query('SAVEPOINT idempotency');
    await assert.rejects(
      audits.createAudit(client, {
        tenantId: tenantA, auditCode: `ARQ-BOV2-${suffix.toUpperCase()}`,
        auditType: 'VAULT', branchId: mainA, vaultId: vaultMain.id,
        cashRegisterId: null, cashSessionId: null, custodianUserId: null,
        currency, operationalDate: TEST_OPERATIONAL_DATE,
        actorId: supervisorA, idempotencyKey
      }),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT idempotency');

    // --- 5. Declaración del conteo con diferencia ------------------------
    await audits.insertLines(client, {
      tenantId: tenantA, auditId: auditRow.id, currency,
      lines: [{ denominationId: den1000, expectedQuantity: 10, declaredQuantity: 8 }]
    });
    const declared = await audits.declareCount(client, {
      tenantId: tenantA, auditId: auditRow.id, actorId: supervisorA,
      expectedAmount: '10000.00', declaredAmount: '8000.00',
      differenceAmount: '-2000.00',
      observations: 'Faltan dos billetes de 1000 en el conteo físico.',
      evidenceUrls: []
    });
    assert.equal(declared.status, 'DECLARED');
    assert.equal(declared.differenceAmount, '-2000.00');

    const lines = await audits.lines(client, tenantA, auditRow.id);
    assert.equal(lines[0].expectedQuantity, 10);
    assert.equal(lines[0].declaredQuantity, 8);
    assert.equal(lines[0].differenceQuantity, -2);

    // --- 6. El conteo declarado no se edita para hacerlo cuadrar --------
    await client.query('SAVEPOINT tamper_amount');
    await assert.rejects(
      client.query(
        `UPDATE cash_audits SET declared_amount = 10000.00
         WHERE tenant_id = $1 AND id = $2`,
        [tenantA, auditRow.id]
      ),
      (cause: any) => cause.message.includes('CASH_AUDIT_COUNT_IMMUTABLE')
    );
    await client.query('ROLLBACK TO SAVEPOINT tamper_amount');

    await client.query('SAVEPOINT tamper_lines');
    await assert.rejects(
      client.query(
        `UPDATE cash_audit_denomination_lines SET declared_quantity = 10
         WHERE tenant_id = $1 AND audit_id = $2`,
        [tenantA, auditRow.id]
      ),
      (cause: any) => cause.message.includes('CASH_AUDIT_LINES_IMMUTABLE')
    );
    await client.query('ROLLBACK TO SAVEPOINT tamper_lines');

    await client.query('SAVEPOINT delete_lines');
    await assert.rejects(
      client.query(
        `DELETE FROM cash_audit_denomination_lines
         WHERE tenant_id = $1 AND audit_id = $2`,
        [tenantA, auditRow.id]
      ),
      (cause: any) => cause.message.includes('CASH_AUDIT_LINES_IMMUTABLE')
    );
    await client.query('ROLLBACK TO SAVEPOINT delete_lines');

    // --- 7. Firma de los participantes ----------------------------------
    await audits.addParticipant(client, {
      tenantId: tenantA, auditId: auditRow.id, userId: supervisorA,
      participantRole: 'SUPERVISOR'
    });
    await audits.addParticipant(client, {
      tenantId: tenantA, auditId: auditRow.id, userId: cashierA,
      participantRole: 'CUSTODIAN'
    });
    const signed = await audits.acceptParticipation(client, {
      tenantId: tenantA, auditId: auditRow.id, userId: cashierA,
      note: 'Acepto el resultado del conteo.'
    });
    assert.ok(signed.acceptedAt, 'La aceptación del custodio queda firmada.');
    assert.equal(
      await audits.acceptParticipation(client, {
        tenantId: tenantA, auditId: auditRow.id, userId: cashierA, note: null
      }),
      undefined,
      'La firma se registra una sola vez.'
    );

    // --- 8. Un arqueo con diferencia no se cierra como aprobado ---------
    await client.query('SAVEPOINT approve_with_difference');
    await assert.rejects(
      client.query(
        `UPDATE cash_audits
         SET status='RESOLVED', result='APPROVED', resolved_by=$3,
             resolved_at=CURRENT_TIMESTAMP
         WHERE tenant_id=$1 AND id=$2`,
        [tenantA, auditRow.id, supervisorA]
      ),
      (cause: any) => cause.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT approve_with_difference');

    // --- 9. La diferencia va al flujo de sobrantes y faltantes -----------
    const difference = await differences.openDifference(client, {
      tenantId: tenantA, branchId: mainA, origin: 'SURPRISE_AUDIT',
      vaultId: null, cashRegisterId: registerMain, cashSessionId: null,
      closureId: null, closureLineId: null, auditId: auditRow.id,
      transferId: null, currency, method: 'CASH',
      differenceType: 'SHORTAGE', amount: '2000.00',
      expectedAmount: '10000.00', declaredAmount: '8000.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      explanation: 'Faltante detectado en arqueo sorpresa',
      evidenceUrls: [], responsibleUserId: cashierA,
      withinTolerance: false, tolerancePolicyId: null,
      requiresAdditionalApproval: false, accountingAccountCode: null
    });
    assert.equal(difference.differenceType, 'SHORTAGE');
    assert.equal(difference.status, 'PENDING_EXPLANATION');

    const resolved = await audits.resolveAudit(client, {
      tenantId: tenantA, auditId: auditRow.id, actorId: supervisorA,
      result: 'OBSERVED',
      resolutionNotes: 'Faltante enviado al flujo de diferencias para su resolución.',
      differenceId: difference.id
    });
    assert.equal(resolved.status, 'RESOLVED');
    assert.equal(resolved.result, 'OBSERVED');
    assert.equal(resolved.differenceId, difference.id);

    // --- 10. Resuelto el arqueo, el bloqueo se libera --------------------
    assert.equal(resolved.operationsLocked, false);
    assert.equal(
      await audits.lockActive(client, {
        tenantId: tenantA, cashRegisterId: registerMain
      }),
      false,
      'Cerrado el arqueo, la caja vuelve a operar.'
    );

    // --- 11. Un arqueo resuelto ya no cambia de estado -------------------
    await client.query('SAVEPOINT reopen_audit');
    await assert.rejects(
      client.query(
        `UPDATE cash_audits SET status='OPEN' WHERE tenant_id=$1 AND id=$2`,
        [tenantA, auditRow.id]
      ),
      (cause: any) => cause.message.includes('CASH_AUDIT_ALREADY_CLOSED')
    );
    await client.query('ROLLBACK TO SAVEPOINT reopen_audit');

    // Cada origen exige su referencia: un arqueo sin arqueo no es rastreable.
    await client.query('SAVEPOINT ambiguous_origin');
    await assert.rejects(
      client.query(
        `INSERT INTO cash_reconciliation_differences (
           tenant_id, branch_id, origin, currency, operational_date, method,
           difference_type, amount, explanation, responsible_user_id, status
         ) VALUES ($1,$2,'SURPRISE_AUDIT',$4,$5::date,'CASH','SHORTAGE',100.00,
                   'Sin arqueo de origen',$3,'PENDING_EXPLANATION')`,
        [tenantA, mainA, cashierA, currency, TEST_OPERATIONAL_DATE]
      ),
      // La 118 reescribe la regla con la misma exigencia y una rama más
      // (entregas rechazadas); el nombre sigue a la migración vigente.
      (cause: any) => cause.code === '23514'
        && /^cash_reconciliation_origin_valid_\d{3}$/.test(String(cause.constraint))
    );
    await client.query('ROLLBACK TO SAVEPOINT ambiguous_origin');

    // --- 12. Aislamiento por tenant --------------------------------------
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Arqueos B',$2,'DOP','America/Santo_Domingo')`,
      [tenantB, `audits-b-${suffix}`]
    );
    await context(client, tenantB, { all: true });
    const crossTenant = await client.query(
      'SELECT id FROM cash_audits WHERE id = $1', [auditRow.id]
    );
    assert.equal(crossTenant.rowCount, 0, 'RLS oculta los arqueos de otra empresa.');
    assert.equal(
      await audits.lockActive(client, {
        tenantId: tenantB, cashRegisterId: registerMain
      }),
      false,
      'El bloqueo de una empresa nunca alcanza a otra.'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
