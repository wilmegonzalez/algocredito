import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { config } from '../src/core/config/environment.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { AlgoBackProvisioningService } from '../src/modules/subscriptions/algoback/algoback-provisioning.service.js';
import { getEffectiveEntitlements } from '../src/modules/subscriptions/effective-entitlements.service.js';
import { approvedBillingPayment } from './helpers/approved-billing-payment.js';
import { algoBackPlansCurrentResponseFixture } from './fixtures/algoback-plans-contract.fixture.js';

// Focal adapter tests. Issuing a token is not remote deletion or proof of remote atomicity.
test('card deletion boundary: scheduled cancellation and current remote contract',
  { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async t => {
    assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
    assert.equal(new URL(process.env.DATABASE_URL!).hostname, '127.0.0.1');
    assert.ok(['/billing_e2e_test','/algocredito_test'].includes(new URL(process.env.DATABASE_URL!).pathname));
    const role = await pool.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    assert.deepEqual(role.rows, [{ rolsuper: false, rolbypassrls: false }]);
    config.SUBSCRIPTION_BILLING_AUTHORITY = 'ALGOBACK';
    config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED = true;
    config.ALGOBACK_BILLING_MODAL_BASE_URL = 'https://never-contact.invalid';
    t.after(() => pool.end());
    let id = 120000;

    async function fixture() {
      const tenant = randomUUID(), externalTenant = ++id, externalSubscription = ++id, payment = ++id;
      let linkId = '';
      await withTenant(tenant, async sql => {
        await sql.query("INSERT INTO organizations(id,name,slug,contact_email) VALUES($1,'Deletion boundary test',$2,'billing@example.test')", [tenant, `detach-${tenant}`]);
        const subscription = await sql.query("INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority,trial_ends_at) SELECT $1,id,'TRIALING','ALGOBACK',now()-interval '1 day' FROM plans WHERE code='TRIAL' RETURNING id", [tenant]);
        const target = await sql.query("INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status) VALUES($1,$2,$1,'READY') RETURNING id", [tenant, externalTenant]);
        const link = await sql.query("INSERT INTO algoback_subscription_links(tenant_id,tenant_link_id,subscription_id,external_reference,algoback_subscription_id,requested_plan,requested_cycle,provisioning_status) VALUES($1,$2,$3,$3,$4,'empresarial','mensual','READY') RETURNING id", [tenant, target.rows[0].id, subscription.rows[0].id, externalSubscription]);
        linkId = link.rows[0].id;
      });
      const remote = {
        state: 'cancelada_pendiente', pending: false, offline: false, rejectResume: false, loseResumeResponse: false, sessionMs: 60000,
        beforeStateRead: null as null | (() => Promise<void>),
        beforeResume: null as null | (() => Promise<void>),
        afterStateRead: null as null | (() => void | Promise<void>)
      };
      const calls: { path: string; method: string; body: Record<string, unknown> }[] = [];
      const client = new AlgoBackClient({ baseUrl: 'https://never-contact.invalid',
        apiKey: 'synthetic_delete_boundary_key', secret: 'synthetic-delete-boundary-secret-never-real-0001',
        timeoutMs: 10000, maxRetries: 0, backoffMs: 1 }, { log: () => {}, fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        calls.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : {} });
        if (path === '/api/w/planes') return Response.json(algoBackPlansCurrentResponseFixture());
        if (path === `/api/w/suscripciones/${externalSubscription}/pagos`) return Response.json({ success: true,
          data: [{ pago_id: payment, fecha: '2026-11-15T12:00:00Z', monto: 7.25, moneda: 'USD', estado: 'completado' },
            ...(remote.pending ? [{ pago_id: payment + 1, fecha: '2026-11-15T12:00:00Z', monto: 2.5, moneda: 'USD', estado: 'pendiente' }] : [])],
          paginacion: { page: 1, limit: 25, total: remote.pending ? 2 : 1 } });
        if (path === '/api/w/sesiones-pago') return Response.json({ success: true,
          data: { token: 'synthetic_delete_capability_never_real', expira_en: new Date(Date.now() + remote.sessionMs).toISOString() } });
        if (path === `/api/w/suscripciones/${externalSubscription}/estado`) {
          assert.equal(calls.at(-1)?.body.accion, 'activar');
          await remote.beforeResume?.();
          if (remote.rejectResume) return Response.json({success:false,code:'VALIDATION_ERROR'}, {status:400});
          remote.state = 'activa';
          if (remote.loseResumeResponse) throw new Error('Synthetic response loss');
          return Response.json({success:true,data:{suscripcion_id:externalSubscription,estado:remote.state}});
        }
        assert.equal(path, `/api/w/suscripciones/${externalSubscription}`, 'Unexpected route; real network is never used');
        if (remote.offline) return Response.json({ success: false }, { status: 503 });
        await remote.beforeStateRead?.();
        const state = remote.state;
        await remote.afterStateRead?.();
        return Response.json({ success: true, data: { suscripcion_id: externalSubscription,
          tenant_id: externalTenant, estado: state, plan: 'empresarial', ciclo: 'mensual', monto: 7.25,
          monto_ciclo: 7.25, moneda: 'USD', alta_pagada: true, proximo_cobro: '2099-12-31', tarjeta_recurrente: 'VISA ****0747' } });
      } });
      const service = new AlgoBackProvisioningService(client);
      await service.syncSubscription(tenant);
      await approvedBillingPayment(tenant, linkId, payment, 7.25);
      const snapshot = () => withTenant(tenant, async sql => ({
        contract: (await sql.query('SELECT external_amount,external_currency,next_billing_on,requested_cycle FROM algoback_subscription_links WHERE tenant_id=$1', [tenant])).rows,
        payments: (await sql.query('SELECT external_payment_id,amount,currency,external_status FROM saas_billing_payment_mirrors WHERE tenant_id=$1 ORDER BY external_payment_id', [tenant])).rows,
        operations: (await sql.query('SELECT id,command,status,idempotency_key,result_payment_id,result_outcome FROM algoback_operations WHERE tenant_id=$1 ORDER BY id', [tenant])).rows
      }));
      calls.length = 0;
      return { tenant, externalTenant, linkId, remote, calls, service, snapshot,
        remove: () => service.createPaymentSession({ tenantId: tenant, purpose: 'eliminar_tarjeta' }) };
    }
    const denied = (error: unknown) => {
      assert.equal((error as { code: string }).code, 'ALGOBACK_CARD_DELETE_REVIEW_REQUIRED'); return true;
    };
    const noMutation = (calls: { method: string }[]) => assert.ok(calls.every(call => call.method === 'GET'));

    await t.test('paid scheduled cancellation allows requesting deletion before cutoff; paid access/history/price survive', async () => {
      const f = await fixture(), before = await f.snapshot();
      assert.equal((await withTenant(f.tenant, sql => getEffectiveEntitlements(sql, f.tenant))).canWrite, true);
      const billing = await f.service.billing(f.tenant, undefined, false);
      assert.equal(billing.state, 'cancelada_pendiente'); assert.equal(billing.paymentMethodActions.canDelete, true);
      await f.remove();
      assert.equal(f.calls.filter(c=>c.path==='/api/w/sesiones-pago').length,1);
      assert.deepEqual(await f.snapshot(), before);
      assert.equal((await withTenant(f.tenant, sql => getEffectiveEntitlements(sql, f.tenant))).canWrite, true);
    });

    await t.test('explicit repeated token requests never create a charge', async () => {
      const f = await fixture();
      await f.remove(); await f.remove();
      assert.equal(f.calls.filter(c=>c.path==='/api/w/sesiones-pago').length,2);
      assert.ok(f.calls.every(c=>c.method==='GET'||c.path==='/api/w/sesiones-pago'));
    });

    await t.test('a pending remote payment also prevents deletion after final cancellation', async () => {
      const f = await fixture(); f.remote.state = 'cancelada'; f.remote.pending = true;
      await assert.rejects(f.remove(), (error: unknown) => {
        assert.equal((error as { code: string }).code, 'COBRO_EN_CURSO'); return true;
      }); noMutation(f.calls);
    });

    for (const status of ['PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED']) {
      await t.test(`local ${status} financial obligation cannot obtain a deletion token`, async () => {
        const f = await fixture(); f.remote.state = 'cancelada';
        await withTenant(f.tenant, sql => sql.query(`INSERT INTO algoback_operations(id,tenant_id,subscription_link_id,command,fingerprint,idempotency_key,status,attempts,correlation_id,finished_at)
          VALUES($1,$2,$3,'CHARGE_SUBSCRIPTION',$4,$5,$6,0,$7,$8)`,
        [randomUUID(),f.tenant,f.linkId,'d'.repeat(64),randomUUID(),status,randomUUID(),status==='RECONCILIATION_REQUIRED'?new Date():null]));
        const before = await f.snapshot(); await assert.rejects(f.remove(), denied);
        assert.deepEqual(await f.snapshot(), before); noMutation(f.calls);
      });
    }

    for (const order of ['before-read','after-read']) {
      await t.test(`simulated remote renewal ${order}: remote remains final authority; no certification of remote locks`, async () => {
        const f = await fixture();
        if (order === 'before-read') f.remote.state = 'activa';
        else f.remote.afterStateRead = () => { f.remote.state = 'activa'; };
        if(order==='before-read') {await assert.rejects(f.remove(), denied);noMutation(f.calls);}
        else {await f.remove();assert.equal(f.calls.filter(c=>c.path==='/api/w/sesiones-pago').length,1);}
      });
    }

    await t.test('real PostgreSQL command contention refuses the second concurrent request', async () => {
      const f = await fixture();
      let entered!: () => void, release!: () => void;
      const started = new Promise<void>(resolve => { entered = resolve; });
      const gate = new Promise<void>(resolve => { release = resolve; });
      f.remote.beforeStateRead = async () => { entered(); await gate; };
      const first = f.remove();
      await started;
      try {
        await assert.rejects(f.remove(), (error: unknown) => {
          assert.equal((error as { code: string }).code, 'ALGOBACK_OPERATION_IN_PROGRESS'); return true;
        });
      } finally { release(); }
      await first; assert.equal(f.calls.filter(c=>c.path==='/api/w/sesiones-pago').length,1);
    });

    await t.test('reactivation waits for the existing audited deletion capability to expire', async()=>{
      const f=await fixture();await f.remove();
      await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'activar'}),(e:unknown)=>{
        assert.equal((e as {code:string}).code,'ALGOBACK_CARD_MANAGEMENT_IN_PROGRESS');return true;
      });
      assert.ok(f.calls.every(c=>c.method==='GET'||c.path==='/api/w/sesiones-pago'));
    });

    await t.test('an expired deletion session permits one activation; replay never sends another command', async () => {
      const f = await fixture(); f.remote.sessionMs = 25;
      await f.remove();
      await new Promise(resolve => setTimeout(resolve, 35));
      const before = await f.snapshot();
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await f.service.changeState({tenantId:f.tenant,action:'activar'});
        assert.equal(result.state,'activa');
        assert.equal(result.confirmationPending,false);
      }
      assert.equal(f.calls.filter(c => c.path.endsWith('/estado')).length,1);
      assert.ok(f.calls.filter(c=>c.method==='POST').every(c=>c.path.endsWith('/estado')||c.path==='/api/w/sesiones-pago'));
      const after = await f.snapshot();
      assert.deepEqual(after.contract,before.contract);
      assert.deepEqual(after.payments,before.payments);
    });

    await t.test('concurrent activation requests share the real PostgreSQL command lock', async () => {
      const f = await fixture();
      let release!: () => void;
      let entered!: () => void;
      const started = new Promise<void>(resolve => { entered = resolve; });
      const held = new Promise<void>(resolve => { release = resolve; });
      f.remote.beforeResume = async () => { entered(); await held; };
      const first = f.service.changeState({tenantId:f.tenant,action:'activar'});
      await started;
      try {
        await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'activar'}),
          {code:'ALGOBACK_OPERATION_IN_PROGRESS'});
      } finally { release(); }
      assert.equal((await first).state,'activa');
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
    });

    await t.test('a slow pre-lock state read cannot repeat activation after a concurrent success', async () => {
      const f = await fixture();
      let commandEntered!: () => void;
      let releaseCommand!: () => void;
      let oldReadEntered!: () => void;
      let releaseOldRead!: () => void;
      const commandStarted = new Promise<void>(resolve => { commandEntered = resolve; });
      const commandHeld = new Promise<void>(resolve => { releaseCommand = resolve; });
      const oldReadStarted = new Promise<void>(resolve => { oldReadEntered = resolve; });
      const oldReadHeld = new Promise<void>(resolve => { releaseOldRead = resolve; });
      f.remote.beforeResume = async () => { f.remote.beforeResume = null; commandEntered(); await commandHeld; };
      const first = f.service.changeState({tenantId:f.tenant,action:'activar'});
      await commandStarted;
      f.remote.afterStateRead = async () => { f.remote.afterStateRead = null; oldReadEntered(); await oldReadHeld; };
      const second = f.service.changeState({tenantId:f.tenant,action:'activar'});
      await oldReadStarted;
      releaseCommand();
      try { assert.equal((await first).state,'activa'); }
      finally { releaseOldRead(); }
      assert.equal((await second).state,'activa');
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
    });

    await t.test('a definitive activation rejection is cleared by reading confirmed state, not by replay', async () => {
      const f = await fixture(); f.remote.rejectResume = true;
      await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'activar'}),
        {code:'VALIDATION_ERROR'});
      const billing = await f.service.billing(f.tenant);
      assert.equal(billing.state,'cancelada_pendiente');
      assert.equal(billing.stateConfirmationPending,false);
      assert.equal(billing.provisioningStatus,'READY');
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
      f.remote.rejectResume = false;
      assert.equal((await f.service.changeState({tenantId:f.tenant,action:'activar'})).state,'activa');
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,2);
    });

    await t.test('lost response only reconciles from the provider and never repeats activation', async () => {
      const f = await fixture(); f.remote.loseResumeResponse = true;
      await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'activar'}));
      const billing = await f.service.billing(f.tenant);
      assert.equal(billing.state,'activa');
      assert.equal(billing.stateConfirmationPending,false);
      assert.equal((await f.service.changeState({tenantId:f.tenant,action:'activar'})).state,'activa');
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
    });

    await t.test('provider unavailable never falls back to a deletion token or a local unlink', async () => {
      const f = await fixture(), before = await f.snapshot(); f.remote.offline = true;
      await assert.rejects(f.remove()); noMutation(f.calls); assert.deepEqual(await f.snapshot(), before);
    });

    await t.test('terminal control: #12 requests tenant/purpose only, not instrument-scoped authority', async () => {
      const f = await fixture(); f.remote.state = 'cancelada';
      await f.remove();
      const issuance = f.calls.filter(call => call.path === '/api/w/sesiones-pago');
      assert.equal(issuance.length, 1);
      assert.deepEqual(issuance[0].body, { tenant_id: f.externalTenant, proposito: 'eliminar_tarjeta' });
      assert.ok(f.calls.every(call => call.method === 'GET' || call.path === '/api/w/sesiones-pago'));
    });

    await t.test('restricted runtime RLS hides another tenant payment history, operations and links', async () => {
      const a = await fixture(), b = await fixture();
      await withTenant(b.tenant, async sql => {
        for (const table of ['saas_billing_payment_mirrors','algoback_operations','algoback_subscription_links']) {
          const rows = await sql.query(`SELECT tenant_id FROM ${table} WHERE tenant_id=$1`, [a.tenant]);
          assert.equal(rows.rowCount, 0);
        }
      });
    });
  });
