import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as inbox from '../src/modules/operations/work-inbox.repository.js';

/**
 * «Mis tareas» contra PostgreSQL real.
 *
 * Lo que importa comprobar aquí no es que la lista salga, sino que el
 * alcance se respete: sucursales autorizadas, cartera propia y aislamiento
 * entre empresas. Un fallo de alcance en esta pantalla enseña trabajo —y
 * datos de clientes— que la persona no debería ver.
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

const OPERATIONAL_DATE = '2026-08-17';

async function context(client: PoolClient, tenantId: string) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', 'true', false),
            set_config('app.branch_ids', '', false)`,
    [tenantId]
  );
}

async function seed(client: PoolClient) {
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const officerId = randomUUID();
  const otherOfficerId = randomUUID();
  const ownerRoleId = randomUUID();
  const officerRoleId = randomUUID();
  const policyId = randomUUID();
  const productId = randomUUID();

  await client.query(
    `INSERT INTO organizations (id,name,slug,currency,timezone)
     VALUES ($1,'Bandeja',$2,'DOP','America/Santo_Domingo')`,
    [tenantId, `bandeja-${suffix}`]
  );
  await context(client, tenantId);
  await client.query(
    `INSERT INTO users (id,name,username,email,password_hash) VALUES
     ($1,'Propietario',$2,$3,'integration-test'),
     ($4,'Oficial Mío',$5,$6,'integration-test'),
     ($7,'Oficial Ajeno',$8,$9,'integration-test')`,
    [
      ownerId, `bandeja-owner-${suffix}`, `bandeja-owner-${suffix}@example.test`,
      officerId, `bandeja-mine-${suffix}`, `bandeja-mine-${suffix}@example.test`,
      otherOfficerId, `bandeja-other-${suffix}`, `bandeja-other-${suffix}@example.test`
    ]
  );
  await client.query(
    `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
     VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
            ($3,$2,'COLLECTOR','Cobrador',
             ARRAY['collections.view','loans.view']::text[],true,false)`,
    [ownerRoleId, tenantId, officerRoleId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES
     ($1,$2,'OWNER',$3),($1,$4,'COLLECTOR',$5),($1,$6,'COLLECTOR',$5)`,
    [tenantId, ownerId, ownerRoleId, officerId, officerRoleId, otherOfficerId]
  );
  for (const userId of [officerId, otherOfficerId]) {
    await client.query(
      `INSERT INTO business_officer_assignments (
         tenant_id, officer_user_id, status, reason, assigned_by
       ) VALUES ($1,$2,'ACTIVE','Alta para la prueba de la bandeja.',$3)`,
      [tenantId, userId, ownerId]
    );
  }

  const main = await client.query<{ id: string }>(
    `SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true`, [tenantId]
  );
  const mainBranchId = main.rows[0]!.id;
  const north = await client.query<{ id: string }>(
    `INSERT INTO branches (tenant_id,code,name,status,is_main,timezone,created_by)
     VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2)
     RETURNING id`,
    [tenantId, ownerId]
  );
  const northBranchId = north.rows[0]!.id;
  // Ambos oficiales quedan autorizados en las dos sucursales.
  for (const userId of [officerId, otherOfficerId]) {
    await client.query(
      `INSERT INTO user_branch_assignments (
         tenant_id,user_id,branch_id,is_primary,assigned_by
       ) VALUES ($1,$2,$3,false,$4)`,
      [tenantId, userId, northBranchId, ownerId]
    );
  }

  await client.query(
    `INSERT INTO tenant_policy_versions (
       id,tenant_id,version,config,config_hash,change_reason,created_by
     ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Bandeja',$3)`,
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
     ) VALUES ($1,$2,'Producto',100,1000000,24,'FLAT_INTEREST',1,60,
               ARRAY['MONTHLY']::text[],$3,$3)`,
    [productId, tenantId, ownerId]
  );

  async function makeOverdueLoan(
    officer: string, branchId: string, label: string
  ) {
    const clientId = randomUUID();
    const loanId = randomUUID();
    await client.query(
      `INSERT INTO clients (
         id,tenant_id,first_name,last_name,phone,status,approval_status,
         created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot,
         assigned_to,origin_branch_id,servicing_branch_id
       ) VALUES ($1,$2,$3,'Prueba','8095550000','ACTIVE','APPROVED',
                 $4,$4,CURRENT_TIMESTAMP,$5,'{}'::jsonb,$6,$7,$7)`,
      [clientId, tenantId, label, ownerId, policyId, officer, branchId]
    );
    await client.query(
      `INSERT INTO loans (
         id,tenant_id,client_id,loan_number,currency,principal,
         annual_interest_rate,installment_count,frequency,
         planned_first_payment_date,total_interest,total_payable,status,
         created_by,assigned_to,product_id,product_snapshot,policy_version_id,
         policy_snapshot,origin_branch_id,servicing_branch_id,disbursement_date
       ) VALUES ($1,$2,$3,$4,'DOP',10000,24,12,'MONTHLY',CURRENT_DATE,
                 2400,12400,'ACTIVE',$5,$6,$7,'{}'::jsonb,$8,'{}'::jsonb,
                 $9,$9,CURRENT_DATE-60)`,
      [
        loanId, tenantId, clientId, `BAN-${randomUUID().slice(0, 8)}`,
        ownerId, officer, productId, policyId, branchId
      ]
    );
    // Una cuota claramente vencida.
    await client.query(
      `INSERT INTO installments (
         tenant_id,loan_id,installment_number,due_date,principal_amount,
         interest_amount,total_amount,paid_amount,balance_after,status
       ) VALUES ($1,$2,1,$3::date - 30,1000,240,1240,0,0,'PENDING')`,
      [tenantId, loanId, OPERATIONAL_DATE]
    );
    return { clientId, loanId };
  }

  const mine = await makeOverdueLoan(officerId, mainBranchId, 'ClienteMio');
  const other = await makeOverdueLoan(otherOfficerId, mainBranchId, 'ClienteAjeno');
  const northern = await makeOverdueLoan(officerId, northBranchId, 'ClienteNorte');

  return {
    tenantId, ownerId, officerId, otherOfficerId,
    mainBranchId, northBranchId, mine, other, northern
  };
}

function scopeFor(overrides: Partial<inbox.WorkInboxScope> & {
  tenantId: string; userId: string;
}): inbox.WorkInboxScope {
  return {
    branchId: null,
    allowedBranchIds: [],
    operationalDate: OPERATIONAL_DATE,
    mineOnly: false,
    limitPerGroup: 25,
    ...overrides
  };
}

test('PostgreSQL: la bandeja respeta cartera, sucursal y empresa', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const data = await seed(client);

    // Sin filtro: se ven las tres cuotas vencidas de la empresa.
    const todas = await inbox.overdueInstallments(client, scopeFor({
      tenantId: data.tenantId, userId: data.officerId
    }));
    assert.equal(todas.length, 3);
    // Vienen con lo necesario para actuar, no solo un identificador.
    const primera = todas[0]!;
    assert.ok(primera.clientName);
    assert.ok(primera.loanNumber);
    assert.ok(primera.branchName);
    assert.equal(primera.amount, 1240);
    assert.equal(primera.daysOverdue, 30);
    assert.match(primera.route, /^\/prestamos\//);

    // `mine`: solo la cartera propia, no la del compañero.
    const mias = await inbox.overdueInstallments(client, scopeFor({
      tenantId: data.tenantId, userId: data.officerId, mineOnly: true
    }));
    assert.equal(mias.length, 2, 'las dos del oficial, no la del otro');
    assert.ok(mias.every((item) => item.assignedToUserId === data.officerId));
    assert.ok(!mias.some((item) => item.loanId === data.other.loanId));

    // Sucursal concreta.
    const soloNorte = await inbox.overdueInstallments(client, scopeFor({
      tenantId: data.tenantId,
      userId: data.officerId,
      branchId: data.northBranchId
    }));
    assert.equal(soloNorte.length, 1);
    assert.equal(soloNorte[0]!.loanId, data.northern.loanId);

    // Alcance de quien no ve todas las sucursales: solo las suyas.
    const acotado = await inbox.overdueInstallments(client, scopeFor({
      tenantId: data.tenantId,
      userId: data.officerId,
      allowedBranchIds: [data.northBranchId]
    }));
    assert.equal(acotado.length, 1);
    assert.equal(acotado[0]!.branchId, data.northBranchId);

    // El límite por grupo se respeta.
    const limitado = await inbox.overdueInstallments(client, scopeFor({
      tenantId: data.tenantId, userId: data.officerId, limitPerGroup: 5
    }));
    assert.ok(limitado.length <= 5);

    // Aislamiento entre empresas: RLS no deja ver la bandeja ajena.
    const otra = await seed(client);
    await context(client, data.tenantId);
    const cruzado = await inbox.overdueInstallments(client, scopeFor({
      tenantId: otra.tenantId, userId: otra.officerId
    }));
    assert.equal(cruzado.length, 0, 'la bandeja no cruza empresas');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: los grupos por estado traen su propio trabajo', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const data = await seed(client);
    const scope = scopeFor({
      tenantId: data.tenantId, userId: data.officerId
    });

    // Un préstamo listo para desembolsar aparece en su grupo y en ningún otro.
    await client.query(
      `UPDATE loans SET status = 'READY_FOR_DISBURSEMENT',
              approved_at = CURRENT_TIMESTAMP - interval '3 days'
       WHERE tenant_id = $1 AND id = $2`,
      [data.tenantId, data.mine.loanId]
    );

    const porDesembolsar = await inbox.loansPendingDisbursement(client, scope);
    assert.equal(porDesembolsar.length, 1);
    assert.equal(porDesembolsar[0]!.loanId, data.mine.loanId);
    assert.equal(porDesembolsar[0]!.code, 'LOANS_PENDING_DISBURSEMENT');

    const porAprobar = await inbox.loansPendingApproval(client, scope);
    assert.equal(porAprobar.length, 0, 'no está esperando aprobación');

    // Un cliente pendiente aparece en su grupo.
    await client.query(
      `UPDATE clients SET approval_status = 'PENDING_APPROVAL', status = 'INACTIVE'
       WHERE tenant_id = $1 AND id = $2`,
      [data.tenantId, data.other.clientId]
    );
    const clientes = await inbox.clientsPendingApproval(client, scope);
    assert.equal(clientes.length, 1);
    assert.equal(clientes[0]!.clientId, data.other.clientId);
    assert.equal(clientes[0]!.loanId, null);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
