import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { authRateLimiter } from '../src/modules/auth/auth-flow.service.js';
import { config } from '../src/core/config/environment.js';
function call(path: string, ip: string, userId?: string) {
  let status = 200, passed = false;
  const headers: Record<string,string> = {};
  const req = { method:'POST', route:{path}, ip, socket:{}, ...(userId ? {auth:{userId}} : {}) } as unknown as Request;
  const res = { setHeader:(key:string,value:string)=>{headers[key]=value;},status:(value:number)=>{status=value;return res;},json:()=>res } as unknown as Response;
  authRateLimiter(req,res,()=>{passed=true;});
  return {status,passed,headers};
}
test('MFA enrollment and passkey requests cannot exhaust password login bucket',()=> {
  const paths=['/mfa/enrollment/confirm','/passkeys/login/options','/refresh'];
  for(const [index,path] of paths.entries()) {
    const ip='192.0.2.'+(index+82);
    for(let n=0;n<config.AUTH_RATE_LIMIT_MAX;n++) assert.equal(call(path,ip).passed,true);
    assert.equal(call(path,ip).status,429);
    assert.equal(call('/login',ip).passed,true,`${path} polluted login`);
  }
});
test('authenticated MFA quota belongs to trusted user, not every user behind the same proxy',()=> {
  for(let n=0;n<config.AUTH_RATE_LIMIT_MAX;n++)assert.equal(call('/mfa/enrollment/confirm','192.0.2.92','first-user').passed,true);
  assert.equal(call('/mfa/enrollment/confirm','192.0.2.92','first-user').status,429);
  assert.equal(call('/mfa/enrollment/confirm','192.0.2.92','second-user').passed,true);
});

test('each password bucket enforces 429 and Retry-After until its window expires',()=> {
  const realNow=Date.now;
  let clock=realNow(); Date.now=()=>clock;
  try {
    for(let n=0;n<config.AUTH_RATE_LIMIT_MAX;n++)assert.equal(call('/login','192.0.2.112').passed,true);
    const denied=call('/login','192.0.2.112');assert.equal(denied.status,429);
    assert.equal(Number(denied.headers['Retry-After']),Math.ceil(config.AUTH_RATE_LIMIT_WINDOW_MS/1000));
    clock+=config.AUTH_RATE_LIMIT_WINDOW_MS+1;
    assert.equal(call('/login','192.0.2.112').passed,true);
  } finally {Date.now=realNow;}
});

test('production loopback proxy boundary selects actual client and ignores forged XFF prefixes', async()=> {
  const {spawnSync}=await import('node:child_process');
  const code=`
    import assert from 'node:assert/strict';
    import express from 'express';
    import {once} from 'node:events';
    import {createApp} from './src/app.ts';
    import {pool} from './src/core/database/database.ts';
    const production=createApp();
    assert.equal(production.get('trust proxy'),'loopback');
    const trust=production.get('trust proxy fn');
    assert.equal(trust('203.0.113.19',0),false);
    assert.equal(trust('127.0.0.1',0),true);
    assert.equal(trust('::1',0),true);
    assert.equal(trust('::ffff:127.0.0.1',0),true);
    assert.equal(trust('::ffff:203.0.113.19',0),false);
    assert.equal(trust('::ffff:10.0.0.1',0),false);
    const proxyaddr=(await import('node:module')).createRequire(import.meta.url)('proxy-addr');
    for (const remoteAddress of ['203.0.113.19','::ffff:203.0.113.19']) {
      const req={socket:{remoteAddress},connection:{remoteAddress},headers:{'x-forwarded-for':'198.51.100.99'}};
      assert.equal(proxyaddr(req,trust),remoteAddress,remoteAddress+' must not trust a spoofed X-Forwarded-For');
    }
    const app=express();app.set('trust proxy',production.get('trust proxy'));
    app.get('/probe',(req,res)=>res.json({ip:req.ip}));
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    const url='http://127.0.0.1:'+server.address().port+'/probe';
    try {
      assert.equal((await (await fetch(url,{headers:{'X-Forwarded-For':'203.0.113.19'}})).json()).ip,'203.0.113.19');
      assert.equal((await (await fetch(url,{headers:{'X-Forwarded-For':'198.51.100.99, 203.0.113.19'}})).json()).ip,'203.0.113.19');
      assert.equal((await (await fetch(url,{headers:{'X-Forwarded-For':'203.0.113.20'}})).json()).ip,'203.0.113.20');
    } finally {await new Promise(resolve=>server.close(resolve));await pool.end();}
  `;
  const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',code],{cwd:process.cwd(),env:{...process.env,TRUST_PROXY:'true'},encoding:'utf8',timeout:15000});
  assert.equal(child.status,0,child.stderr);
});
