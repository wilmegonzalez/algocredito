import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { collectionsRouter } from '../src/modules/collections/collections.routes.js';
import { portfolioAgingRouter } from '../src/modules/portfolio-aging/portfolio-aging.routes.js';
import { portfolioManagementRouter } from '../src/modules/portfolio-management/portfolio-management.routes.js';

test('collections HTTP: permisos reales bloquean consulta, escritura, waiver, aging y cartera',async()=>{
  const app=express();app.use(express.json());
  app.use((req,_res,next)=>{Object.assign(req,{auth:{tenantId:randomUUID(),userId:randomUUID(),roleCode:'CUSTOM',permissions:[]}});next();});
  app.use('/api',collectionsRouter,portfolioAgingRouter,portfolioManagementRouter);
  const id=randomUUID();
  const routes=[['GET','/collections/delinquency'],['GET','/collections/daily'],['GET',`/loans/${id}/collections`],
    ...['actions','promises','agreements','late-fee-waivers'].map(name=>['POST',`/loans/${id}/collections/${name}`]),
    ['GET','/collections/late-fees'],['GET','/collections/late-fee-waivers'],
    ['GET','/portfolio-aging/summary'],['GET','/portfolio-aging/loans'],['GET','/portfolio-aging/history'],
    ['GET','/portfolio-management/assignment-history'],['POST','/portfolio-management/export.csv'],['POST','/portfolio-management/assignment-jobs']];
  const server=app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');const address=server.address();assert.ok(address && typeof address!=='string');
    for(const [method,route] of routes) {
      const res=await fetch(`http://127.0.0.1:${address.port}/api${route}`,{method,headers:{'Content-Type':'application/json'},...(method==='POST'?{body:'{}'}:{})});
      assert.equal(res.status,403,route);assert.equal((await res.json() as {code:string}).code,'PERMISSION_DENIED');
    }
  } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
