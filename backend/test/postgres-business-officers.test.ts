import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as officers from '../src/modules/business-officers/business-officers.repository.js';
import { synchronizeForOperationalFunctionChange } from '../src/modules/business-officers/business-officers.service.js';
import * as functions from '../src/modules/users/operational-functions.repository.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

/**
 * Oficial de negocios contra PostgreSQL real.
 *
 * Lo que se comprueba aquí es exactamente lo que estaba mal: la elegibilidad
 * para recibir cartera salía del rol o del permiso. Ahora sale de la función
 * operativa, y estas pruebas fallan si alguien vuelve a mezclarlas.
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

type Scenario = {
  tenantId: string;
  otherTenantId: string;
  ownerId: string;
  /** Perfil de Oficial de negocios, rol sin nada que ver con cobranza. */
  officerId: string;
  /** Rol Cobrador con `portfolio.assigned`, pero sin perfil operativo. */
  collectorWithoutProfileId: string;
  /** Perfil retirado: sigue en el historial, ya no es elegible. */
  inactiveOfficerId: string;
  /** Perfil activo, pero solo autorizado en la sucursal norte. */
  northOfficerId: string;
  /** Perfil activo autorizado en las dos sucursales. */
  multiBranchOfficerId: string;
  generalId: string;
  mainBranchId: string;
  northBranchId: string;
  policyId: string;
  productId: string;
};

