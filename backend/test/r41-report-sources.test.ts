import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import type { BranchContext } from '../src/shared/types.js';
import { readBankReconciliationReport } from '../src/modules/reports/report-bank-source.js';
import { readClientRegistrations } from '../src/modules/reports/report-client-registrations.js';
import { readCollectionCohorts } from '../src/modules/reports/report-collection-cohorts.js';
import { readPortfolioSnapshotComparison } from '../src/modules/reports/report-snapshot-source.js';
import { readCollectionActionActivity, readCollectionActionRecovery, readCollectionGoalReport } from '../src/modules/reports/report-goals-source.js';
import { readOperationalSummary } from '../src/modules/reports/report-operational-summary.js';
import { readProvisionBalance } from '../src/modules/reports/report-provision-balance.js';
import { readDepositConcentration, readSavingsBalanceHistory, readSavingsInterestActivity } from '../src/modules/reports/report-savings-source.js';

const tenant = '11111111-1111-4111-8111-111111111111';
const branchId = '22222222-2222-4222-8222-222222222222';
const actor = '33333333-3333-4333-8333-333333333333';
const filters = { from: '2026-11-01', to: '2026-11-21', operationalDate: '2026-11-30',
  assignedOnly: false, currentUserId: actor, productId: '', status: '', userId: '', clientId: '',
  search: '', branchId };

function queryClient(query: (sql: string, args: unknown[]) => { rows: Record<string, unknown>[] }) {
  return { async query(sql: string, args: unknown[]) { return query(sql, args); } } as unknown as PoolClient;
}

test('captaciones liga dos cortes a la sucursal inmutable y conserva el inicio desconocido', async () => {
  const rows = [{ currency: 'DOP', initialBalance: null, finalBalance: '250.19', growth: null, change: null,
    firstDay: '2026-11-10', __total: 1 }];
  const client = queryClient((sql, args) => {
    assert.deepEqual(args, [tenant, filters.from, filters.to, branchId, 10, 0]);
    assert.match(sql, /a\.branch_id=\$4/);
    assert.match(sql, /operational_date<=\$3::date/);
    assert.match(sql, /p.regulatory_class='DEPOSIT_TAKING'/);
    assert.match(sql, /CASE WHEN m\.opening>0/);
    return { rows };
  });
  const result = await readSavingsBalanceHistory(client, tenant, filters, 1, 10);
  assert.deepEqual(result.rows[0], { currency: 'DOP', initialBalance: null, finalBalance: '250.19',
    growth: null, change: null, firstDay: '2026-11-10' });
  await assert.rejects(readSavingsBalanceHistory(client, tenant, { ...filters, to: '2026-12-01' }, 1, 10), { status: 422 });
});

test('gestiones conserva el autor y separa el alcance de cartera vigente', async () => {
  const client = queryClient((sql, args) => {
    assert.match(sql, /a\.recorded_by/);
    assert.match(sql, /date_trunc\('month',a\.operational_date::timestamp\)/);
    assert.match(sql, /a\.servicing_branch_id=\$4 AND l\.servicing_branch_id=\$4/);
    assert.match(sql, /NOT \$7::boolean OR l\.assigned_to=\$8/);
    assert.doesNotMatch(sql, /a\.(notes|evidence|latitude|longitude)|FROM payments/);
    assert.equal(args[7], actor);
    return { rows: [{ actionType: 'CALL', collector: 'Sintético', branch: 'Centro', actions: 3, loans: 2, __total: 1 }] };
  });
  const result = await readCollectionActionActivity(client, tenant, { ...filters, assignedOnly: true }, 1, 10);
  assert.equal(result.total, 1);
  assert.equal(result.rows[0]?.actionType, 'Llamada');
});

