import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

test('PostgreSQL C2: política aprobada, historial, revisión independiente y aislamiento', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { complianceReminders } = await import('../src/modules/compliance/compliance-reminders.service.js');
  const risk = await import('../src/modules/compliance/compliance-risk.service.js');
  const policies = await import('../src/modules/compliance/compliance-policies.service.js');
  const kyc = await import('../src/modules/customers/client-compliance.service.js');
  const { submitDeclaration } = await import('../src/modules/identity/identity.service.js');
  const setup = await pool.connect();
  let a: CashFixture;
  let b: CashFixture;
  try {
    a = await seedCashTenant(setup, { label: 'RiesgoA' });
    b = await seedCashTenant(setup, { label: 'RiesgoB' });
  } finally { setup.release(); }
  t.after(async () => {
    try { await purgeAsOwner(pool, [a.tenantId,b.tenantId], [a,b].flatMap(f => [f.ownerId,f.officerId,f.cashierId])); }
    finally { await pool.end(); }
  });
  const sql = (f: CashFixture, statement: string, params: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, db => db.query(statement, params)));
  const clientId = randomUUID();
  await sql(a, `INSERT INTO clients(id,tenant_id,first_name,last_name,occupation,phone,created_by,approval_status,status,policy_version_id,
    policy_snapshot,origin_branch_id,servicing_branch_id) VALUES($1,$2,'Cliente','C2','Comercio','8095550199',$3,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [clientId,a.tenantId,a.ownerId,a.policyVersionId,a.branchId]);
  const reviewerPermissions = ['compliance.view','clients.compliance.review','clients.compliance.view','clients.documents.view','compliance.policies.approve'];
  await sql(a, "UPDATE roles SET permissions=permissions || $2::text[] WHERE tenant_id=$1 AND code='CASH_OFFICER'",
    [a.tenantId,reviewerPermissions]);
  const req = (f: CashFixture, actor: string, params: Record<string,string> = {}, body: unknown = {}, query = {}) =>
    Object.assign(fakeRequest(f, actor, { role: actor === f.ownerId ? 'OWNER' : 'CUSTOM',
      permissions: actor === f.ownerId ? ['*'] : reviewerPermissions, params, body }), {query}) as Request;
  const owner = (body: unknown = {}, context = a) => req(context,context.ownerId,{clientId},body);
  const profileInput = {
    nationality:'DO',residenceCountry:'DO',pepStatus:'NOT_PEP',economicActivity:'Comercio', sourceOfFunds:'BUSINESS',
    expectedMonthlyBand:'UP_TO_100K',riskRating:'LOW',dueDiligenceLevel:'STANDARD',nextReviewOn:'2030-01-01',
    relationshipPurpose:'Ahorro de excedentes',economicProfile:'Comercio local',expectedActivity:'Abonos periódicos'
  };
  const saved = await withBranch(a, () => kyc.prepareComplianceProfile(owner(profileInput)));
  const profileId = saved.current.id as string;
  assert.equal(saved.current.occupation,'Comercio');
  assert.equal(saved.current.relationshipPurpose,profileInput.relationshipPurpose);
  const factorNames = ['client','product','channel','jurisdiction','activity'];
  const config = { schema:'compliance-risk-v1', factors:Object.fromEntries(factorNames.map(key => [key,[{key:'one',label:'Sintético',points:3}]])),
    bands:[{maxScore:15,rating:'MEDIUM',procedure:'STANDARD',reviewDays:17,requirements:'Criterios sintéticos',minimumEvidence:0}] };
  const selection = Object.fromEntries(factorNames.map(key => [key,'one']));
  const draft = await withBranch(a, () => policies.createPolicy(req(a,a.ownerId,{},{
    code:'C2-RISK-MATRIX',category:'RISK', title:'Matriz sintética',summary:'Prueba local',content:JSON.stringify(config),
    effectiveFrom:'2020-01-01',idempotencyKey:randomUUID()
  })));
  const input = {profileId,policyVersionId:draft.versionId,idempotencyKey:randomUUID(),reason:'Evaluación sintética', selections:selection};
  const prepare = (body = input) => withBranch(a, () => risk.prepareRisk(owner(body)));
  const load = (f = a) => withBranch(f, () => risk.riskDossier(owner({},f)));
  const transition = (actor: string) => withBranch(a, () => policies.transitionPolicyVersion(
    req(a,actor,{versionId:draft.versionId},{reason:'Revisión de matriz'}),'APPROVE'));
  const loadFollowUp = () => withBranch(a, () => risk.riskFollowUp(owner()));
  await t.test('la proyección de recordatorios oculta identidades y respeta permisos, sucursal y empresa', async () => {
    const reminders = () => complianceReminders(req(a, a.officerId));
    const status = await withBranch(a, reminders);
    assert.deepEqual(status, [{ code: 'COMPLIANCE_CLIENT_REVIEW', overdue: false }]);
    assert.deepEqual(await withBranch(a, () => complianceReminders(owner())), []);
    assert.deepEqual(await withBranch(b, () => complianceReminders(req(b, b.officerId))), []);
    const id = randomUUID();
    const elsewhere = { ...a.branchContext, mode: 'BRANCH' as const, branchId: id, allowedBranchIds: [id], canViewAll: false };
    assert.deepEqual(await runWithBranchContext(elsewhere, reminders), []);
  });
  await t.test('el borrador es inactivo y el autor no lo aprueba', async () => {
    assert.equal((await load()).matrix,null);
    await assert.rejects(withBranch(a, () => policies.draftPolicyVersion(req(a,a.ownerId,{policyId:draft.id},{
      title:'Incompatible',summary:'Prueba de diligencia',content:JSON.stringify({
        ...config,bands:[{...config.bands[0],rating:'HIGH',procedure:'SIMPLIFIED'}]
      }),effectiveFrom:'2020-01-01',expectedVersion:1,idempotencyKey:randomUUID()
    }))),{code:'COMPLIANCE_MATRIX_INVALID'});
    await assert.rejects(sql(a,'SELECT compliance_risk_result_198($1::jsonb)',
      [JSON.stringify({...config,bands:[{...config.bands[0],maxScore:14}]})]),{message:'COMPLIANCE_MATRIX_INVALID'});
    await assert.rejects(prepare(),{message:'COMPLIANCE_MATRIX_NOT_ACTIVE'});
    await assert.rejects(transition(a.ownerId),{code:'COMPLIANCE_SELF_DECISION_FORBIDDEN'});
    await transition(a.officerId);
    assert.equal((await load()).matrix.id,draft.versionId);
  });
  let assessmentId: string;
  await t.test('cálculo en PostgreSQL, idempotencia y evidencia ajena o inexistente denegada', async () => {
    await assert.rejects(prepare({...input,idempotencyKey:randomUUID(),documentIds:[randomUUID()]} as typeof input),{message:'COMPLIANCE_RISK_EVIDENCE_INVALID'});
    const results = await Promise.all([prepare(),prepare()]);
    assert.equal(results[0]!.id,results[1]!.id);
    assert.equal(results.filter(r=>r.replayed).length,1);
    assessmentId = results[0]!.id;
    const current = (await load()).history[0]!;
    assert.equal(current.result.score,15);
    assert.equal(current.result.factors.jurisdiction.points,3);
    assert.equal(current.result.band.procedure,'STANDARD');
    assert.equal((await loadFollowUp()).items[0]?.pendingReview,true);
  });
  await t.test('revisión independiente, vencimiento de política y cambio de perfil', async () => {
    const review = (actor: string) => withBranch(a, () => risk.reviewRisk(req(a,actor,{clientId,assessmentId},
      {decision:'APPROVED',reason:'Revisión independiente'})));
    await assert.rejects(review(a.ownerId),{message:'COMPLIANCE_RISK_SELF_REVIEW'});
    await assert.rejects(review(a.officerId),{message:'COMPLIANCE_RISK_ACTOR_FORBIDDEN'});
    await withBranch(a, () => submitDeclaration(req(a,a.officerId,{}, {statement:'NO_RELEVANT_RELATIONSHIPS'})));
    const decisions = await Promise.allSettled([review(a.officerId),review(a.officerId)]);
    const fulfilled = decisions.filter(result => result.status === 'fulfilled');
    assert.equal(fulfilled.length, 1);
    const reviewed = fulfilled[0]!.value;
    const { rows } = await sql(a,`SELECT ((now() AT TIME ZONE timezone)::date + 17)::text AS expected FROM organizations WHERE id=$1`,[a.tenantId]);
    assert.equal(reviewed.nextReviewOn,rows[0].expected);
    await assert.rejects(review(a.officerId),{code:'COMPLIANCE_RISK_ALREADY_REVIEWED'});
    await withBranch(a, () => kyc.prepareComplianceProfile(owner({...profileInput,expectedActivity:'Actividad nueva'})));
    await assert.rejects(prepare({...input,idempotencyKey:randomUUID()}),{message:'COMPLIANCE_RISK_PROFILE_STALE'});
    assert.equal((await loadFollowUp()).items[0]?.profileChanged,true);
    const closed = (await load()).history[0]!;
    assert.equal(closed.decision,'APPROVED');
    assert.equal(closed.profileId,profileId);
    assert.equal((await sql(a,`SELECT 1 FROM compliance_audit_events WHERE entity_id=$1
      AND action IN ('RISK_ASSESSMENT_PREPARED','RISK_ASSESSMENT_REVIEWED')`,[assessmentId])).rowCount,2);
  });
  await t.test('la versión siguiente conserva la anterior y revocar la matriz detiene nuevas evaluaciones', async () => {
    const latest = (await load()).profile.id;
    const second = await prepare({...input,profileId:latest,idempotencyKey:randomUUID()});
    const dossier = await load();
    assert.deepEqual(dossier.history.map(row => [row.id,row.version,row.profileId]),[
      [second.id,2,latest],[assessmentId,1,profileId]
    ]);
    await withBranch(a, () => policies.transitionPolicyVersion(req(a,a.officerId,{versionId:draft.versionId},
      {reason:'Matriz sustituida operativamente'}),'REVOKE'));
    assert.equal((await load()).matrix,null);
    assert.equal((await loadFollowUp()).items[0]?.matrixChanged,true);
    await assert.rejects(prepare({...input,profileId:latest,idempotencyKey:randomUUID()}),{message:'COMPLIANCE_MATRIX_NOT_ACTIVE'});
  });
  await t.test('otra empresa o sucursal no ve evaluaciones ni puede localizar el expediente', async () => {
    await assert.rejects(load(b),{code:'CLIENT_NOT_FOUND'});
    const branchId = randomUUID();
    const elsewhere = { ...a.branchContext, mode: 'BRANCH' as const, branchId, allowedBranchIds: [branchId], canViewAll: false };
    await assert.rejects(runWithBranchContext(elsewhere, () => risk.riskDossier(owner())),{code:'CLIENT_NOT_FOUND'});
    assert.equal((await sql(b,'SELECT 1 FROM compliance_risk_assessments WHERE id=$1',[assessmentId])).rowCount,0);
  });
});
