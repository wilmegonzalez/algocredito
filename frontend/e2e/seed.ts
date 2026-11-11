import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import pg from 'pg';

/**
 * Entorno controlado para las pruebas E2E.
 *
 * Crea una empresa desechable con su propietario y borra todo al terminar.
 * La contraseña se **genera al vuelo** en cada ejecución y solo vive en
 * memoria durante la prueba: no hay ninguna credencial fija en el
 * repositorio, y la empresa creada no sobrevive a la ejecución.
 *
 * Se conecta a la base directamente, no a la API: preparar el escenario por
 * la API haría que un fallo del propio flujo impidiera montar la prueba.
 */

const connectionString = process.env.APP_E2E_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';

const databaseUrl = new URL(connectionString);
const useLocalSocket = ['localhost', '127.0.0.1', '::1']
  .includes(databaseUrl.hostname);

export function poolOptions() {
  // Harness desechable (deployment/tests/loans-ui-local.test.sh): conexión TCP al clúster temporal.
  if (process.env['APP_E2E_DATABASE_TCP'] === '1') return { connectionString };
  return useLocalSocket
    ? {
        host: '/tmp',
        port: Number(databaseUrl.port || 5432),
        database: databaseUrl.pathname.slice(1),
        user: decodeURIComponent(databaseUrl.username),
        password: decodeURIComponent(databaseUrl.password)
      }
    : { connectionString };
}

export type E2ETenant = {
  tenantId: string;
  ownerId: string;
  username: string;
  password: string;
  branchId: string;
  clientId: string;
  loanId: string;
  productId: string;
  paymentId: string;
  receiptNumber: string;
};

/** Contraseña de un solo uso, distinta en cada ejecución. */
function throwawayPassword(): string {
  return `E2e-${randomBytes(18).toString('base64url')}`;
}