test('el puente de provisiones deja en blanco la apertura sin cobertura y conserva el movimiento', async () => {
  const client = queryClient((sql, args) => {
    assert.match(sql, /role_code='CREDIT_LOSS_ALLOWANCE'/);
    assert.match(sql, /a\.status='COMPLETED'/);
    assert.match(sql, /CASE WHEN b\.start_at<\$2::date OR b\.adopted_opening THEN b\.opening END/);
    assert.match(sql, /e\.entry_kind='POSTING'/);
    assert.match(sql, /NOT p\.linked/);
    assert.match(sql, /b\.activity-b\.unlinked AS "linkedActivity"/);
    assert.match(sql, /x\.journal_entry_id=e\.id/);
    assert.deepEqual(args, [tenant, filters.from, filters.to, 10, 0]);
    return { rows: [{ account: '1395', currency: 'DOP', opening: null, activity: '20.25', closing: '90.75', __total: 1 }] };
  });
  const result = await readProvisionBalance(client, tenant, filters, 1, 10);
  assert.equal(result.rows[0]?.opening, null);
  assert.equal(result.rows[0]?.activity, '20.25');
});

test('la conciliación 221 limita las decisiones por fecha local y conserva el contrato previo', async () => {
  for (const matches of [true, false]) {
    const client = queryClient((sql, args) => {
      if (sql.includes('to_regclass')) return { rows: [{ available: matches, matches }] };
      assert.deepEqual(args, [tenant, filters.from, filters.to, branchId, '', 10, 0]);
      assert.equal(sql.includes('Historial de conciliación'), matches);
      assert.equal(sql.includes('WHERE e.tenant_id=$1 AND e.created_at<b.observed_before'), matches);
      assert.match(sql, /r\.closed_at<b\.observed_before/);
      assert.match(sql, /file\.created_at<b\.observed_before/);
      assert.match(sql, /e\.posted_at<b\.observed_before/);
      assert.equal(sql.includes("e.day BETWEEN $2::date AND $3::date"), matches);
      return { rows: [] };
    });
    const report = await readBankReconciliationReport(client, tenant, filters, 1, 10);
    assert.equal(report.total, 0);
    assert.equal(report.summary.some(item => item.value === 'Requiere el candidato 221'), !matches);
    assert.equal(report.summary.some(item => item.label === 'Partidas bancarias pendientes'), matches);
  }
});

test('el resumen no consulta agregados de Ahorros, Caja o Contabilidad sin los permisos aplicables', async () => {
  const client = queryClient(sql => {
    assert.match(sql, /FROM metrics/);
    return { rows: [{ metric: 'Cobrado en el período', currency: 'DOP', amount: '71.18', _total: 1 }] };
  });
  const scope: BranchContext = { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] };
  const data = await readOperationalSummary(client, {
    tenantId: tenant, userId: actor, role: 'ADMIN', roleCode: 'CUSTOM', permissions: ['reports.view', 'accounting.view']
  }, scope, { ...filters, branchId: '' }, 1, 10);
  assert.deepEqual(data.rows[0], { metric: 'Cobrado en el período', currency: 'DOP', amount: '71.18',
    measuredAt: '2026-11-01 a 2026-11-21' });
});

test('concentración aplica la visibilidad antes de calcular el denominador por moneda', async () => {
  const client = queryClient((sql, args) => {
    assert.ok(sql.indexOf('NOT c.is_anonymized') < sql.indexOf('OVER (PARTITION BY currency)'));
    assert.match(sql, /\(\$5::boolean OR NOT c\.is_archived\)/);
    if (sql.includes('FROM ordered')) {
      assert.deepEqual(args, [tenant, branchId, false, actor, false]);
      assert.match(sql, /position<=5/);
      return { rows: [{ currency: 'DOP', balance: '200', topOne: '100.00', topFive: '100.00' }] };
    }
    assert.deepEqual(args, [tenant, branchId, false, actor, false, 10, 0]);
    return { rows: [{ holder: 'Visible', currency: 'DOP', balance: '200', share: '100', __total: 1 }] };
  });
  const report = await readDepositConcentration(client, tenant, filters, 1, 10);
  assert.equal(report.rows[0]?.share, '100');
  assert.equal(report.summary[2]?.value, '100.00%');
});

