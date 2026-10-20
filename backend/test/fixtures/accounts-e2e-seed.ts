/**
 * Cuentas de Clientes (160/161) en el harness desechable de navegador.
 *
 * Solo datos sintéticos: un cliente aprobado, un segundo usuario aprobador, una
 * coincidencia documental entre otro cliente y una empleada vinculada al
 * aprobador, y la autorización legal firmada con una clave Ed25519 efímera del
 * harness, importada por el rol regulatorio dedicado (nunca por el runtime). La
 * llave comercial usa el simulador de desarrollo (prohibido fuera de
 * development/test): el contrato del proveedor no publica todavía el módulo y
 * no se inventa ninguna respuesta. Las declaraciones de conflictos las registra
 * cada persona en la UI. Para el depósito en efectivo (163): plan de cuentas de
 * la empresa, rol de pasivo de depósitos y una jornada abierta del propietario
 * con fondo en billetes reales del catálogo; el depósito lo registra la UI.
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import bcrypt from 'bcryptjs';
import { selectSimulation } from '../../src/modules/subscriptions/dev-subscription.service.js';
import { seedDefaultAccounting } from '../../src/modules/accounting/accounting.repository.js';
import { openSession } from '../../src/modules/cash/cash.repository.js';
import { recordDenominationMovements } from '../../src/modules/cash/cash-denomination.repository.js';
import { verifyEnvelope } from '../../src/modules/accounts/regulatory-authorization.js';
import { importVerifiedAuthorization, regulatoryInstallationId } from '../../src/modules/accounts/regulatory-import.repository.js';
import { authorizationDocument, signEnvelope, type TestSigner } from '../helpers/regulatory-signing.js';

export const ACCOUNTS_E2E_RNC = '130862346';
const CONFLICT_CEDULA = '00112345673';

export async function seedAccountsUi(sql: PoolClient, tenantId: string, ownerId: string) {
  await sql.query(`UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ADVANCED'),
    status='ACTIVE', trial_ends_at=NULL, current_period_ends_at=now()+interval '1 month' WHERE tenant_id=$1`, [tenantId]);
  await selectSimulation(sql, tenantId, { plan: 'ADVANCED', cycle: 'MONTHLY', status: 'ACTIVE',
    usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } });
  await sql.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [tenantId, ACCOUNTS_E2E_RNC]);
  const policyId = randomUUID();
  await sql.query(`INSERT INTO tenant_policy_versions(id,tenant_id,version,config,config_hash,change_reason)
    SELECT $1,$2,coalesce(max(version),0)+1,'{}'::jsonb,$3,'Política sintética del harness' FROM tenant_policy_versions WHERE tenant_id=$2`,
  [policyId, tenantId, '0'.repeat(64)]);
  await sql.query('UPDATE organizations SET current_policy_version_id=coalesce(current_policy_version_id,$2) WHERE id=$1', [tenantId, policyId]);
  const clientId = randomUUID();
  const branch = (await sql.query<{ id: string }>('SELECT id FROM branches WHERE tenant_id=$1 AND is_main', [tenantId])).rows[0]!;
  await sql.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,
      policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
    SELECT $1,$2,'Lucía','Ahorro','8095550160',$3,$3,now(),'APPROVED','ACTIVE',current_policy_version_id,'{}',$4,$4
      FROM organizations WHERE id=$2`, [clientId, tenantId, ownerId, branch.id]);
  // 163: el titular depositante está identificado con documento.
  await sql.query(`UPDATE clients SET document_type='CEDULA', document_number='40212345678' WHERE tenant_id=$1 AND id=$2`, [tenantId, clientId]);
  await seedCashForDeposits(sql, tenantId, ownerId, branch.id);
  const approverId = randomUUID(), roleId = randomUUID();
  const approver = { username: `aprob-${randomUUID().slice(0, 8)}`, password: `Aprob-${randomUUID()}` };
  await sql.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Aprobadora de cuentas',$2,$3,$4)`,
    [approverId, approver.username, `${approverId}@example.test`, await bcrypt.hash(approver.password, 10)]);
  await sql.query(`INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'ACCOUNTS_APPROVER','Aprobación de cuentas',
    ARRAY['dashboard.view','clients.view','accounts.view','accounts.approve','accounts.reversals.approve','accounts.deposits.approve']::text[])`, [roleId, tenantId]);
  await sql.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)`, [tenantId, approverId, roleId]);
  // Coincidencia objetiva: la ficha laboral del aprobador comparte cédula con otro cliente.
  await sql.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,
      policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
    SELECT $1,$2,'Mario','Coincidencia','8095550161',$3,$3,now(),'APPROVED','ACTIVE',current_policy_version_id,'{}',$4,$4,'CEDULA',$5
      FROM organizations WHERE id=$2`, [randomUUID(), tenantId, ownerId, branch.id, CONFLICT_CEDULA]);
  await sql.query(`INSERT INTO employees(tenant_id,employee_code,user_id,first_name,last_name,document_type,document_number,
      position,hired_on,created_by) VALUES($1,$2,$3,'Aprobadora','De cuentas','CEDULA',$4,'Oficial',CURRENT_DATE,$5)`,
  [tenantId, `EMP-${randomUUID().slice(0, 6)}`, approverId, CONFLICT_CEDULA, ownerId]);
  return { clientId, clientName: 'Lucía Ahorro', conflictClientName: 'Mario Coincidencia', approver };
}

/**
 * Después del COMMIT del tenant: autorización firmada importada por el rol
 * regulatorio (REGULATORY_DATABASE_URL), igual que la plataforma o la
 * herramienta ON_PREMISES. El runtime no tiene EXECUTE sobre la importación.
 */