async function seed(client: PoolClient): Promise<Scenario> {
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const ownerId = randomUUID();
  const officerId = randomUUID();
  const collectorWithoutProfileId = randomUUID();
  const inactiveOfficerId = randomUUID();
  const northOfficerId = randomUUID();
  const multiBranchOfficerId = randomUUID();
  const generalId = randomUUID();
  const otherOwnerId = randomUUID();
  const ownerRoleId = randomUUID();
  const collectorRoleId = randomUUID();
  const auditorRoleId = randomUUID();
  const policyId = randomUUID();
  const productId = randomUUID();
  const otherOwnerRoleId = randomUUID();

  await client.query(
    `INSERT INTO organizations (id,name,slug,currency,timezone)
     VALUES ($1,'Oficiales A',$2,'DOP','America/Santo_Domingo'),
            ($3,'Oficiales B',$4,'DOP','America/Santo_Domingo')`,
    [tenantId, `officers-a-${suffix}`, otherTenantId, `officers-b-${suffix}`]
  );
  await context(client, tenantId, { all: true });

  await client.query(
    `INSERT INTO users (id,name,username,email,password_hash) VALUES
     ($1,'Propietario',$2,$3,'integration-test'),
     ($4,'Oficial de negocios',$5,$6,'integration-test'),
     ($7,'Cobrador sin perfil',$8,$9,'integration-test'),
     ($10,'Oficial retirado',$11,$12,'integration-test'),
     ($13,'Oficial del norte',$14,$15,'integration-test'),
     ($16,'Oficial multisucursal',$17,$18,'integration-test'),
     ($19,'Usuario general',$20,$21,'integration-test'),
     ($22,'Propietario B',$23,$24,'integration-test')`,
    [
      ownerId, `bo-owner-${suffix}`, `bo-owner-${suffix}@example.test`,
      officerId, `bo-officer-${suffix}`, `bo-officer-${suffix}@example.test`,
      collectorWithoutProfileId, `bo-collector-${suffix}`, `bo-collector-${suffix}@example.test`,
      inactiveOfficerId, `bo-inactive-${suffix}`, `bo-inactive-${suffix}@example.test`,
      northOfficerId, `bo-north-${suffix}`, `bo-north-${suffix}@example.test`,
      multiBranchOfficerId, `bo-multi-${suffix}`, `bo-multi-${suffix}@example.test`,
      generalId, `bo-general-${suffix}`, `bo-general-${suffix}@example.test`,
      otherOwnerId, `bo-owner-b-${suffix}`, `bo-owner-b-${suffix}@example.test`
    ]
  );
  await client.query(
    `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner) VALUES
     ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
     ($3,$2,'COLLECTOR','Cobrador',
      ARRAY['clients.view','loans.view','collections.create','portfolio.assigned']::text[],
      true,false),
     ($4,$2,'AUDITOR','Auditor',ARRAY['audit.view','reports.view']::text[],false,false)`,
    [ownerRoleId, tenantId, collectorRoleId, auditorRoleId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES
     ($1,$2,'OWNER',$3),
     ($1,$4,'CUSTOM',$5),
     ($1,$6,'COLLECTOR',$7),
     ($1,$8,'CUSTOM',$5),
     ($1,$9,'CUSTOM',$5),
     ($1,$10,'CUSTOM',$5),
     ($1,$11,'CUSTOM',$5)`,
    [
      tenantId, ownerId, ownerRoleId,
      // El oficial lleva un rol de Auditor: nada que ver con cobranza, y aun
      // así debe ser elegible. Esa es la separación bajo prueba.
      officerId, auditorRoleId,
      collectorWithoutProfileId, collectorRoleId,
      inactiveOfficerId, northOfficerId, multiBranchOfficerId, generalId
    ]
  );
  await context(client, otherTenantId, { all: true });
  await client.query(
    `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
     VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
    [otherOwnerRoleId, otherTenantId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id,user_id,role,role_id)
     VALUES ($1,$2,'OWNER',$3)`,
    [otherTenantId, otherOwnerId, otherOwnerRoleId]
  );
  await context(client, tenantId, { all: true });

  const mainBranch = await client.query<{ id: string }>(
    `SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true`,
    [tenantId]
  );
  const mainBranchId = mainBranch.rows[0].id;
  const northBranch = await client.query<{ id: string }>(
    `INSERT INTO branches (tenant_id,code,name,status,is_main,timezone,created_by)
     VALUES ($1,'NORTE','Sucursal Norte','ACTIVE',false,'America/Santo_Domingo',$2)
     RETURNING id`,
    [tenantId, ownerId]
  );
  const northBranchId = northBranch.rows[0].id;

  // El del norte solo trabaja allí: se le retira la principal.
  await client.query(
    `UPDATE user_branch_assignments
        SET is_primary = false,
            revoked_at = CURRENT_TIMESTAMP, revoked_by = $3,
            revoke_reason = 'Traslado a la sucursal norte.'
      WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [tenantId, northOfficerId, ownerId]
  );
  await client.query(
    `INSERT INTO user_branch_assignments (
       tenant_id,user_id,branch_id,is_primary,assigned_by
     ) VALUES ($1,$2,$3,true,$4)`,
    [tenantId, northOfficerId, northBranchId, ownerId]
  );
  await client.query(
    `INSERT INTO user_branch_assignments (
       tenant_id,user_id,branch_id,is_primary,assigned_by
     ) VALUES ($1,$2,$3,false,$4)`,
    [tenantId, multiBranchOfficerId, northBranchId, ownerId]
  );

  await client.query(
    `INSERT INTO tenant_policy_versions (
       id,tenant_id,version,config,config_hash,change_reason,created_by
     ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba de oficiales',$3)`,
    [policyId, tenantId, ownerId]
  );
  await client.query(
    'UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1',
    [tenantId, policyId]
  );
  await client.query(
    `INSERT INTO loan_products (
       id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,
       calculation_method,minimum_installments,maximum_installments,
       allowed_frequencies,created_by,updated_by
     ) VALUES ($1,$2,'Producto oficiales',100,1000000,24,'FLAT_INTEREST',
               1,60,ARRAY['MONTHLY']::text[],$3,$3)`,
    [productId, tenantId, ownerId]
  );

  // Perfiles operativos. Nombrar oficial no concede ningún permiso.
  for (const userId of [officerId, northOfficerId, multiBranchOfficerId]) {
    await officers.insertAssignment(client, {
      tenantId,
      officerUserId: userId,
      reason: 'Alta de Oficial de negocios para pruebas.',
      effectiveFrom: null,
      effectiveUntil: null,
      assignedBy: ownerId
    });
  }
  const retired = await officers.insertAssignment(client, {
    tenantId,
    officerUserId: inactiveOfficerId,
    reason: 'Alta que después se retira.',
    effectiveFrom: null,
    effectiveUntil: null,
    assignedBy: ownerId
  });
  await officers.disableAssignment(client, {
    tenantId,
    assignmentId: retired.id,
    disabledBy: ownerId,
    reason: 'Se retira para comprobar que deja de ser elegible.'
  });

  return {
    tenantId,
    otherTenantId,
    ownerId,
    officerId,
    collectorWithoutProfileId,
    inactiveOfficerId,
    northOfficerId,
    multiBranchOfficerId,
    generalId,
    mainBranchId,
    northBranchId,
    policyId,
    productId
  };
}

async function makeClient(
  client: PoolClient,
  scenario: Scenario,
  input: { branchId: string; assignedTo: string | null; name?: string }
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO clients (
       id,tenant_id,first_name,last_name,phone,status,approval_status,
       created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot,
       assigned_to,origin_branch_id,servicing_branch_id
     ) VALUES ($1,$2,$3,'Prueba','8095550000','ACTIVE','APPROVED',
               $4,$4,CURRENT_TIMESTAMP,$5,'{}'::jsonb,$6,$7,$7)`,
    [
      id, scenario.tenantId, input.name ?? 'Cliente', scenario.ownerId,
      scenario.policyId, input.assignedTo, input.branchId
    ]
  );
  return id;
}

async function makeLoan(
  client: PoolClient,
  scenario: Scenario,
  input: {
    clientId: string;
    branchId: string;
    assignedTo: string | null;
    status?: string;
  }
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO loans (
       id,tenant_id,client_id,loan_number,currency,principal,
       annual_interest_rate,installment_count,frequency,
       planned_first_payment_date,total_interest,total_payable,status,
       created_by,assigned_to,product_id,product_snapshot,policy_version_id,
       policy_snapshot,origin_branch_id,servicing_branch_id
     ) VALUES ($1,$2,$3,$4,'DOP',10000,24,12,'MONTHLY',CURRENT_DATE+30,
               2400,12400,$5::loan_status,$6,$7,$8,'{}'::jsonb,$9,'{}'::jsonb,
               $10,$10)`,
    [
      id, scenario.tenantId, input.clientId,
      `BO-${randomUUID().slice(0, 8)}`,
      input.status ?? 'ACTIVE', scenario.ownerId, input.assignedTo,
      scenario.productId, scenario.policyId, input.branchId
    ]
  );
  return id;
}