test('el histórico de altas reconstruye la sucursal en ambos cortes, conservando el alcance vigente', async () => {
  const scope: BranchContext = { mode: 'BRANCH', branchId, canViewAll: false, allowedBranchIds: [branchId], branches: [] };
  const client = queryClient((sql, args) => {
    assert.deepEqual(args, [tenant, filters.from, filters.to, branchId, true, actor, false, [branchId], 10, 0]);
    assert.match(sql, /t\.effective_date<\$2::date/);
    assert.match(sql, /t\.effective_date<=\$3::date/);
    assert.match(sql, /first_move\.previous_branch_id/);
    assert.match(sql, /c\.servicing_branch_id=ANY\(\$8\)/);
    assert.match(sql, /NOT c\.is_anonymized/);
    assert.match(sql, /l\.tenant_id=c\.tenant_id/);
    return { rows: [{ branch: 'Centro', opening: 20, registrations: 3, closing: 23, growth: '15.00',
      __total: 2, __opening: 25, __added: 4, __closing: 29 }] };
  });
  const report = await readClientRegistrations(client, tenant, scope, { ...filters, assignedOnly: true }, 1, 10);
  assert.equal(report.rows[0]?.closing, 23);
  assert.equal(report.summary[3]?.value, 29);
  await assert.rejects(readClientRegistrations(client, tenant, scope, { ...filters, to: '2026-12-01' }, 1, 10), { status: 422 });
});

test('las metas y cohortes muestran alcance y momentos registrados sin recalcular sus resultados', async () => {
  const measuredAt = '2026-11-01 03:00:00 UTC';
  const client = queryClient(sql => {
    if (sql.includes('to_regclass')) return { rows: [{ available: true }] };
    if (sql.includes('FROM report_collection_results')) {
      assert.match(sql, /sum\(r\.principal\) FILTER \(WHERE NOT r\.incomplete\)/);
      assert.match(sql, /opening\.boundary_date\)=\(r\.tenant_id,r\.opens_on\)/);
      assert.match(sql, /closing\.boundary_date\)=\(r\.tenant_id,r\.closes_on\)/);
      return { rows: [{ openingObservedAt: measuredAt, closingObservedAt: '2026-12-01 03:00:00 UTC', __total: 1 }] };
    }
    assert.match(sql, /collection_goal_branch_scopes/);
    assert.match(sql, /g\.scope_user_id/);
    assert.match(sql, /s\.calculated_at AT TIME ZONE 'UTC'/);
    return { rows: [{ metric: 'TOTAL_COLLECTED', scopeType: 'COLLECTOR', scopeBranches: 'Centro',
      scopeUser: 'Gestor sintético', measuredAt, target: '10.00', actual: '5.00', final: true, __total: 1 }] };
  });
  const goals = await readCollectionGoalReport(client, tenant, filters, 1, 10);
  assert.equal(goals.rows[0]?.scopeType, 'Gestor');
  assert.equal(goals.rows[0]?.percentage, 50);
  assert.equal(goals.rows[0]?.measuredAt, measuredAt);
  const cohorts = await readCollectionCohorts(client, tenant, filters, 1, 10);
  assert.equal(cohorts.rows[0]?.openingObservedAt, measuredAt);
});

test('compara prestatarios únicos observados con la misma autorización de ambos cortes', async () => {
  const client = queryClient((sql, args) => {
    if (sql.includes("FROM portfolio_aging_snapshot_runs\n    WHERE")) {
      return { rows: [{ date: filters.from }, { date: filters.to }] };
    }
    assert.equal(args[0], tenant);
    assert.equal(args[6], true);
    if (sql.includes('AS opening,')) {
      assert.match(sql, /count\(DISTINCT client_id\)/);
      return { rows: [{ opening: 2, closing: 3 }] };
    }
    return { rows: [{ currency: 'DOP', openingBorrowers: 2, closingBorrowers: 3, __total: 1 }] };
  });
  const report = await readPortfolioSnapshotComparison(client, tenant, { ...filters, assignedOnly: true }, 1, 10, false);
  assert.deepEqual(report.summary.map(item => item.value), [2, 2, 3]);
});