export async function authorizeAccountsUi(tenantId: string, signer: TestSigner) {
  const installationId = await regulatoryInstallationId();
  const document = authorizationDocument({ tenantId, installationId, signer, legalId: { type: 'RNC', number: ACCOUNTS_E2E_RNC },
    licenseReference: 'LIC-E2E-161' });
  await importVerifiedAuthorization({ tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
    via: 'PLATFORM_API', importedBy: 'platform:e2e-harness' });
}

/** 163: contabilidad, pasivo de depósitos y una jornada abierta del propietario con fondo real. */
async function seedCashForDeposits(sql: PoolClient, tenantId: string, ownerId: string, branchId: string) {
  await seedDefaultAccounting(sql, tenantId, ownerId);
  await sql.query('UPDATE organizations SET cash_module_enabled=true WHERE id=$1', [tenantId]);
  await sql.query(`WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29'),
      created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
        SELECT $1,parent.id,'2920','Depósitos de clientes a la vista','LIABILITY','CREDIT',true,$2 FROM parent RETURNING id)
    INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
      SELECT $1,NULL,'CUSTOMER_DEPOSITS_LIABILITY','DOP',id,'Pasivo de depósitos del harness',$2 FROM created`, [tenantId, ownerId]);
  const register = (await sql.query<{ id: string }>(`SELECT id FROM cash_registers WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
    [tenantId, branchId])).rows[0]!;
  const date = (await sql.query<{ d: string }>(`SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`,
    [tenantId])).rows[0]!.d;
  const session = await openSession(sql, { tenantId, branchId, registerId: register.id, actorId: ownerId, responsibleUserId: ownerId,
    currency: 'DOP', operationalDate: date, openingAmount: 2000, idempotencyKey: randomUUID(),
    sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}` });
  const notes = (await sql.query<{ id: string; face: string }>(`SELECT id, face_value::text AS face FROM currency_denominations
    WHERE currency='DOP' AND face_value IN (500, 100)`)).rows;
  await recordDenominationMovements(sql, { tenantId, branchId, cashRegisterId: register.id, cashSessionId: session.id,
    cashierUserId: ownerId, currency: 'DOP', direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
    operationalDate: date, actorId: ownerId,
    lines: notes.map(note => ({ denominationId: note.id, quantity: note.face === '500.00' ? 2 : 10 })) });
}