export async function seedTenant(): Promise<E2ETenant> {
  const pool = new pg.Pool({ ...poolOptions(), max: 2 });
  const client = await pool.connect();
  try {
    const suffix = randomUUID().slice(0, 8);
    const tenantId = randomUUID();
    const ownerId = randomUUID();
    const roleId = randomUUID();
    const policyId = randomUUID();
    const clientId = randomUUID();
    const loanId = randomUUID();
    const productId = randomUUID();
    const username = `e2e-${suffix}`;
    const password = throwawayPassword();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone,is_active)
       VALUES ($1,'E2E ' || $2,'e2e-' || $2,'DOP','America/Santo_Domingo',true)`,
      [tenantId, suffix]
    );
    await client.query(
      `SELECT set_config('app.tenant_id',$1,false),
              set_config('app.branch_scope_enabled','true',false),
              set_config('app.branch_all','true',false),
              set_config('app.branch_ids','',false)`,
      [tenantId]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Propietario E2E',$2,$3,$4)`,
      [ownerId, username, `${username}@example.test`, await bcrypt.hash(password, 10)]
    );
    await client.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [roleId, tenantId]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3)`,
      [tenantId, ownerId, roleId]
    );
    // El plan con todos los módulos: las pruebas recorren Cobranza, Caja,
    // Empleados y Nómina, y un plan sin ellos los deja en solo consulta.
    await client.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days'
       FROM plans WHERE code = 'ADVANCED'`,
      [tenantId]
    );
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,change_reason,created_by
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'E2E',$3)`,
      [policyId, tenantId, ownerId]
    );
    await client.query(
      'UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1',
      [tenantId, policyId]
    );
    const branch = await client.query<{ id: string }>(
      `SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true`,
      [tenantId]
    );
    const branchId = branch.rows[0]!.id;

    await client.query(
      `INSERT INTO loan_products (
         id,tenant_id,name,minimum_amount,maximum_amount,
         annual_interest_rate,calculation_method,
         minimum_installments,maximum_installments,allowed_frequencies,
         created_by,updated_by
       ) VALUES ($1,$2,'Producto E2E',100,1000000,24,'FLAT_INTEREST',
                 1,60,ARRAY['MONTHLY']::text[],$3,$3)`,
      [productId, tenantId, ownerId]
    );
    await client.query(
      `INSERT INTO clients (
         id,tenant_id,first_name,last_name,phone,status,approval_status,
         created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot,
         servicing_branch_id,origin_branch_id
       ) VALUES ($1,$2,'Cliente','E2E','8095550101','ACTIVE','APPROVED',
                 $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb,$5,$5)`,
      [clientId, tenantId, ownerId, policyId, branchId]
    );
    await client.query(
      `INSERT INTO loans (
         id,tenant_id,client_id,loan_number,currency,principal,
         annual_interest_rate,installment_count,frequency,
         planned_first_payment_date,total_interest,total_payable,status,
         created_by,product_id,product_snapshot,policy_version_id,
         policy_snapshot,servicing_branch_id,origin_branch_id,
         disbursement_date
       ) VALUES ($1,$2,$3,'E2E-1','DOP',12000,24,12,'MONTHLY',
                 CURRENT_DATE + 30,2880,14880,'ACTIVE',$4,$5,'{}'::jsonb,
                 $6,'{}'::jsonb,$7,$7,CURRENT_DATE - 30)`,
      [loanId, tenantId, clientId, ownerId, productId, policyId, branchId]
    );
    await client.query(
      `INSERT INTO loan_disbursements (
         tenant_id,loan_id,idempotency_key,request_hash,operational_date,
         disbursed_by,status
       ) VALUES ($1,$2,$3,repeat('a',64),CURRENT_DATE - 30,$4,'CONFIRMED')`,
      [tenantId, loanId, randomUUID(), ownerId]
    );
    await client.query(
      `INSERT INTO installments (
         tenant_id,loan_id,installment_number,due_date,principal_amount,
         interest_amount,total_amount,paid_amount,balance_after,status
       )
       SELECT $1,$2,cuota,CURRENT_DATE + (cuota*30),1000,240,1240,0,0,'PENDING'
       FROM generate_series(1,12) AS cuota`,
      [tenantId, loanId]
    );

    // Un pago confirmado con su comprobante, para poder abrir el recibo.
    // El comprobante se guarda con la misma forma que escribe el registro
    // de pagos, porque es lo que después leen la impresión y el PDF.
    const paymentId = randomUUID();
    const receiptNumber = `PF${suffix.toUpperCase()}0001`;
    await client.query(
      `INSERT INTO payments (
         id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,
         method,payment_type,received_by,recorded_by,status,classification,
         operational_date,balance_before,balance_after,
         payment_channel,cash_link_status,synchronized_at,collection_branch_id
       ) VALUES ($1,$2,$3,$4,'DOP',1240,CURRENT_TIMESTAMP,
                 'CASH','INSTALLMENT',$5,$5,'CONFIRMED','INSTALLMENT_REGULAR',
                 CURRENT_DATE,14880,13640,
                 'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP,$6)`,
      [paymentId, tenantId, loanId, receiptNumber, ownerId, branchId]
    );
    // El pago queda aplicado a la cuota 1, como lo deja el cobro real. Sin esto la ficha mostraba dos saldos
    // distintos (cuotas 14,880 y saldo 13,640): una incoherencia de la semilla, no de los cálculos.
    await client.query(
      `INSERT INTO payment_allocations (tenant_id, payment_id, installment_id, installment_number_snapshot, amount,
         principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
       SELECT $1, $2, id, 1, 1240, 1000, 240, 0, 0, 0 FROM installments
        WHERE tenant_id = $1 AND loan_id = $3 AND installment_number = 1`,
      [tenantId, paymentId, loanId]
    );
    await client.query(
      `UPDATE installments SET paid_amount = total_amount, status = 'PAID', paid_at = CURRENT_TIMESTAMP
        WHERE tenant_id = $1 AND loan_id = $2 AND installment_number = 1`,
      [tenantId, loanId]
    );
    await client.query(
      `INSERT INTO payment_receipts (tenant_id,payment_id,receipt_number,snapshot)
       VALUES ($1,$2,$3,$4::jsonb)`,
      [
        tenantId,
        paymentId,
        receiptNumber,
        JSON.stringify({
          receiptNumber,
          paymentDate: new Date().toISOString(),
          operationalDate: new Date().toISOString().slice(0, 10),
          status: 'CONFIRMED',
          classification: 'INSTALLMENT_REGULAR',
          company: { name: `E2E ${suffix}`, legalName: null, taxId: null },
          client: { name: 'Cliente E2E', documentNumber: '001-1234567-8' },
          loan: { id: loanId, number: 'E2E-1' },
          currency: 'DOP',
          amount: 1240,
          allocation: {
            capital: 1000, interest: 240, lateFee: 0, charges: 0, other: 0
          },
          balanceBefore: 14880,
          balanceAfter: 13640,
          nextPaymentDate: null,
          overdueInstallmentsAfter: 0,
          method: 'CASH',
          reference: 'E2E-RECIBO',
          receivedBy: 'Propietario E2E',
          notes: 'Pago de prueba para el recibo.',
          legacyReconstructed: false
        })
      ]
    );

    return {
      tenantId, ownerId, username, password, branchId, clientId, loanId,
      productId, paymentId, receiptNumber
    };
  } finally {
    client.release();
    await pool.end();
  }
}

/**
 * Retira la empresa de prueba.
 *
 * Las claves foráneas hacia `organizations` son RESTRICT a propósito, así que
 * se vacían las tablas hijas en pasadas hasta que ninguna avanza.
 */
export async function purgeTenant(tenantId: string): Promise<void> {
  const pool = new pg.Pool({ ...poolOptions(), max: 2 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.tenant_id',$1,false),
              set_config('app.branch_scope_enabled','true',false),
              set_config('app.branch_all','true',false),
              set_config('app.branch_ids','',false)`,
      [tenantId]
    );
    await client.query(
      'UPDATE organizations SET current_policy_version_id = NULL WHERE id = $1',
      [tenantId]
    );
    const tables = await client.query<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.columns
       WHERE table_schema='public' AND column_name='tenant_id'
       ORDER BY table_name`
    );
    let pending = tables.rows.map((row) => row.name);
    while (pending.length) {
      const blocked: string[] = [];
      for (const table of pending) {
        await client.query('SAVEPOINT purge_step');
        try {
          await client.query(
            `DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]
          );
          await client.query('RELEASE SAVEPOINT purge_step');
        } catch {
          await client.query('ROLLBACK TO SAVEPOINT purge_step');
          await client.query('RELEASE SAVEPOINT purge_step');
          blocked.push(table);
        }
      }
      if (blocked.length === pending.length) break;
      pending = blocked;
    }
    await client.query('DELETE FROM organizations WHERE id = $1', [tenantId]);
    await client.query('COMMIT');
  } catch {
    await client.query('ROLLBACK').catch(() => undefined);
  } finally {
    client.release();
    await pool.end();
  }
}