test('el resumen usa los cortes pedidos y omite aperturas de captaciones incompletas', async () => {
  const client = queryClient((sql, args) => {
    if (sql.includes('FROM metrics')) return { rows: [] };
    assert.match(sql, /FROM customer_account_movements/);
    if (args[1] === filters.operationalDate) {
      return { rows: [{ currency: 'DOP', finalBalance: '200.30', __total: 1 }] };
    }
    assert.deepEqual(args, [tenant, filters.from, filters.to, branchId, null, 0]);
    return { rows: [{ currency: 'DOP', initialBalance: '30.00', finalBalance: '70.20', __total: 2 },
      { currency: 'DOP', initialBalance: null, finalBalance: '100.10' }] };
  });
  const scope: BranchContext = { mode: 'BRANCH', branchId, canViewAll: false, allowedBranchIds: [branchId], branches: [] };
  const report = await readOperationalSummary(client, {
    tenantId: tenant, userId: actor, role: 'ADMIN', roleCode: 'CUSTOM', permissions: ['reports.view', 'accounts.view']
  }, scope, filters, 1, 10);
  const historic = report.rows.filter(row => row.metric === 'Saldo histórico de captaciones');
  assert.deepEqual(historic, [{ metric: 'Saldo histórico de captaciones', currency: 'DOP',
    measuredAt: filters.to, amount: '170.30' }]);
});


test('el reporte de intereses distingue el reverso del devengo del reverso de acreditación', async () => {
  const client = queryClient((sql, args) => {
    if (sql.includes('to_regclass')) return { rows: [{ installed: false }] };
    assert.match(sql, /reversal\.reversal_of_event_id=d\.accounting_event_id/);
    if (sql.includes('least($2::date,$3::date)')) {
      assert.deepEqual(args, [tenant, filters.to, filters.operationalDate, branchId, false, actor]);
      return { rows: [{ currency: 'DOP', amount: '4.00' }] };
    }
    assert.match(sql, /part='ACCRUAL_REVERSED'\),0\) AS "netAccrued"/);
    assert.match(sql, /part='REVERSED'\),0\) AS "netCredited"/);
    assert.deepEqual(args, [tenant, filters.from, filters.to, branchId, false, actor, 10, 0]);
    return { rows: [{ accrued: '18.00', reversedAccrual: '4.00', netAccrued: '14.00',
      credited: '12.00', reversed: '2.00', netCredited: '10.00', __total: 1 }] };
  });
  const report = await readSavingsInterestActivity(client, tenant, filters, 1, 10);
  assert.equal(report.rows[0]?.netAccrued, '14.00');
  assert.equal(report.rows[0]?.netCredited, '10.00');
  assert.equal(report.summary[0]?.value, '4.00');
});


test('el reporte 27 incorpora reservas verificables sin descontarlas dos veces del pasivo', async () => {
  const client = queryClient((sql, args) => {
    if (sql.includes('to_regclass')) return { rows: [{ installed: sql.includes('reservations_225') }] };
    if (sql.includes('FROM external_interest_reservations_225 r')) {
      assert.match(sql, /least\(r.expires_at,r.released_at\)>=c.instant/);
      assert.match(sql, /r.branch_id=\$4/);
      assert.match(sql, /r.tenant_id=\$1/);
      assert.deepEqual(args, [tenant, filters.to, filters.operationalDate, branchId, true, actor]);
      return { rows: [{ currency: 'DOP', amount: '3.40' }] };
    }
    if (sql.includes('least($2::date,$3::date)')) return { rows: [{ currency: 'DOP', amount: '7.00' }] };
    return { rows: [] };
  });
  const report = await readSavingsInterestActivity(client, tenant, { ...filters, assignedOnly: true }, 1, 10);
  assert.deepEqual(report.summary.slice(0, 2), [
    { label: 'Interés pendiente de acreditar al corte', value: '7.00', currency: 'DOP', type: 'money' },
    { label: 'Interés reservado al corte', value: '3.40', currency: 'DOP', type: 'money' }
  ]);
  assert.match(String(report.summary[2]?.value), /Efectivo y transferencia bloqueados/);
});


