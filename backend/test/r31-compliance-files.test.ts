import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { unzipSync, strFromU8 } from 'fflate';
import { complianceRepository } from '../src/modules/compliance/compliance.repository.js';
import { projectRows, sha256 } from '../src/modules/compliance/compliance-report-files.js';
import { releasedReportFile } from '../src/modules/compliance/regulatory-reporting.service.js';
import { moduleReportsFor } from '../src/modules/reports/r3-module-catalog.js';

const reportId = '11111111-1111-4111-8111-111111111111';
const branchId = '22222222-2222-4222-8222-222222222222';
const permissions = ['branches.view-all', 'compliance.reports.view', 'compliance.reports.export'];

function request(format: string, authorized = permissions): Request {
  return { query: { format }, body: { reportId, revision: 4 },
    auth: { tenantId: 'tenant', membershipId: 'membership', sessionId: 'session', userId: 'officer',
      role: 'CUSTOM', roleCode: 'OFFICER', permissions: authorized, authVersion: 1 },
    branchContext: { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [branchId] }
  } as unknown as Request;
}

function fixture(t: TestContext) {
  const audit: unknown[][] = [];
  const state = { status: 'EXPORTED', revision: 4, kind: 'ROS', active: true,
    membershipReads: 0, invalidAfterFirst: false, forged: false, reapproval: false, reportReads: 0, locked: false };
  t.mock.method(complianceRepository, 'withTenant', async (tenant: string, work: (db: PoolClient) => Promise<unknown>) => {
    assert.equal(tenant, 'tenant');
    return work({
      async query(sql: string, params: unknown[]) {
        if (sql.includes('FROM branches AS branch')) return { rows: [{ id: branchId, isPrimary: true }] };
        if (sql.includes('set_config')) return { rows: [] };
        if (sql.includes('JOIN auth_sessions')) {
          assert.deepEqual(params, ['tenant', 'membership', 'officer', 'session', 1]);
          state.membershipReads++;
          return { rows: !state.active || (state.invalidAfterFirst && state.membershipReads > 1) ? [] : [{ permissions, isTenantOwner: false, assignedPortfolioScope: false }] };
        }
        if (sql.includes('FROM organizations WHERE id')) return { rows: [{ name: 'Prueba', currency: 'DOP',
          timezone: 'America/Santo_Domingo', day: '2026-12-01' }] };
        if (sql.includes('compliance_investigation_actor_202')) {
          assert.deepEqual(params, ['tenant', 'officer', 'compliance.reports.export']);
          return { rows: [{ allowed: true }] };
        }
        if (sql.includes('FROM compliance_regulatory_reports r')) {
          state.reportReads++;
          assert.deepEqual(params, ['tenant', reportId]);
          return { rows: [{ id: reportId, kind: state.kind, status: state.status,
            revision: state.reapproval && state.reportReads > 1 ? 5 : state.revision, relatedClients: [], relatedUsers: [] }] };
        }
        if (sql.includes('d.snapshot::text')) {
          assert.deepEqual(params, ['tenant', reportId, 4]);
          assert.match(sql, /e\.event='APPROVE' AND e\.actor_id<>d\.actor_id/);
          const snapshot = JSON.stringify({ kind: state.kind, conclusion: 'REPORTE-SINTETICO', requestHash: 'NO-INCLUIR',
            officialSubmissionReady: false, ...(state.kind === 'RTE' ? { cash: { facts: [{ amount: '12345.67' }] } } : {}) });
          return { rows: [{ snapshot, sha256: state.forged ? 'bad' : sha256(snapshot), snapshotRevision: 1, approvalRevision: 3 }] };
        }
        if (sql.includes('pg_advisory_xact_lock')) { state.locked = true; return { rows: [] }; }
        if (sql.includes('INSERT INTO compliance_audit_events')) {
          assert.equal(state.locked, true);
          audit.push(params);
          return { rows: [] };
        }
        throw new Error(sql);
      }
    } as unknown as PoolClient);
  });
  return { audit, state };
}

