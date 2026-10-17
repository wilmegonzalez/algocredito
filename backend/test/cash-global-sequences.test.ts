import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { commandSchema, excluded, modules, moduleSchema, render, validateFormat } from '../src/modules/numbering/numbering.rules.js';
import { cashierCodeSchema } from '../src/modules/cash/cash.schemas.js';
import { buildReceiptDocument, type ReceiptSnapshot } from '../src/modules/receipts/receipt-document.js';

const sql = (name: string) => readFileSync(resolve(process.cwd(), '../database', name), 'utf8');

test('158: CJ y EG son módulos de numeración de la empresa, sin tabla fuente ni reinicio', () => {
  assert.equal(moduleSchema.parse('CASH_INCOME'), 'CASH_INCOME');
  assert.equal(moduleSchema.parse('CASH_EGRESS'), 'CASH_EGRESS');
  for (const [module, template, label] of [
    ['CASH_INCOME', 'CJ-{SEQ:6}', 'Ingresos de caja'],
    ['CASH_EGRESS', 'EG-{SEQ:6}', 'Egresos de caja']
  ] as const) {
    const spec = modules[module];
    assert.equal(spec.template, template);
    assert.equal(spec.label, label);
    assert.equal(spec.reset, 'NONE');
    assert.equal(spec.table, null, 'sin tabla fuente: la autoridad es la reserva');
    assert.equal(spec.legacyCodes, 'cash_sequence_legacy_codes');
    validateFormat(spec, spec.maxLength);
  }
  assert.equal(render('CJ-{SEQ:6}', '2026-10-17', 1n), 'CJ-000001');
  assert.equal(render('CJ-{SEQ:6}', '2026-10-17', 1234567n), 'CJ-1234567', 'el ancho es mínimo, nunca trunca');
  // Formatos de ejemplo del alcance, con el reinicio que exige cada variable.
  for (const [template, reset] of [
    ['CJ-{SEQ:8}', 'NONE'], ['ING-{YYYY}-{SEQ:6}', 'YEARLY'], ['ING-{YYYY}{MM}-{SEQ:8}', 'MONTHLY'],
    ['EG-{SEQ:8}', 'NONE'], ['EGR-{YYYY}-{SEQ:6}', 'YEARLY'], ['SAL-{YYYY}{MM}-{SEQ:8}', 'MONTHLY']
  ] as const) {
    assert.doesNotThrow(() => validateFormat({ template, reset }, 32), template);
    assert.equal(commandSchema.parse({ module: 'CASH_INCOME', template, reset, revision: 0 }).module, 'CASH_INCOME');
  }
  assert.throws(() => validateFormat({ template: 'CJ-{SEQ:6}-{SEQ:2}', reset: 'NONE' }, 32));
  assert.equal(excluded.some(item => item.label === 'Caja y efectivo'), false, 'caja ya no está excluida');
});

test('158: el código de cajero se normaliza y admite solo identificadores seguros', () => {
  const parse = (code: string) => cashierCodeSchema.parse({ code, reason: 'Motivo de prueba suficiente' }).code;
  assert.equal(parse('caj0001'), 'CAJ0001');
  assert.equal(parse('  caj-maria '), 'CAJ-MARIA');
  assert.equal(parse('CAJEPRUEBA'), 'CAJEPRUEBA');
  assert.equal(parse('CJ-000027'), 'CJ-000027', 'los códigos existentes siguen siendo válidos');
  for (const bad of ['A', '-CAJ', 'CAJ-', 'CAJ 01', 'CAJ.01', 'CÁJ01', 'X'.repeat(21), '<b>']) {
    assert.equal(cashierCodeSchema.safeParse({ code: bad, reason: 'Motivo de prueba suficiente' }).success, false, bad);
  }
  assert.equal(cashierCodeSchema.safeParse({ code: 'CAJ0001' }).success, false, 'el cambio exige motivo');
});

test('158: el formato CJ respeta también las restricciones reales del código de jornada', () => {
  for (const template of ['ing/{SEQ:6}', 'ING_{SEQ:6}', 'ING {SEQ:6}', '{SEQ:1}', '-ING-{SEQ:6}']) {
    assert.throws(() => validateFormat({ template, reset: 'NONE' }, 32, 'CASH_INCOME'),
      { code: 'NUMBERING_FORMAT_INVALID' }, template);
  }
  for (const template of ['CJ-{SEQ:6}', 'ING-{YYYY}{MM}-{SEQ:8}', '{SEQ:4}']) {
    assert.doesNotThrow(() => validateFormat({ template, reset: 'NONE' }, 32, 'CASH_INCOME'));
  }
  assert.doesNotThrow(() => validateFormat({ template: 'rec/{SEQ:6}', reset: 'NONE' }, 32, 'RECEIPTS'),
    'los demás módulos conservan sus formatos permitidos');
});