test('el reporte 27 concilia un pago externo, su restitución y su retención por moneda sin restar la reserva', async () => {
  const client = queryClient((sql) => {
    if (sql.includes('to_regclass')) return { rows: [{ installed: true }] };
    if (sql.includes('FROM external_interest_reservations_225 r')) {
      assert.match(sql, /p.recorded_at<c.instant/);
      return { rows: [{ currency: 'USD', amount: '2.50' }] };
    }
    if (sql.includes('AS net_returned')) {
      assert.match(sql, /p.operational_date BETWEEN/);
      return { rows: [{ currency: 'USD', paid:'75.00', returned:'15.00', net:'67.50', net_returned:'13.50',
        withheld:'7.50', withheld_returned:'1.50' }] };
    }
    if (sql.includes("CASE WHEN p.kind='PAYMENT' THEN p.gross")) return { rows: [{ currency:'USD', amount:'60.00' }] };
    if (sql.includes('least($2::date,$3::date)')) return { rows: [{ currency:'USD', amount:'123.45' }] };
    return { rows: [] };
  });
  const report = await readSavingsInterestActivity(client,tenant,filters,1,10);
  assert.deepEqual(report.summary.slice(0,8).map(item => [item.label,item.value,item.currency]),[
    ['Interés pendiente de acreditar al corte','63.45','USD'],['Interés reservado al corte','2.50','USD'],
    ['Pago bruto en efectivo','75.00','USD'],['Retención aplicada','7.50','USD'],['Efectivo entregado','67.50','USD'],
    ['Bruto revertido','15.00','USD'],['Retención revertida','1.50','USD'],['Efectivo restituido','13.50','USD']
  ]);
});

test('el reporte 27 separa las transferencias simuladas y calcula el pendiente incluyendo los dos canales', async () => {
  const client=queryClient(sql=>{
    if(sql.includes('to_regclass')) return {rows:[{installed:true}]};
    if(sql.includes('monthly_facts')) {
      assert.match(sql, /FROM interest_bank_facts_227/);
      assert.match(sql, /part='BANK_PAYMENT_GROSS'/);
      assert.match(sql, /part IN \('CASH_RETURN_GROSS','BANK_RETURN_GROSS'\)/);
      return {rows:[{month:'2026-11-01',currency:'USD',bankGross:'35.00',externalReturned:'10.00',__total:1}]};
    }
    if(sql.includes('FROM external_interest_reservations_225 r')) {
      assert.match(sql,/b\.hold_ended_at/);
      return {rows:[{currency:'USD',amount:'5.00'}]};
    }
    if(sql.includes('AS net_returned')) {
      assert.match(sql,/FROM interest_bank_facts_227/);
      return {rows:[{channel:'BANK',currency:'USD',paid:'35.00',returned:'10.00',net:'31.50',net_returned:'9.00',
        withheld:'3.50',withheld_returned:'1.00'}]};
    }
    if(sql.includes("CASE WHEN p.kind='PAYMENT' THEN p.gross")) return {rows:[{currency:'USD',amount:'33.00'}]};
    if(sql.includes('least($2::date,$3::date)')) return {rows:[{currency:'USD',amount:'100.00'}]};
    return {rows:[]};
  });
  const report=await readSavingsInterestActivity(client,tenant,filters,1,10);
  assert.equal(report.rows[0]?.bankGross, '35.00');
  assert.equal(report.rows[0]?.externalReturned, '10.00');
  assert.deepEqual(report.summary.slice(0,4).map(item=>[item.label,item.value]),[
    ['Interés pendiente de acreditar al corte','67.00'],['Interés reservado al corte','5.00'],
    ['Bruto bancario simulado','35.00'],['Retención bancaria aplicada','3.50']
  ]);
});

