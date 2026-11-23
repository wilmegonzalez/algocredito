/** Test-only full HTTP topology. No production hooks or invented provider routes. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import bcrypt from 'bcryptjs';
import { algoBackPlansCurrentResponseFixture } from './algoback-plans-contract.fixture.js';
import { signAlgoBack, operationFingerprint } from '../../src/modules/subscriptions/algoback/algoback.signature.js';

const work = process.env.BILLING_E2E_WORK!;
const db = new URL(process.env.DATABASE_URL!);
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.pathname, '/billing_e2e_test');
assert.ok(work?.startsWith('/tmp/algocredito-billing-e2e.'));
const updatedContract=process.env.BILLING_E2E_UPDATED_CONTRACT==='1';
const statePath = resolve(work, 'state.json');
type Card = { id: number; marca: string; ultimos_4: string; predeterminado: boolean; verificado?: boolean };
type State = {
  cards: Card[]; subscription: null | { estado: string; plan: string; ciclo: string; proximo_cobro: string };
  records: { method: string; path: string; bodyKeys: string[]; hmacValid?: boolean }[];
  fault?: { path: string; status?: number; malformed?: boolean; delayMs?: number; code?: string };
  expiredCard?: boolean; deleteBlocked?: string; threeDs?: 'approve' | 'reject' | 'pending';
  scheduledCancellation?: boolean;
  historyRows?: number;
  shortSession?: boolean; failedCharge?: boolean; revokeAfterCheck?: boolean;
  initialPaid?: boolean;
  initialChallenge?: boolean; threeDsOutcome?: 'cancelada'|'expirada'; methodOnlyResponse?: boolean; challengeOnContinue?: boolean;
  processingReads?: number; persistDuringProcessing?: boolean; cardSessionMs?: number; deletionSessionMs?: number;
  confirmationLagReads?: number; confirmationFailures?: number;
};
const read = (): State => JSON.parse(readFileSync(statePath, 'utf8'));
const save = (state: State) => {
  const staging=`${statePath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(staging,JSON.stringify(state),{mode:0o600});
  renameSync(staging,statePath); // Other test processes must never read a truncated JSON file.
};
save({ cards: [], subscription: null, records: [] });
const sessions = new Map<string, { purpose: string; expires: number }>();
const apiKey = 'billing_e2e_synthetic_key_0001';
const secret = 'billing-e2e-synthetic-hmac-only-never-production-0001';
const ui = createServer();
await new Promise<void>(done => ui.listen(0, '127.0.0.1', done));
const uiOrigin = `http://127.0.0.1:${(ui.address() as AddressInfo).port}`;
let cardOrigin = '';
let acsOrigin = '';
const bankChallenge = '<p>Desafío bancario simulado</p><button onclick="this.textContent=\'Respuesta enviada al simulador\'">Confirmar con banco simulado</button>';
const stub = express();
stub.use((req, res, next) => {
  if (req.get('Origin') === uiOrigin) {
    res.setHeader('Access-Control-Allow-Origin', uiOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  }
  if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  next();
});
stub.use(express.text({ type: 'application/json', limit: '10kb' }));
stub.use(async (req, res, next) => {
  const state = read();
  const raw = typeof req.body === 'string' ? req.body : '';
  const body = raw ? JSON.parse(raw) : {};
  const s2s = req.path.startsWith('/api/w/');
  if (s2s) {
    const timestamp = Number(req.get('X-Timestamp'));
    const valid = req.get('X-Api-Key') === apiKey && Number.isFinite(timestamp)
      && Math.abs(Date.now() - timestamp) < 60_000
      && req.get('X-Firma') === signAlgoBack({ method: req.method,
        pathWithQuery: req.originalUrl, timestamp, body: raw, secret });
    state.records.push({ method: req.method, path: req.path, bodyKeys: Object.keys(body), hmacValid: valid });
    save(state);
    if (!valid) { res.status(401).json({ success: false, code: 'AUTH_INVALID' }); return; }
  } else if (req.path.startsWith('/pago-externo/')) {
    const token = (req.get('Authorization') ?? '').replace(/^Bearer /, '');
    const session = sessions.get(token);
    state.records.push({ method: req.method, path: req.path, bodyKeys: Object.keys(body) });
    save(state);
    if (!session || session.expires <= Date.now()) { res.status(401).json({ success: false }); return; }
    if (req.method === 'DELETE' && session.purpose !== 'eliminar_tarjeta') {
      res.status(403).json({ success: false, code: 'PROPOSITO_INCORRECTO' }); return;
    }
  }
  req.body = body;
  const fault = state.fault;
  if (fault && req.path === fault.path) {
    if (fault.delayMs) await new Promise(done => setTimeout(done, fault.delayMs));
    if (fault.malformed) { res.json({ success: true, data: 'wrong-shape' }); return; }
    if (fault.status) { res.status(fault.status).json({ success: false, code: fault.code,
      message: 'No se pudo completar la operación de prueba.' }); return; }
  }
  next();
});
const detail = (state: State) => ({ suscripcion_id: 72001, tenant_id: 71001, cliente: 'Billing E2E',
  ...state.subscription,
  ...(updatedContract?{alta_pagada:state.initialPaid===true,monto_ciclo:(()=>{const p=algoBackPlansCurrentResponseFixture().data.find(p=>p.codigo===state.subscription?.plan);return state.subscription?.ciclo==='anual'?p?.precios.anual??120:p?.precios.mensual??12;})()}:{}),
  monto: (() => { const plan = algoBackPlansCurrentResponseFixture().data.find(plan => plan.codigo === state.subscription?.plan);
    return !updatedContract&&state.subscription?.ciclo === 'anual' ? plan?.precios.anual ?? 120 : plan?.precios.mensual ?? 12; })(), moneda: 'USD',
  tarjeta_recurrente: state.cards.length ? `Visa ****${state.cards.find(card => card.predeterminado)?.ultimos_4 ?? state.cards.at(-1)!.ultimos_4}` : null,
  intentos_cobro_fallidos: state.failedCharge ? 1 : 0,
  ultimo_error_cobro: state.failedCharge ? 'Tarjeta rechazada' : null,
  pagos_recientes: state.failedCharge ? [{ pago_id: 73001, fecha: new Date().toISOString(), monto: 12,
    moneda: 'USD', estado: 'fallido' }] : [] });
stub.get('/api/w/planes', (_req, res) => res.json(algoBackPlansCurrentResponseFixture()));
stub.post('/api/w/clientes', (_req, res) => res.json({ success: true, data: { tenant_id: 71001 } }));
stub.post('/api/w/sesiones-pago', (req, res) => {
  const state = read();
  const token = `sp_local_${randomUUID()}`;
  const expires = Date.now() + (req.body.proposito === 'eliminar_tarjeta' && state.deletionSessionMs
    ? state.deletionSessionMs : state.shortSession ? 1500 : req.body.proposito === 'agregar_tarjeta' ? state.cardSessionMs ?? 600_000 : 600_000);
  sessions.set(token, { purpose: req.body.proposito, expires });
  res.json({ success: true, data: { token, expira_en: new Date(expires).toISOString() } });
});
stub.get('/api/w/clientes/:id/metodo-pago', (_req, res) => {
  const state = read();
  const card = state.cards.find(card => card.predeterminado) ?? state.cards.at(-1);
  res.json({ success: true, data: { tenant_id: 71001, tiene_tarjeta: Boolean(card),
    apta_para_cobro: Boolean(card) && !state.expiredCard, tarjetas_activas: state.cards.length,
    tarjeta: card ? { metodo_pago_id: card.id, marca: card.marca, ultimos_4: card.ultimos_4,
      texto: `Visa ****${card.ultimos_4}`, vence: state.expiredCard ? '01/2000' : '12/2099',
      vencida: Boolean(state.expiredCard), predeterminada: card.predeterminado } : null } });
  if (state.revokeAfterCheck) { state.cards = []; save(state); }
});
stub.post('/api/w/suscripciones', (req, res) => {
  const state = read();
  if (!state.cards.length) { res.status(409).json({ success: false, code: 'PAYMENT_METHOD_REQUIRED' }); return; }
  const reused=Boolean(state.subscription);
  if(updatedContract){assert.equal(req.body.cobrar_ahora,true);assert.ok(req.get('Idempotency-Key'));state.initialPaid=true;}
  state.subscription = { estado: 'activa', plan: req.body.plan, ciclo: req.body.ciclo,
    proximo_cobro: '2099-01-01' };
  save(state);
  res.status(updatedContract?201:200).json({ success: true, data: { ...detail(state), servicio: 'AlgoCredito',
    ...(updatedContract?{reutilizada:reused,cobro:{resultado:'aprobado',pago_id:73001,monto:849.6,moneda:'DOP',codigo_resultado:'00'}}:{})} });
});
stub.get('/api/w/suscripciones/:id', (_req, res) => {
  const state = read();
  if (!state.subscription) { res.status(404).json({ success: false }); return; }
  res.json({ success: true, data: detail(state) });
});
stub.post('/api/w/suscripciones/:id/plan', (req, res) => {
  const state = read();
  assert.ok(state.subscription);
  if(!updatedContract||req.body.aplicar==='inmediato'){state.subscription.plan = req.body.plan; state.subscription.ciclo = req.body.ciclo;}
  save(state);
  res.json({ success: true, data: { suscripcion_id: 72001, ...req.body, prorrateo: null } });
});
stub.post('/api/w/suscripciones/:id/estado', (req, res) => {
  const state = read(); assert.ok(state.subscription);
  state.subscription.estado = req.body.accion === 'cancelar' ? (updatedContract&&!state.scheduledCancellation?'cancelada':'cancelada_pendiente') : 'activa'; save(state);
  res.json({ success: true, data: { suscripcion_id: 72001, estado: state.subscription.estado } });
});
stub.get('/api/w/suscripciones/:id/pagos', (_req, res) => {
  const n=read().historyRows;
  if(n) {
    const page=Number(_req.query.page??1),offset=(page-1)*25;
    const data=Array.from({length:Math.max(0,Math.min(25,n-offset))},(_,i)=>({pago_id:8800000+offset+i,fecha:new Date(Date.UTC(2030,0,1)-(offset+i)*60000).toISOString(),monto:12,moneda:'USD',estado:'completado',metodo:'tarjeta'}));
    res.json({success:true,data,paginacion:{page,limit:25,total:n}});return;
  }
  const state=read();const data=state.initialPaid?[{pago_id:73001,fecha:'2026-10-13T12:00:00Z',monto:detail(state).monto,moneda:'USD',estado:'completado'}]:[];
  res.json({success:true,data,paginacion:{page:1,limit:25,total:data.length}});
});
// Synthetic initial charge only; loopback stub never reaches a bank.
stub.post('/api/w/suscripciones/:id/cobrar', (_req, res) => {
  const state=read();state.initialPaid=true;save(state);
  res.json({success:true,data:{pago_id:73001,resultado:'aprobado'}});
});
stub.get('/pago-externo/metodos-pago', (_req, res) => {
  const state=read();
  if(state.cards.some(card=>card.id===42)) {
    if((state.confirmationFailures??0)>0) {
      state.confirmationFailures!--;save(state);res.status(503).json({success:false});return;
    }
    if((state.confirmationLagReads??0)>0) {
      state.confirmationLagReads!--;save(state);res.json({success:true,data:state.cards.filter(card=>card.id!==42)});return;
    }
  }
  res.json({success:true,data:state.cards});
});
stub.post('/pago-externo/metodos-pago', (_req, res) => {
  const state = read();
  if (state.threeDs) {
    if(state.initialChallenge) {res.json({success:true,requiere3DS:true,paso:'challenge',sid:'sid_local_0001',challengeUrl:`${cardOrigin}/pagos-3ds/challenge/sid_local_0001`});return;}
    if (state.methodOnlyResponse) {
      res.json({success:true,requiere3DS:true,paso:'method',sid:'sid_local_0001',
        methodFormUrl:`${cardOrigin}/pagos-3ds/method-form/sid_local_0001`}); return;
    }
    res.json({ success: true, requiere3DS: true, sid: 'sid_local_0001',
      iframes: { method: `${cardOrigin}/pagos-3ds/method/sid_local_0001`,
        challenge: `${cardOrigin}/pagos-3ds/challenge/sid_local_0001` } }); return;
  }
  const card: Card = { id: 31 + state.cards.length, marca: 'visa', ultimos_4: '1111', predeterminado: false,verificado:true };
  state.cards.push(card); save(state);
  res.json({ success: true, metodoPago: card });
});
stub.post('/pago-externo/metodos-pago/:id/predeterminado', (req, res) => {
  const state = read(); state.cards.forEach(card => { card.predeterminado = card.id === Number(req.params.id); });
  save(state); res.json({ success: true, message: 'Método predeterminado actualizado' });
});
stub.delete('/pago-externo/metodos-pago/:id', (req, res) => {
  const state = read();
  if (state.deleteBlocked) { res.status(409).json({ success: false, code: state.deleteBlocked,
    message: 'Agrega otra tarjeta antes de retirar esta.' }); return; }
  if (!state.cards.some(card => card.id === Number(req.params.id))) { res.status(404).json({ success: false }); return; }
  state.cards = state.cards.filter(card => card.id !== Number(req.params.id));
  if (state.cards.length && !state.cards.some(card => card.predeterminado)) state.cards.at(-1)!.predeterminado = true;
  save(state); res.json({ success: true, message: 'Método de pago eliminado' });
});
stub.post('/pago-externo/3ds/:sid/continuar', (_req, res) => {
  if(read().challengeOnContinue && read().threeDs!=='approve') {
    res.json({success:true,data:{estado:'desafio_pendiente',challengeUrl:`${cardOrigin}/pagos-3ds/challenge/sid_local_0001`}});return;
  }
  if(read().threeDs==='approve') res.status(201).json({success:true,data:{verificado:true},anulacionOk:true});
  else res.json({success:true});
});
stub.get('/pago-externo/3ds/:sid/estado', (_req, res) => {
  const state = read();
  if(state.threeDsOutcome){res.json({success:true,data:{estado:state.threeDsOutcome}});return;}
  if((state.processingReads??0)>0) {
    state.processingReads!--;
    if(state.persistDuringProcessing && !state.cards.some(card=>card.id===42))
      state.cards.push({id:42,marca:'visa',ultimos_4:'4242',predeterminado:true,verificado:true});
    save(state);res.json({success:true,data:{estado:'procesando'}});return;
  }
  if (state.threeDs === 'approve') {
    const card = { id: 42, marca: 'visa', ultimos_4: '4242', predeterminado: false,verificado:true };
    if (!state.cards.some(method => method.id === 42)) state.cards.push(card);
    save(state); res.json({ success: true, data:{estado: 'aprobada', metodoPago: {...card,verificado:true}} });
  } else if(state.threeDs==='pending'&&(state.challengeOnContinue||state.initialChallenge)) res.json({success:true,data:{estado:'desafio_pendiente',challengeUrl:`${cardOrigin}/pagos-3ds/challenge/sid_local_0001`}});
  else res.json({ success: true, estado: state.threeDs === 'reject' ? 'rechazada' : 'pendiente' });
});
stub.get('/pagos-3ds/:step/:sid', (req, res) => {
  if(req.params.step==='challenge' && process.env.BILLING_E2E_ACS==='1'){res.redirect(302,acsOrigin+'/acs');return;}
  // Presentation-only simulator: script execution is observable, never approval.
  const content = req.params.step === 'challenge'
    ? '<p>Desafío bancario simulado</p><button onclick="this.textContent=\'Respuesta enviada al simulador\'">Confirmar con banco simulado</button>'
    : '<script>document.documentElement.dataset.methodExecuted="true";</script>';
  res.type('html').send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>3DS local</title>${content}`);
});
stub.use((_req, res) => res.status(404).json({ success: false }));
const acs = createHttpsServer({key:readFileSync(resolve(work,'key.pem')),cert:readFileSync(resolve(work,'cert.pem'))},(_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><title>ACS local</title>'+bankChallenge);});
await new Promise<void>(done=>acs.listen(0,'127.0.0.1',done));
acsOrigin=`https://127.0.0.1:${(acs.address() as AddressInfo).port}`;
const s2s = createServer(stub);
const cards = createHttpsServer({ key: readFileSync(resolve(work, 'key.pem')),
  cert: readFileSync(resolve(work, 'cert.pem')) }, stub);
await new Promise<void>(done => s2s.listen(0, '127.0.0.1', done));
await new Promise<void>(done => cards.listen(0, '127.0.0.1', done));
cardOrigin = `https://127.0.0.1:${(cards.address() as AddressInfo).port}`;
Object.assign(process.env, { SUBSCRIPTION_BILLING_AUTHORITY: 'ALGOBACK', BILLING_PROVIDER: 'NONE',
  ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED:String(updatedContract),
  WEB_URL: uiOrigin, PUBLIC_API_URL: `${uiOrigin}/api`, COOKIE_SECURE: 'false',
  ALGOBACK_BILLING_API_BASE_URL: `http://127.0.0.1:${(s2s.address() as AddressInfo).port}`,
  ALGOBACK_BILLING_MODAL_BASE_URL: cardOrigin, ALGOBACK_BILLING_API_KEY: apiKey,
  ALGOBACK_BILLING_HMAC_SECRET: secret, ALGOBACK_BILLING_TIMEOUT_MS: '500',
  ALGOBACK_BILLING_MAX_RETRIES: '0', ALGOBACK_BILLING_BACKOFF_MS: '10' });
const { createApp } = await import('../../src/app.js');
const { pool, withTenant, assertDatabaseMigrations, assertDatabaseSecurity } = await import('../../src/core/database/database.js');
await assertDatabaseMigrations(); await assertDatabaseSecurity();
const role = await pool.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
assert.equal(role.rows[0].rolsuper, false); assert.equal(role.rows[0].rolbypassrls, false);
const tenantId = randomUUID(), ownerId = randomUUID(), roleId = randomUUID();
const password = `Billing-${randomUUID()}`;
const username = `billing-${randomUUID().slice(0, 8)}`;
await pool.query(`INSERT INTO organizations(id,name,slug,contact_email) VALUES($1,'Billing E2E',$2,$3)`,
  [tenantId, username, `${username}@example.test`]);
await withTenant(tenantId, async sql => {
  await sql.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Owner billing',$2,$3,$4)`,
    [ownerId, username, `${username}@example.test`, await bcrypt.hash(password, 10)]);
  await sql.query(`INSERT INTO roles(id,tenant_id,code,name,permissions,is_system,is_owner)
    VALUES($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`, [roleId, tenantId]);
  await sql.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'OWNER',$3)`, [tenantId, ownerId, roleId]);
  await sql.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at,billing_authority)
    SELECT $1,id,'TRIALING',CURRENT_TIMESTAMP+interval '14 days','ALGOBACK' FROM plans WHERE code='TRIAL'`, [tenantId]);
});
if(updatedContract){
  const {AlgoBackProvisioningService}=await import('../../src/modules/subscriptions/algoback/algoback-provisioning.service.js');
  await new AlgoBackProvisioningService().provisionTenant(tenantId); // Existing registration provisioning, not a card session.
}
if(process.env.BILLING_E2E_TERMINAL_RECOVERY==='1'){
  assert.ok(updatedContract);
  let terminalLink='';
  save({...read(),cards:[{id:31,marca:'visa',ultimos_4:'0747',predeterminado:true,verificado:true}],initialPaid:false,
    subscription:{estado:'expirada',plan:'esencial',ciclo:'mensual',proximo_cobro:'2000-10-08'}});
  await withTenant(tenantId,async sql=>{
    const subscription=(await sql.query('SELECT id FROM subscriptions WHERE tenant_id=$1',[tenantId])).rows[0].id;
    const tenantLink=(await sql.query('SELECT id FROM algoback_tenant_links WHERE tenant_id=$1',[tenantId])).rows[0].id;
    await sql.query("UPDATE subscriptions SET status='EXPIRED',trial_ends_at=now()-interval '1 day' WHERE tenant_id=$1",[tenantId]);
    terminalLink=(await sql.query(`INSERT INTO algoback_subscription_links(tenant_id,tenant_link_id,subscription_id,external_reference,
      algoback_subscription_id,requested_plan,requested_cycle,provisioning_status,last_stage)
      VALUES($1,$2,$3,$3,72001,'esencial','mensual','RECONCILIATION_REQUIRED','STATE_CANCELAR_PENDING') RETURNING id`,[tenantId,tenantLink,subscription])).rows[0].id;
  });
  // A historical account already has a confirmed read-only snapshot. Seed it
  // through the canonical reader before inserting the unresolved legacy command.
  const {AlgoBackProvisioningService}=await import('../../src/modules/subscriptions/algoback/algoback-provisioning.service.js');
  await new AlgoBackProvisioningService().syncSubscription(tenantId);
  await withTenant(tenantId,async sql=>{
    await sql.query(`INSERT INTO algoback_operations(id,tenant_id,subscription_link_id,command,fingerprint,status,attempts,correlation_id,
      last_http_status,last_error_code,created_at,started_at,finished_at)
      VALUES($1,$2,$3,'CHANGE_SUBSCRIPTION_STATE',$4,'RECONCILIATION_REQUIRED',1,$5,200,'ALGOBACK_RESPONSE_INVALID',
        now()-interval '10 seconds',now()-interval '10 seconds',now()-interval '5 seconds')`,
      [randomUUID(),tenantId,terminalLink,operationFingerprint({tenantId,command:'CHANGE_SUBSCRIPTION_STATE',target:'72001',serializedBody:JSON.stringify({accion:'cancelar'})}),randomUUID()]);
  });
}
const api = createApp(), web = express();
web.use((req, res, next) => req.path.startsWith('/api/') || req.path.startsWith('/internal/') ? api(req, res, next) : next());
const dist = process.env.BILLING_E2E_FRONTEND_DIR ?? resolve('../frontend/dist/algocredito-frontend');
if(process.env.BILLING_E2E_FRONTEND_DIR) assert.equal(resolve(dist),resolve(work,'frontend/browser'));
if(process.env.BILLING_E2E_EDGE_CSP==='1') {
  const csp=execFileSync(process.env.PYTHON??'python3',['../deployment/tests/lib/render-frontend-csp.py','../deployment/nginx/app.conf.j2',uiOrigin,cardOrigin,...(process.env.BILLING_E2E_ACS==='1'?[acsOrigin]:[])],{encoding:'utf8'}).trim();
  assert.ok(csp.includes(`frame-src 'self' ${cardOrigin}`));
  web.use((_req,res,next)=>{res.setHeader('Content-Security-Policy',csp);next();});
}
web.use(express.static(dist));
web.use((_req, res) => res.sendFile(resolve(dist, 'index.html')));
ui.on('request', web);
writeFileSync(resolve(work, 'ready.json'), JSON.stringify({ uiOrigin, cardOrigin, acsOrigin, tenantId, username, password }), { mode: 0o600 });
writeFileSync(resolve(work, 'database.json'), JSON.stringify({ url: process.env.DATABASE_URL }), { mode: 0o600 });
process.on('SIGTERM', () => { acs.closeAllConnections();acs.close();ui.closeAllConnections(); s2s.closeAllConnections(); cards.closeAllConnections();
  ui.close(); s2s.close(); cards.close(); void pool.end().finally(() => process.exit(0)); });