function snapshot(extra: Partial<ReceiptSnapshot> = {}): ReceiptSnapshot {
  return {
    receiptNumber: 'REC-2026-000125', paymentDate: '2026-10-17T15:00:00Z', operationalDate: '2026-10-17',
    status: 'CONFIRMED', classification: 'INSTALLMENT_REGULAR',
    company: { name: 'Empresa' }, client: { name: 'Pedro Martínez' }, loan: { id: 'x', number: 'PRE-2026-000001' },
    branch: { id: 'b', name: 'Santiago' }, register: { name: 'Caja principal', code: 'CAJA-01' },
    cashier: { name: 'Juan Pérez', code: 'CAJ0001' }, currency: 'DOP', amount: 5000,
    allocation: { capital: 5000, interest: 0, lateFee: 0, charges: 0, other: 0 },
    balanceBefore: 10000, balanceAfter: 5000, overdueInstallmentsAfter: 0,
    method: 'CASH', receivedBy: 'Juan Pérez', ...extra
  } as ReceiptSnapshot;
}
const rows = (document: ReturnType<typeof buildReceiptDocument>, title: string) =>
  Object.fromEntries((document.sections.find(section => section.title === title)?.rows ?? []).map(row => [row.label, row.value]));

test('158: un recibo nuevo separa quién, dónde y qué operación de ingreso', () => {
  const document = buildReceiptDocument(snapshot({ cashInfo: { incomeOperationCode: 'CJ-000085' } }));
  assert.deepEqual(rows(document, 'Información de caja'), {
    'Cajero': 'Juan Pérez', 'Código de cajero': 'CAJ0001', 'Sucursal': 'Santiago',
    'Caja': 'CAJA-01 · Caja principal', 'Operación de ingreso': 'CJ-000085'
  });
  const transaction = rows(document, 'Transacción');
  assert.equal(transaction['Atendido por'], undefined, 'quién atendió va en el bloque de caja');
  assert.equal(transaction['Caja'], undefined);
  assert.equal(document.header.receiptNumber, 'REC-2026-000125', 'REC sigue siendo el número del recibo');
  // Sin ingreso de caja no se inventa una operación CJ.
  const noIncome = buildReceiptDocument(snapshot({ cashInfo: { incomeOperationCode: null } }));
  assert.equal(rows(noIncome, 'Información de caja')['Operación de ingreso'], undefined);
  assert.equal(rows(noIncome, 'Información de caja')['Código de cajero'], 'CAJ0001');
});

test('158: un recibo anterior se reimprime exactamente como antes', () => {
  const legacy = snapshot({ cashier: { name: 'María Pérez', code: 'CJ-000027' }, register: { name: 'Caja 02', code: 'CAJA-02' } });
  const document = buildReceiptDocument(legacy);
  assert.equal(document.sections.some(section => section.title === 'Información de caja'), false);
  assert.deepEqual(rows(document, 'Transacción'), {
    'Forma de pago': 'Efectivo', 'Referencia': 'Sin referencia', 'Concepto': 'Cuota regular',
    'Atendido por': 'María Pérez · CJ-000027', 'Fecha operativa': rows(document, 'Transacción')['Fecha operativa'],
    'Recibido por': 'Juan Pérez', 'Sucursal': 'Santiago', 'Caja': 'Caja 02'
  });
  assert.deepEqual(
    document.sections.map(section => section.title),
    ['Cliente', 'Detalle del pago', 'Información financiera', 'Transacción']
  );
});

test('158: la migración solo añade, congela la historia y no se puede repetir sobre datos nuevos', () => {
  const upgrade = sql('algocredito_upgrade_158_cashier_identity_global_cash_sequences.sql');
  assert.doesNotMatch(upgrade.replace(/^\s*--.*$/gm, ''), /DROP\s+TABLE|DROP\s+COLUMN|RENAME/i);
  assert.match(upgrade, /cashier_identity_code_158/);
  assert.match(upgrade, /CREATE TABLE IF NOT EXISTS cash_sequence_legacy_codes/);
  assert.match(upgrade, /FORCE ROW LEVEL SECURITY/);
  assert.match(upgrade, /BEFORE UPDATE OR DELETE ON cash_sequence_legacy_codes/);
  assert.match(upgrade, /IF EXISTS \(SELECT 1 FROM schema_migrations WHERE version = 158\) THEN RETURN;/);
  assert.match(upgrade, /RETURN ensure_cashier_identity_158\(p_tenant_id, p_user_id\)/);
  assert.doesNotMatch(upgrade, /UPDATE\s+(payments|cash_movements|cash_fund_deliveries|cash_transfers|cash_sessions)\b/i,
    'ningún código histórico se reescribe');
  const verify = sql('algocredito_verify_158_cashier_identity_global_cash_sequences.sql');
  assert.match(verify.split('\n')[0]!, /verify-mode: read-only/);
  const preflight = sql('algocredito_preflight_158_cashier_identity_global_cash_sequences.sql');
  assert.match(preflight.split('\n')[0]!, /preflight-mode: read-only/);
});