test('partes numeradas conservan unicode y texto reservado para PDF, Excel y CSV', () => {
  const source = `=HYPERLINK("example") áβ🚀 ${'observación '.repeat(80)}`;
  const rows = projectRows([{ label: 'Registro', records: [{ conclusion: source, importe: '12345.67' }] }]);
  const parts = rows.filter(row => row.field.endsWith('conclusion'));
  assert.ok(parts.length > 1);
  assert.deepEqual(parts.map(row => row.part), parts.map((_, index) => index + 1));
  assert.equal(JSON.parse(parts.map(row => row.value).join('')), source);
  assert.throws(() => projectRows([{ label: 'Exceso', records: ['x'.repeat(2_000_001)] }]), { code: 'COMPLIANCE_FILE_LIMIT' });
});

test('ROS y RTE derivados de la revisión vigente auditan el archivo y la fuente en cadena confidencial', async t => {
  const { state, audit } = fixture(t);
  for (const kind of ['ROS', 'RTE']) {
    state.kind = kind;
    for (const format of ['pdf', 'xlsx', 'csv']) {
      const file = await releasedReportFile(request(format));
      const raw = format === 'xlsx' ? strFromU8(unzipSync(file.buffer)['xl/worksheets/sheet1.xml']!) : file.buffer.toString();
      assert.match(raw, /REPORTE-SINTETICO/);
      assert.doesNotMatch(raw, /NO-INCLUIR/);
      if (kind === 'RTE') assert.match(raw, /12345\.67/);
      const events = audit.slice(-2);
      assert.deepEqual(events.map(row => [row[2], row[4], row[7]]), [
        ['COMPLIANCE_FILE_GENERATED', reportId, true], ['COMPLIANCE_FILE_DOWNLOADED', reportId, true]
      ]);
      for (const event of events) {
        const proof = JSON.parse(String(event[5]));
        assert.equal(proof.fileSha256, sha256(file.buffer));
        assert.equal(proof.revision, 4);
        assert.equal(proof.snapshotRevision, 1);
        assert.equal(proof.approvalRevision, 3);
        assert.equal(proof.format, format);
      }
    }
  }
  assert.equal(audit.length, 12);
});

test('se bloquea un sello alterado, un borrador, una corrección concurrente o una sesión revocada', async t => {
  const { state, audit } = fixture(t);
  state.forged = true;
  await assert.rejects(releasedReportFile(request('pdf')), { code: 'C6_FILE_SEAL' });
  state.forged = false;
  state.status = 'DRAFT';
  await assert.rejects(releasedReportFile(request('pdf')), { code: 'C6_FILE_REVISION' });
  state.status = 'EXPORTED';
  state.reapproval = true;
  state.reportReads = 0;
  await assert.rejects(releasedReportFile(request('csv')), { code: 'C6_FILE_REVISION' });
  state.reapproval = false;
  state.invalidAfterFirst = true;
  state.membershipReads = 0;
  await assert.rejects(releasedReportFile(request('xlsx')), { code: 'COMPLIANCE_FILE_SCOPE' });
  assert.deepEqual(audit, []);
});

test('el catálogo general conserva fuera los expedientes restringidos', async () => {
  const descriptors = await moduleReportsFor(request('csv'));
  assert.ok(descriptors.every(report => !['44', '45', '46', '47', '48'].includes(report.id)));
});

test('la bitácora general oculta las entregas reservadas de filas, totales y numeración visible', async t => {
  const { events, retentionStatus } = await import('../src/modules/compliance/compliance.service.js');
  const queries: string[] = [];
  const db = { async query(sql: string) {
    if (sql.includes('set_config')) return { rows: [] };
    queries.push(sql);
    return { rows: [{ events: 1, brokenAt: null, gaps: '0', oldest: null, total: 1 }] };
  } } as unknown as PoolClient;
  t.mock.method(complianceRepository, 'withTenant', async (_: string, work: (db: PoolClient) => Promise<unknown>) => work(db));
  const req = request('pdf');
  Object.defineProperty(req, 'query', { value: {} });
  assert.equal((await events(req)).total, 1);
  assert.equal((await retentionStatus(db, 'tenant')).events, 1);
  assert.match(queries[0]!, /NOT \(e\.confidential AND e\.entity_type = 'compliance-report-file'\)/);
  assert.match(queries[1]!, /row_number\(\) OVER \(PARTITION BY e\.confidential ORDER BY e\.seq\)/);
  assert.match(queries[1]!, /NOT \(e\.confidential AND e\.entity_type = 'compliance-report-file'\)/);
  assert.match(queries[2]!, /count\(\*\) FILTER \(WHERE NOT \(e\.confidential AND e\.entity_type = 'compliance-report-file'\)\)/);
});
