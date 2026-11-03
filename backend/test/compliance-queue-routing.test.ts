import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { customersRouter } from '../src/modules/customers/customers.routes.js';
import { accountsRouter } from '../src/modules/accounts/accounts.routes.js';

for (const routers of [[customersRouter, accountsRouter], [accountsRouter, customersRouter]]) {
 test(`compliance collection reserves UUID detail path, customers first=${routers[0]===customersRouter}`, async()=>{
  const app=express();
  app.use((req,_res,next)=>{Object.assign(req,{auth:{tenantId:randomUUID(),userId:randomUUID(),roleCode:'CUSTOM',permissions:['clients.view']}});next();});
  for(const router of routers)app.use('/api',router);
  app.use((error:any,_req:any,res:any,_next:any)=>res.status(400).json({issues:error.issues}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
   const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}/api`;
   const queue=await fetch(base+'/clients/compliance-reviews?search=a&page=1&pageSize=20');
   assert.equal(queue.status,403);assert.equal((await queue.json() as any).code,'PERMISSION_DENIED');
   const invalid=await fetch(base+'/clients/a');assert.equal(invalid.status,400);
   assert.ok((await invalid.json() as any).issues.some((issue:any)=>issue.format==='guid' && issue.message==='Invalid uuid'));
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
 });
}
