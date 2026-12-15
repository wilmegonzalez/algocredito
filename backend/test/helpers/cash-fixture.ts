import { moneyToMinor } from '../../src/shared/money.js';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { BranchContext } from '../../src/shared/types.js';
import { runWithBranchContext } from '../../src/core/database/branch-request-context.js';
import { seedDefaultAccounting } from '../../src/modules/accounting/accounting.repository.js';
import { assign as assignFunction } from '../../src/modules/users/operational-functions.repository.js';

/**
 * Una empresa con bóveda, caja y gente, lista para operar.
 *
 * Las pruebas de caja no pueden envolverse en una transacción propia: los
 * servicios abren su propia conexión con `withTenant`, de modo que lo que
 * escriben queda fuera del alcance de un ROLLBACK del test. Por eso cada
 * prueba siembra su empresa y la borra al terminar con `purgeTenant`.
 */

export interface CashFixture {
  tenantId: string;
  branchId: string;
  registerId: string;
  currency: string;
  ownerId: string;
  officerId: string;
  cashierId: string;
  denominations: Map<string, string>;
  /** Política vigente de la empresa: la piden clientes y préstamos. */
  policyVersionId: string;
  branchContext: BranchContext;
}

/** Petición falsa con lo único que los servicios leen de ella. */
export function fakeRequest(
  fixture: CashFixture,
  userId: string,
  options: {
    role?: 'OWNER' | 'CUSTOM';
    permissions?: string[];
    body?: unknown;
    params?: Record<string, string>;
  } = {}
) {
  return {
    auth: {
      tenantId: fixture.tenantId,
      userId,
      role: options.role ?? 'CUSTOM',
      isTenantOwner: userId === fixture.ownerId && options.role === 'OWNER',
      permissions: options.permissions ?? []
    },
    branchContext: fixture.branchContext,
    body: options.body ?? {},
    params: options.params ?? {}
  } as never;
}

/** Ejecuta un servicio con el contexto de sucursal que espera la RLS. */
export function withBranch<T>(fixture: CashFixture, work: () => Promise<T>): Promise<T> {
  return runWithBranchContext(fixture.branchContext, work);
}

