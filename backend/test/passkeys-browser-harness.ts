// Isolated browser harness ONLY. Not imported by production or exposed in deployment.
import express from 'express';
import { createServer,request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import * as OTPAuth from 'otpauth';
import { createApp } from '../src/app.js';
import { pool } from '../src/core/database/database.js';
import { seedCashTenant } from './helpers/cash-fixture.js';
import { encryptMfaSecret } from '../src/modules/mfa/mfa-crypto.service.js';

const database = new URL(process.env.DATABASE_URL!);
if (process.env.APP_PASSKEY_E2E !== '1' || database.pathname !== '/algocredito_test'
  || !['127.0.0.1','localhost'].includes(database.hostname)) throw new Error('Disposable local test database required.');
const client=await pool.connect();
const fixture=await seedCashTenant(client,{label:'PasskeyBrowser'});
const password=`Ephemeral-${randomUUID()}`;
const otp=new OTPAuth.TOTP({secret:new OTPAuth.Secret({size:20}),digits:6,period:30});
const secret=encryptMfaSecret(otp.secret.base32);
await client.query('UPDATE users SET password_hash=$2 WHERE id=$1',[fixture.ownerId,await bcrypt.hash(password,10)]);
await client.query(`UPDATE memberships SET mfa_enabled=true,mfa_secret_ciphertext=$3,mfa_secret_iv=$4,
  mfa_secret_auth_tag=$5,mfa_key_version=$6 WHERE tenant_id=$1 AND user_id=$2`,
[fixture.tenantId,fixture.ownerId,secret.ciphertext,secret.iv,secret.authTag,secret.keyVersion]);
const user=(await client.query('SELECT username FROM users WHERE id=$1',[fixture.ownerId])).rows[0];client.release();
const api=createApp().listen(0,'127.0.0.1');
await new Promise<void>(resolve=>api.once('listening',resolve));
const address=api.address(); if(!address || typeof address==='string')throw new Error('API address unavailable');
const web=express();
web.get('/__passkey-test/fixture',(_req,res)=>res.json({username:user.username,password}));
web.get('/__passkey-test/totp',(_req,res)=>res.json({code:otp.generate()}));
web.use('/api',(req,res)=> {
  const upstream=request({hostname:'127.0.0.1',port:address.port,path:req.originalUrl,method:req.method,headers:req.headers}, reply=> {
    res.statusCode=reply.statusCode??502;
    for(const [name,value] of Object.entries(reply.headers))if(value!==undefined)res.setHeader(name,value);
    reply.pipe(res);
  });
  upstream.on('error',()=>res.status(502).end());req.pipe(upstream);
});
const root=fileURLToPath(new URL('../../frontend/dist/algocredito-frontend/',import.meta.url));
web.use(express.static(root));web.get('/{*path}',(_req,res)=>res.sendFile(`${root}index.html`));
const server=createServer(web);
server.listen(Number(process.env.APP_PASSKEY_E2E_PORT),'localhost',()=>console.log('PASSKEY_BROWSER_HARNESS_READY'));
process.on('SIGTERM',()=>{server.close();api.close();void pool.end().finally(()=>process.exit(0));});
