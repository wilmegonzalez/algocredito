import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { cashHandoffRemaining, returnCustodyForSession, sessionHandoffState } from '../src/modules/cash/cash-handoff.js';

test('la devolución pendiente usa la misma diferencia no compensada que el cierre definitivo', async () => {
  const client = (amount: string) => ({ query: async (_sql: string, params: string[]) => {
    assert.deepEqual(params, ['tenant', 'closure']);
    return { rows: [{ amount }] };
  } }) as unknown as PoolClient;
  assert.equal(await cashHandoffRemaining(client('-500'), 'tenant', '4000', 'closure'), 350000n);
  assert.equal(await cashHandoffRemaining(client('500'), 'tenant', '4000', 'closure'), 450000n);
  assert.equal(await cashHandoffRemaining(client('-500'), 'tenant', '500', 'closure'), 0n);
  assert.equal(await cashHandoffRemaining(client('0'), 'tenant', '4000', 'closure'), 400000n);
});

test('resolver una devolución conserva el origen explícito incluso si requiere reapertura', async () => {
  const original = { id: 'custody-original', status: 'SUBMITTED', officer_name: 'Oficial' };
  const client = { query: async (sql: string, args: string[]) => {
    assert.match(sql, /d\.delivery_type = 'OPENING'/);
    assert.match(sql, /d\.status = 'CONFIRMED'/);
    assert.match(sql, /NOT EXISTS/);
    assert.match(sql, /FOR UPDATE OF c/);
    assert.deepEqual(args, ['tenant','session','branch','DOP','officer']);
    return { rows: [original] };
  } } as unknown as PoolClient;
  assert.deepEqual(await returnCustodyForSession(client, 'tenant',
    {id:'session', branch_id:'branch', currency:'DOP', opened_by:'officer'}, true), original);
});

test('el estado de entrega distingue pendientes y devolución confirmada por los dos circuitos', async () => {
  const pending = { id: 'delivery', registeredByUserId: 'cashier' };
  let query = 0;
  const client = { query: async (sql: string, args: string[]) => {
    assert.deepEqual(args, ['tenant', 'session']);
    if (++query === 1) {
      assert.match(sql, /PENDING_CONFIRMATION/);
      return { rows: [pending] };
    }
    assert.match(sql, /CASHIER_TO_OFFICER/);
    assert.match(sql, /'RECEIVED','RECONCILED'/);
    assert.match(sql, /'REQUESTED','APPROVED','DISPATCHED'/);
    return { rows: [{ pendingTransfer: false, confirmedReturn: true }] };
  } } as unknown as PoolClient;
  assert.deepEqual(await sessionHandoffState(client, 'tenant', 'session'), {
    pendingDelivery: pending, pendingTransfer: false, confirmedReturn: true
  });
});

test('la elegibilidad operativa no depende del rol presentado y no acepta ausencia de nombramiento', async () => {
  const { eligibleCashParticipants, participantKey } = await import('../src/modules/cash/cash-operational-eligibility.js');
  const client = { query: async (sql: string, args: unknown[]) => {
    assert.doesNotMatch(sql, /membership_roles|role_id|is_primary|JOIN roles/);
    assert.match(sql, /m\.is_active/);
    assert.match(sql, /u\.is_active/);
    assert.match(sql, /f\.function_code=\$3/);
    assert.match(sql, /f\.branch_id=c\.branch_id/);
    assert.match(sql, /f\.effective_until >= \$2::date/);
    assert.doesNotMatch(sql, /OR NOT EXISTS/);
    assert.deepEqual(args.slice(0,3), ['tenant','2026-12-13','CASHIER']);
    return { rows: [{userId:'cajero',branchId:'branch'}] };
  } } as unknown as PoolClient;
  const result = await eligibleCashParticipants(client,'tenant','2026-12-13','CASHIER',
    [{userId:'cajero',branchId:'branch'},{userId:'general',branchId:'branch'}]);
  assert.deepEqual([...result], [participantKey('cajero','branch')]);
});