test('PostgreSQL: la elegibilidad para recibir cartera depende del perfil operativo, no del rol', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 70);
    const scenario = await seed(client);
    const { tenantId, mainBranchId, northBranchId } = scenario;

    // Perfil activo + rol de Auditor: elegible. El rol no interviene.
    assert.equal(
      await officers.isEligible(client, tenantId, scenario.officerId, mainBranchId),
      true,
      'Un Oficial de negocios con otro rol sigue siendo asignable.'
    );

    // Rol Cobrador con `portfolio.assigned` pero sin perfil: no elegible.
    assert.equal(
      await officers.isEligible(
        client, tenantId, scenario.collectorWithoutProfileId, mainBranchId
      ),
      false,
      'El rol Cobrador no convierte a nadie en Oficial de negocios.'
    );

    // Usuario General: no elegible.
    assert.equal(
      await officers.isEligible(client, tenantId, scenario.generalId, mainBranchId),
      false
    );

    // Perfil retirado: no elegible, pero su historial sigue ahí.
    assert.equal(
      await officers.isEligible(
        client, tenantId, scenario.inactiveOfficerId, mainBranchId
      ),
      false
    );
    const retiredHistory = await officers.assignmentHistory(
      client, tenantId, scenario.inactiveOfficerId
    );
    assert.equal(retiredHistory.length, 1, 'El retiro conserva el historial.');
    assert.equal(retiredHistory[0].status, 'INACTIVE');

    // Sucursal: el del norte no es elegible en la principal, sí en la suya.
    assert.equal(
      await officers.isEligible(client, tenantId, scenario.northOfficerId, mainBranchId),
      false,
      'Un oficial de otra sucursal no aparece.'
    );
    assert.equal(
      await officers.isEligible(client, tenantId, scenario.northOfficerId, northBranchId),
      true
    );

    // Multisucursal: elegible en las dos.
    for (const branchId of [mainBranchId, northBranchId]) {
      assert.equal(
        await officers.isEligible(
          client, tenantId, scenario.multiBranchOfficerId, branchId
        ),
        true,
        'Un oficial autorizado en varias sucursales aparece en todas.'
      );
    }

    // Cambiar el rol del oficial no lo retira del selector.
    const auditorRole = await client.query<{ id: string }>(
      `SELECT id FROM roles WHERE tenant_id=$1 AND code='COLLECTOR'`,
      [tenantId]
    );
    await client.query(
      `UPDATE memberships SET role_id=$3, role='COLLECTOR'::member_role
        WHERE tenant_id=$1 AND user_id=$2`,
      [tenantId, scenario.officerId, auditorRole.rows[0].id]
    );
    assert.equal(
      await officers.isEligible(client, tenantId, scenario.officerId, mainBranchId),
      true,
      'Cambiar el rol no retira el perfil operativo.'
    );

    // El listado de elegibles filtra por sucursal.
    const mainEligible = await officers.eligibleOfficers(client, tenantId, mainBranchId);
    const mainIds = mainEligible.map((row: any) => row.id);
    assert.ok(mainIds.includes(scenario.officerId));
    assert.ok(mainIds.includes(scenario.multiBranchOfficerId));
    assert.ok(!mainIds.includes(scenario.northOfficerId));
    assert.ok(!mainIds.includes(scenario.collectorWithoutProfileId));
    assert.ok(!mainIds.includes(scenario.generalId));
    assert.ok(!mainIds.includes(scenario.inactiveOfficerId));

    // La barrera de PostgreSQL rechaza lo que la aplicación no debería
    // enviar: no depende solo del filtro de Angular ni del servicio.
    await client.query('SAVEPOINT ineligible');
    await assert.rejects(
      makeClient(client, scenario, {
        branchId: mainBranchId,
        assignedTo: scenario.collectorWithoutProfileId
      }),
      /PORTFOLIO_OFFICER_NOT_ELIGIBLE/
    );
    await client.query('ROLLBACK TO SAVEPOINT ineligible');

    await client.query('SAVEPOINT wrong_branch');
    await assert.rejects(
      makeClient(client, scenario, {
        branchId: mainBranchId,
        assignedTo: scenario.northOfficerId
      }),
      /PORTFOLIO_OFFICER_NOT_ELIGIBLE/
    );
    await client.query('ROLLBACK TO SAVEPOINT wrong_branch');

    // Aislamiento entre empresas: el oficial de A no es elegible en B.
    await context(client, scenario.otherTenantId, { all: true });
    assert.equal(
      await officers.isEligible(
        client, scenario.otherTenantId, scenario.officerId, mainBranchId
      ),
      false,
      'La elegibilidad no cruza empresas.'
    );
    const leaked = await client.query(
      'SELECT * FROM business_officer_assignments'
    );
    assert.equal(leaked.rowCount, 0, 'RLS no deja ver los perfiles de otra empresa.');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: Usuarios sincroniza Oficial de negocios y no deja elegibilidad huérfana', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const scenario = await seed(client);
    await functions.assign(client, {
      tenantId: scenario.tenantId,
      userId: scenario.generalId,
      functionCode: 'GENERAL',
      effectiveFrom: '2026-01-01',
      reason: 'Estado general para transición integrada.',
      actorId: scenario.ownerId
    });
    const before = await functions.active(client, scenario.tenantId, scenario.generalId);
    await synchronizeForOperationalFunctionChange(client, {
      tenantId: scenario.tenantId,
      userId: scenario.generalId,
      previousFunction: before!.functionCode,
      nextFunction: 'BUSINESS_OFFICER',
      effectiveFrom: '2026-09-20',
      effectiveUntil: null,
      reason: 'Nombramiento desde Usuarios.',
      actorId: scenario.ownerId
    });
    await functions.transition(client, {
      tenantId: scenario.tenantId,
      userId: scenario.generalId,
      functionCode: 'BUSINESS_OFFICER',
      effectiveFrom: '2026-09-20',
      effectiveUntil: null,
      reason: 'Nombramiento desde Usuarios.',
      actorId: scenario.ownerId
    });
    assert.equal(
      await officers.isEligible(client, scenario.tenantId, scenario.generalId, scenario.mainBranchId),
      true,
      'La función canónica crea la proyección de cartera dentro de la misma transacción.'
    );

    const current = await functions.active(client, scenario.tenantId, scenario.generalId);
    await synchronizeForOperationalFunctionChange(client, {
      tenantId: scenario.tenantId,
      userId: scenario.generalId,
      previousFunction: current!.functionCode,
      nextFunction: 'GENERAL',
      effectiveFrom: '2026-09-21',
      effectiveUntil: null,
      reason: 'Fin de función desde Usuarios.',
      actorId: scenario.ownerId
    });
    await functions.transition(client, {
      tenantId: scenario.tenantId,
      userId: scenario.generalId,
      functionCode: 'GENERAL',
      effectiveFrom: '2026-09-21',
      effectiveUntil: null,
      reason: 'Fin de función desde Usuarios.',
      actorId: scenario.ownerId
    });
    assert.equal(
      await officers.isEligible(client, scenario.tenantId, scenario.generalId, scenario.mainBranchId),
      false,
      'Al retirar la función también se retira la elegibilidad operativa.'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: retiro bloqueado con cartera viva, transferencia total, parcial y por sucursal', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const scenario = await seed(client);
    const { tenantId, mainBranchId, northBranchId, ownerId } = scenario;
    const source = scenario.multiBranchOfficerId;
    const target = scenario.officerId;

    const clientMain = await makeClient(client, scenario, {
      branchId: mainBranchId, assignedTo: source, name: 'ClienteCentral'
    });
    const clientNorth = await makeClient(client, scenario, {
      branchId: northBranchId, assignedTo: source, name: 'ClienteNorte'
    });
    const activeLoan = await makeLoan(client, scenario, {
      clientId: clientMain, branchId: mainBranchId, assignedTo: source
    });
    const closedLoan = await makeLoan(client, scenario, {
      clientId: clientMain, branchId: mainBranchId, assignedTo: source,
      status: 'PAID'
    });
    const northLoan = await makeLoan(client, scenario, {
      clientId: clientNorth, branchId: northBranchId, assignedTo: source
    });
    await client.query(
      `INSERT INTO payment_promises (
         tenant_id,loan_id,client_id,promised_amount,promised_date,status,
         recorded_by,servicing_branch_id
       ) VALUES ($1,$2,$3,1000,CURRENT_DATE+5,'OPEN',$4,$5)`,
      [tenantId, activeLoan, clientMain, ownerId, mainBranchId]
    );

    // 1. Retirar con cartera viva está bloqueado y se sabe por cuánto.
    const workload = await officers.workload(client, tenantId, source);
    assert.equal(workload.clients, 2);
    assert.equal(workload.activeLoans, 2, 'El préstamo pagado no cuenta.');
    assert.equal(workload.openPromises, 1);

    // 2. Préstamos cerrados fuera del alcance de la transferencia.
    const lockedLoans = await officers.lockLoansToTransfer(client, {
      tenantId, sourceUserId: source, branchIds: null, clientIds: null, loanIds: null
    });
    assert.equal(lockedLoans.length, 2);
    assert.ok(
      !lockedLoans.some((loan) => loan.id === closedLoan),
      'Un préstamo pagado conserva su oficial histórico.'
    );

    // 3. Transferencia por sucursal: solo se mueve lo de esa sucursal.
    const branchScoped = await officers.lockClientsToTransfer(client, {
      tenantId, sourceUserId: source, branchIds: [northBranchId], clientIds: null
    });
    assert.deepEqual(branchScoped.map((row) => row.id), [clientNorth]);

    // 4. Transferencia parcial: solo el cliente elegido.
    const selection = await officers.lockClientsToTransfer(client, {
      tenantId, sourceUserId: source, branchIds: null, clientIds: [clientMain]
    });
    assert.deepEqual(selection.map((row) => row.id), [clientMain]);

    // 5. Transferencia real de la sucursal principal al oficial de destino.
    const transferId = await officers.insertTransfer(client, {
      tenantId,
      idempotencyKey: `transfer-${randomUUID()}`,
      sourceOfficerUserId: source,
      targetOfficerUserId: target,
      scope: 'BRANCH',
      branchIds: [mainBranchId],
      reason: 'Reorganización de la cartera de la sucursal principal.',
      authorizedBy: ownerId,
      operationalDate: '2026-08-06'
    });
    const createdByBefore = await client.query<{ created_by: string }>(
      'SELECT created_by FROM clients WHERE tenant_id=$1 AND id=$2',
      [tenantId, clientMain]
    );
    await officers.reassignClients(client, tenantId, [clientMain], target);
    await officers.reassignLoans(client, tenantId, [activeLoan], target);
    await officers.recordOfficerChange(client, {
      tenantId,
      entityKind: 'CLIENT',
      clientId: clientMain,
      loanId: null,
      branchId: mainBranchId,
      previousOfficerUserId: source,
      officerUserId: target,
      transferId,
      reason: 'Reorganización de la cartera de la sucursal principal.',
      changedBy: ownerId,
      operationalDate: '2026-08-06'
    });

    const afterTransfer = await client.query<{
      assigned_to: string; created_by: string;
    }>(
      'SELECT assigned_to, created_by FROM clients WHERE tenant_id=$1 AND id=$2',
      [tenantId, clientMain]
    );
    assert.equal(afterTransfer.rows[0].assigned_to, target);
    assert.equal(
      afterTransfer.rows[0].created_by,
      createdByBefore.rows[0].created_by,
      'La transferencia no toca el creador original.'
    );

    // El préstamo pagado sigue con el oficial anterior.
    const closed = await client.query<{ assigned_to: string }>(
      'SELECT assigned_to FROM loans WHERE tenant_id=$1 AND id=$2',
      [tenantId, closedLoan]
    );
    assert.equal(closed.rows[0].assigned_to, source);

    // El del norte se queda donde estaba.
    const north = await client.query<{ assigned_to: string }>(
      'SELECT assigned_to FROM loans WHERE tenant_id=$1 AND id=$2',
      [tenantId, northLoan]
    );
    assert.equal(north.rows[0].assigned_to, source);

    // 6. Historial: un tramo cerrado y uno vigente, sin sobrescribir.
    const history = await officers.historyFor(client, tenantId, 'CLIENT', clientMain);
    assert.equal(history.length, 1);
    assert.equal(history[0].officerUserId, target);
    assert.equal(history[0].previousOfficerUserId, source);
    assert.equal(history[0].status, 'ACTIVE');
    assert.equal(history[0].transferId, transferId);

    // Un segundo cambio cierra el tramo anterior en vez de pisarlo.
    await officers.reassignClients(client, tenantId, [clientMain], source);
    await officers.recordOfficerChange(client, {
      tenantId,
      entityKind: 'CLIENT',
      clientId: clientMain,
      loanId: null,
      branchId: mainBranchId,
      previousOfficerUserId: target,
      officerUserId: source,
      transferId: null,
      reason: 'Devolución de la cartera al oficial anterior.',
      changedBy: ownerId,
      operationalDate: '2026-08-07'
    });
    const twoSpans = await officers.historyFor(client, tenantId, 'CLIENT', clientMain);
    assert.equal(twoSpans.length, 2, 'El historial acumula, no reemplaza.');
    assert.equal(twoSpans.filter((row: any) => row.status === 'ACTIVE').length, 1);
    const ended = twoSpans.find((row: any) => row.status === 'ENDED');
    assert.ok(ended?.endsOn, 'El tramo anterior queda cerrado con su fecha.');

    // 7. Idempotencia: la misma clave no crea una segunda transferencia.
    const key = `idem-${randomUUID()}`;
    await officers.insertTransfer(client, {
      tenantId,
      idempotencyKey: key,
      sourceOfficerUserId: source,
      targetOfficerUserId: target,
      scope: 'ALL',
      branchIds: [mainBranchId],
      reason: 'Transferencia idempotente de prueba.',
      authorizedBy: ownerId,
      operationalDate: '2026-08-06'
    });
    await client.query('SAVEPOINT duplicate');
    await assert.rejects(
      officers.insertTransfer(client, {
        tenantId,
        idempotencyKey: key,
        sourceOfficerUserId: source,
        targetOfficerUserId: target,
        scope: 'ALL',
        branchIds: [mainBranchId],
        reason: 'Reintento con la misma clave.',
        authorizedBy: ownerId,
        operationalDate: '2026-08-06'
      }),
      /duplicate key|idempotency_key/i
    );
    await client.query('ROLLBACK TO SAVEPOINT duplicate');
    assert.ok(
      await officers.transferByIdempotencyKey(client, tenantId, key),
      'El reintento recupera la transferencia original.'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: dos transferencias simultáneas no se pisan la cartera', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 3 });
  const setup = await pool.connect();
  let scenario: Scenario | null = null;
  try {
    // Esta prueba necesita datos confirmados: dos conexiones distintas
    // tienen que ver la misma cartera para competir por ella.
    await setup.query('BEGIN');
    scenario = await seed(setup);
    await makeClient(setup, scenario, {
      branchId: scenario.mainBranchId,
      assignedTo: scenario.multiBranchOfficerId,
      name: 'ClienteDisputado'
    });
    await setup.query('COMMIT');

    const first = await pool.connect();
    const second = await pool.connect();
    try {
      for (const connection of [first, second]) {
        await context(connection, scenario.tenantId, { all: true });
      }
      await first.query('BEGIN');
      await second.query('BEGIN');

      const locked = await officers.lockClientsToTransfer(first, {
        tenantId: scenario.tenantId,
        sourceUserId: scenario.multiBranchOfficerId,
        branchIds: null,
        clientIds: null
      });
      assert.equal(locked.length, 1);
      await officers.reassignClients(
        first, scenario.tenantId, [locked[0].id], scenario.officerId
      );

      // La segunda espera el bloqueo; al liberarse ya no ve nada del origen.
      const competing = officers.lockClientsToTransfer(second, {
        tenantId: scenario.tenantId,
        sourceUserId: scenario.multiBranchOfficerId,
        branchIds: null,
        clientIds: null
      });
      await first.query('COMMIT');
      assert.equal(
        (await competing).length,
        0,
        'La segunda transferencia no vuelve a mover lo ya movido.'
      );
      await second.query('ROLLBACK');
    } finally {
      first.release();
      second.release();
    }
  } finally {
    if (scenario) {
      const cleanup = await pool.connect();
      try {
        const { purgeTenant } = await import('./helpers/purge-tenant.js');
        await purgeTenant(cleanup, scenario.tenantId);
        await purgeTenant(cleanup, scenario.otherTenantId);
      } finally {
        cleanup.release();
      }
    }
    setup.release();
    await pool.end();
  }
});