test('la recuperación por gestión usa vínculos persistidos y separa las anulaciones por moneda', async () => {
  const client = queryClient((sql, args) => {
    if (sql.includes('to_regclass')) return { rows: [{ available: true }] };
    assert.match(sql, /\(p\.tenant_id,p\.id\)=\(r\.tenant_id,r\.payment_id\)/);
    assert.match(sql, /\(a\.tenant_id,a\.id\)=\(r\.tenant_id,r\.action_id\)/);
    assert.match(sql, /GROUP BY period,.*p\.currency/);
    assert.match(sql, /FILTER \(WHERE p\.status='VOIDED'\)/);
    assert.deepEqual(args, [tenant, filters.from, filters.to, branchId, null, null, true, actor, 10, 0]);
    return { rows: [{ currency: 'DOP', confirmed: '10.00', voided: '4.00', __total: 1 }] };
  });
  const result = await readCollectionActionRecovery(client, tenant, { ...filters, assignedOnly: true }, 1, 10);
  assert.deepEqual(result.rows[0], { currency: 'DOP', confirmed: '10.00', voided: '4.00' });
  const empty = await readCollectionActionRecovery(queryClient(() => ({ rows: [{ available: false }] })), tenant, filters, 1, 10);
  assert.equal(empty.total, 0);
  assert.match(String(empty.summary[0]?.value), /228/);
});

test('la concentración agrupada solo usa versiones aprobadas y separa titulares sin grupo', async () => {
  const client = queryClient((sql, args) => {
    if (sql.includes('to_regclass')) return { rows: [{ available: true }] };
    assert.match(sql, /status='APPROVED' AND valid_from<=\$6::date/);
    assert.match(sql, /g\.valid_until IS NULL OR g\.valid_until>\$6::date/);
    assert.match(sql, /coalesce\('G:'\|\|g\.group_id::text,'C:'\|\|c\.id::text\)/);
    assert.deepEqual(args.slice(0, 6), [tenant, branchId, false, actor, false, filters.operationalDate]);
    if (sql.includes('FROM ordered')) return { rows: [{ currency: 'DOP', balance: '80.00', topOne: '75.00', topFive: '100.00' }] };
    return { rows: [{ holder: 'Grupo sintético', currency: 'DOP', balance: '60.00', __total: 2 }] };
  });
  const result = await readDepositConcentration(client, tenant, filters, 1, 10, true);
  assert.equal(result.rows[0]?.holder, 'Grupo sintético');
  assert.equal(result.summary[1]?.value, '75.00%');
});

test('la captura 228 conserva cartera y mayor en la misma lectura y admite saldos del mayor sin cartera', async () => {
  const { recordPortfolioObservation } = await import('../src/modules/reports/report-portfolio-capture.js');
  const queries: string[] = [];
  const client = queryClient(sql => {
    queries.push(sql);
    if (sql.includes('INSERT INTO report_portfolio_captures')) return { rows: [{ id: 'capture', date: filters.to }] };
    if (sql.includes('to_regclass')) return { rows: [{ available: true }] };
    if (sql.includes('INSERT INTO report_portfolio_capture_loans')) return { rows: [{ date: filters.to }] };
    return { rows: [] };
  });
  assert.equal(await recordPortfolioObservation(client, tenant), true);
  const sharedSnapshot = queries.find(sql => sql.includes('INSERT INTO report_portfolio_capture_loans'))!;
  assert.match(sharedSnapshot, /INSERT INTO report_portfolio_capture_principal_gl/);
  assert.match(sharedSnapshot, /principal_scopes AS[\s\S]*UNION[\s\S]*FROM accounting_journal_lines/);
  assert.match(sharedSnapshot, /coalesce\(p\.principal,0\)/);
  assert.match(queries.at(-1) ?? '', /report\.portfolio\.observed/);
});