test('un día atrasado se conserva para resolverlo pero no habilita fondos nuevos', async () => {
  const { assertVaultDayOpen } = await import('../src/modules/cash/cash-vault-day.service.js');
  const client = { query: async () => ({ rows: [{businessDate: '2026-12-12', status:'OPEN'}] }) } as unknown as PoolClient;
  await assertVaultDayOpen(client,'tenant','vault');
  await assert.rejects(assertVaultDayOpen(client,'tenant','vault','2026-12-13'),
    (err: any) => err.code === 'CASH_VAULT_DAY_STALE');
  await assertVaultDayOpen(client,'tenant','vault','2026-12-12');
});

test('las entregas ordinarias son locales; el traslado entre bóvedas conserva su circuito propio', async () => {
  const { cashTransferRequestSchema } = await import('../src/modules/cash/cash.schemas.js');
  const { randomUUID } = await import('node:crypto');
  const base = {sourceBranchId:randomUUID(),destinationBranchId:randomUUID(),senderUserId:randomUUID(),
    receiverUserId:randomUUID(),cashRegisterId:randomUUID(),amount:100,reason:'Prueba',evidenceUrls:[],idempotencyKey:randomUUID()};
  for (const transferType of ['OFFICER_TO_CASHIER','CASHIER_TO_OFFICER','OFFICER_TO_VAULT','VAULT_TO_OFFICER']) {
    assert.equal(cashTransferRequestSchema.safeParse({...base,transferType}).success,false);
    assert.equal(cashTransferRequestSchema.safeParse({...base,transferType,destinationBranchId:base.sourceBranchId}).success,true);
  }
  assert.equal(cashTransferRequestSchema.safeParse({...base,transferType:'VAULT_TO_VAULT'}).success,true);
});

test('administrar una bóveda exige permiso y nombramiento operativo; el titular comprobado conserva su contrato', async () => {
  const { assertEligibleVaultOperator } = await import('../src/modules/cash/cash-operational-eligibility.js');
  const base = {tenantId:'tenant',userId:'officer',branchId:'branch',vaultId:'vault',operationalDate:'2026-12-13',
    isTenantOwner:false,hasManagePermission:true};
  const client = {query:async (sql:string) => ({rows:sql.includes('cash_officer_assignments')
    ? [{officerUserId:'officer'}] : [{userId:'officer',branchId:'branch'}]})} as unknown as PoolClient;
  await assertEligibleVaultOperator(client,base);
  await assert.rejects(assertEligibleVaultOperator(client,{...base,hasManagePermission:false}),
    (error:any)=>error.code==='CASH_VAULT_DAY_DENIED');
  const nobody={query:async()=>({rows:[]})} as unknown as PoolClient;
  await assert.rejects(assertEligibleVaultOperator(nobody,base),
    (error:any)=>error.code==='CASH_OFFICER_VAULT_ASSIGNMENT_REQUIRED');
  await assertEligibleVaultOperator(nobody,{...base,isTenantOwner:true});
});

test('cambiar la función desde Equipo no abandona una asignación física de caja o bóveda', async () => {
  const { transition } = await import('../src/modules/users/operational-functions.repository.js');
  let reads=0;
  const client = {query:async (sql:string) => {
    if (++reads===1) return {rows:[{id:'assignment',functionCode:'CASHIER',branchId:'branch',effectiveFrom:'2026-01-01',effectiveUntil:null}]};
    assert.match(sql,/cash_register_assignments/);
    assert.match(sql,/cash_officer_assignments/);
    assert.doesNotMatch(sql,/UPDATE|DELETE|INSERT/);
    return {rows:[{}],rowCount:1};
  }} as unknown as PoolClient;
  await assert.rejects(transition(client,{tenantId:'tenant',userId:'person',functionCode:'GENERAL',
    effectiveFrom:'2026-12-13',actorId:'owner',reason:'Cambio de función'}),
    (e:any)=>e.code==='CASH_OPERATIONAL_ASSIGNMENT_PENDING');
  assert.equal(reads,2);
});