test('PostgreSQL 232: cliente propio, préstamo asignado, sucursales, revocación y tenant', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 1 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 232);
    const role = await client.query('SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user');
    assert.equal(role.rows[0].bypass, false, 'La prueba requiere el rol runtime sujeto a RLS.');
    const scenario = await seed(client);
    const { tenantId, otherTenantId, officerId, multiBranchOfficerId, mainBranchId, northBranchId } = scenario;
    const own = await makeClient(client, scenario, { branchId: mainBranchId, assignedTo: officerId });
    const related = await makeClient(client, scenario, { branchId: mainBranchId, assignedTo: multiBranchOfficerId });
    const other = await makeClient(client, scenario, { branchId: mainBranchId, assignedTo: multiBranchOfficerId });
    const north = await makeClient(client, scenario, { branchId: northBranchId, assignedTo: multiBranchOfficerId });
    await makeLoan(client, scenario, { clientId: related, branchId: mainBranchId, assignedTo: officerId, status: 'DRAFT' });

    async function visible(mode: string, branchIds: string[], tenant = tenantId, all = false) {
      await context(client, tenant, { all, branchIds });
      await client.query(`SELECT set_config('app.client_scope', $1, true),
        set_config('app.client_actor', $2, true), set_config('app.client_scope_branches', $3, true)`,
      [mode, officerId, branchIds.join(',')]);
      const result = await client.query('SELECT id FROM clients WHERE id = ANY($1::uuid[]) ORDER BY id',
        [[own, related, other, north]]);
      return result.rows.map(row => row.id);
    }

    assert.deepEqual(await visible('own', [mainBranchId]), [own]);
    assert.deepEqual(await visible('portfolio', [mainBranchId]), [own, related].sort());
    assert.deepEqual(await visible('branches', [mainBranchId]), [own, related, other].sort());
    assert.deepEqual(await visible('branches', [mainBranchId, northBranchId]), [own, related, other, north].sort());
    assert.deepEqual(await visible('institution', [], tenantId, true), [own, related, other, north].sort());
    assert.deepEqual(await visible('lookup', [northBranchId]), [north]);
    assert.deepEqual(await visible('none', [mainBranchId, northBranchId]), []);
    assert.deepEqual(await visible('institution', [], otherTenantId, true), []);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