export async function seedCashTenant(
  client: PoolClient,
  options: { label: string; cashFunctions?: boolean }
): Promise<CashFixture> {
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const officerId = randomUUID();
  const cashierId = randomUUID();
  const ownerRole = randomUUID();
  const officerRole = randomUUID();
  const cashierRole = randomUUID();

  await client.query(
    `INSERT INTO organizations (id,name,slug,currency,timezone)
     VALUES ($1,$2,$3,'DOP','America/Santo_Domingo')`,
    [tenantId, options.label, `${options.label.toLowerCase()}-${suffix}`]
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
     VALUES ($1,'Propietario',$2,$3,'integration-test'),
            ($4,'Oficial',$5,$6,'integration-test'),
            ($7,'Cajero',$8,$9,'integration-test')`,
    [
      ownerId, `owner-${suffix}`, `owner-${suffix}@example.test`,
      officerId, `officer-${suffix}`, `officer-${suffix}@example.test`,
      cashierId, `cashier-${suffix}`, `cashier-${suffix}@example.test`
    ]
  );
  await client.query(
    `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
     VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
            ($3,$2,'CASH_OFFICER','Oficial de caja',
             ARRAY['cash.view','cash.vault.manage','cash.custody.open',
                   'cash.sessions.fund']::text[],true,false),
            ($4,$2,'CASHIER','Cajero',
             ARRAY['cash.view','cash.sessions.operate',
                   'cash.movements.create']::text[],true,false)`,
    [ownerRole, tenantId, officerRole, cashierRole]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id,user_id,role,role_id)
     VALUES ($1,$2,'OWNER',$3),($1,$4,'CUSTOM',$5),($1,$6,'CUSTOM',$7)`,
    [tenantId, ownerId, ownerRole, officerId, officerRole, cashierId, cashierRole]
  );

  /*
   * Política vigente.
   *
   * La crea el alta de empresa en la aplicación, no el INSERT en
   * `organizations`, y sin ella no se puede sembrar ni un cliente: su
   * `policy_version_id` es obligatorio a propósito, para que toda decisión
   * quede atada a las reglas que estaban en vigor cuando se tomó.
   */
  const policyVersionId = randomUUID();
  await client.query(
    `INSERT INTO tenant_policy_versions (
       id, tenant_id, version, config, config_hash, change_reason
     ) VALUES ($1,$2,1,'{}'::jsonb,$3,'Política sembrada para pruebas')`,
    [policyVersionId, tenantId, '0'.repeat(64)]
  );
  await client.query(
    'UPDATE organizations SET current_policy_version_id = $2 WHERE id = $1',
    [tenantId, policyVersionId]
  );

  /*
   * Plan de cuentas y mapeos, como en el alta real.
   *
   * Sin ellos toda operación contable de las pruebas caía en la cola de
   * «sin mapear» y ninguna afirmaba qué cuentas se movían: un PASS que no
   * contabilizaba. Y Caja activa: el módulo es capacidad de empresa y cada
   * servicio mutable la exige.
   */
  await seedDefaultAccounting(client, tenantId, ownerId);
  await client.query(
    'UPDATE organizations SET cash_module_enabled = true WHERE id = $1',
    [tenantId]
  );

  const branch = await client.query(
    'SELECT id, code, name FROM branches WHERE tenant_id=$1 AND is_main=true',
    [tenantId]
  );
  const branchId = branch.rows[0].id as string;
  if (options.cashFunctions) {
    for (const [userId, functionCode] of [[officerId, 'CASH_OFFICER'], [cashierId, 'CASHIER']] as const) {
      await assignFunction(client, { tenantId, userId, functionCode, branchId,
        effectiveFrom: '2025-01-01', reason: 'Nombramiento operativo de prueba', actorId: ownerId });
    }
  }
  const register = await client.query(
    `SELECT id, currency FROM cash_registers
      WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
    [tenantId, branchId]
  );
  const currency = register.rows[0].currency as string;

  const catalogo = await client.query(
    `SELECT id, face_value::text AS "faceValue"
       FROM currency_denominations WHERE currency=$1`,
    [currency]
  );
  const denominations = new Map<string, string>(
    catalogo.rows.map((row: { faceValue: string; id: string }) => [row.faceValue, row.id])
  );

  return {
    tenantId,
    branchId,
    registerId: register.rows[0].id as string,
    currency,
    ownerId,
    officerId,
    cashierId,
    denominations,
    policyVersionId,
    branchContext: {
      mode: 'ALL',
      branchId: null,
      canViewAll: true,
      allowedBranchIds: [branchId],
      branches: [{
        id: branchId,
        code: branch.rows[0].code,
        name: branch.rows[0].name,
        isMain: true,
        isPrimary: true
      }]
    }
  };
}

/** Atajo: denominación por valor facial, para escribir desgloses legibles. */
export function note(fixture: CashFixture, faceValue: string, quantity: number) {
  const denominationId = fixture.denominations.get(faceValue);
  if (!denominationId) throw new Error(`Falta la denominación ${faceValue}`);
  return { denominationId, quantity };
}

/** Synthetic tender/count using the existing currency catalog, never invented denominations. */
export function physicalCashLines(fixture: CashFixture, amount: string | number) {
  let remaining = moneyToMinor(amount);
  const result: Array<{ denominationId: string; quantity: number }> = [];
  const faces = [...fixture.denominations].map(([face, id]) => ({ value: moneyToMinor(face), id }))
    .sort((a, b) => a.value > b.value ? -1 : a.value < b.value ? 1 : 0);
  for (const face of faces) {
    const quantity = remaining / face.value;
    if (quantity) { result.push({ denominationId: face.id, quantity: Number(quantity) }); remaining %= face.value; }
  }
  if (remaining) throw new Error('Importe fixture no representable con denominaciones reales; usar método bancario.');
  return result;
}
