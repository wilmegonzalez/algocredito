import assert from 'node:assert/strict';
import test from 'node:test';
import type {AddressInfo} from 'node:net';
import {gzipSync} from 'node:zlib';
import {platformMailAvailable} from '../src/shared/platform-mail.js';

test('MVP público: no rutas Admin ni recuperaciones incompletas cuando el correo está deshabilitado',async t=>{
 const previous=process.env.PLATFORM_MAIL_MODE;process.env.PLATFORM_MAIL_MODE='disabled';
 const {createApp}=await import('../src/app.js');
 const {closeDatabase}=await import('../src/core/database/connection.js');
 const server=createApp().listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await closeDatabase();if(previous===undefined)delete process.env.PLATFORM_MAIL_MODE;else process.env.PLATFORM_MAIL_MODE=previous;});
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 assert.equal(platformMailAvailable(),false);
 for(const [path,status] of [['/admin-api/health',404],['/admin-api/auth/login',404],['/api/admin-api/security/admins',401]] as const){
   // /api usa el control de acceso público antes de resolver rutas desconocidas.
   const response=await fetch(base+path);assert.equal(response.status,status,path);
 }
 const config=await fetch(base+'/api/platform/config');assert.equal(config.status,200);assert.equal((await config.json()).passwordRecoveryEnabled,false);
 // Una carga comprimida inválida se rechaza y el proceso continúa atendiendo.
 const malformedGzip=Buffer.concat([gzipSync('{}'),Buffer.from('invalid trailing gzip bytes')]);
 const compressed=await fetch(base+'/api/auth/password-recovery',{method:'POST',headers:{'content-type':'application/json','content-encoding':'gzip'},body:malformedGzip});
 assert.equal(compressed.status,400);
 assert.equal((await fetch(base+'/api/platform/config')).status,200);
 for(const path of ['/api/auth/password-recovery','/api/auth/password-recovery/verify','/api/auth/password-recovery/complete']){
  const response=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'synthetic@example.test',token:'x'.repeat(43),password:'Synthetic-Password-123!'})});
  assert.equal(response.status,503,path);assert.equal((await response.json()).code,'PASSWORD_RECOVERY_UNAVAILABLE');
 }
});

test('MVP: SMTP incompleto no habilita recuperaciones; spool se rechaza en producción',()=>{
 const names=['NODE_ENV','PLATFORM_MAIL_MODE','PLATFORM_SMTP_HOST','PLATFORM_SMTP_FROM_EMAIL','PLATFORM_MAIL_SPOOL_DIR'];
 const previous=Object.fromEntries(names.map(name=>[name,process.env[name]]));
 try{
  process.env.PLATFORM_MAIL_MODE='smtp';delete process.env.PLATFORM_SMTP_HOST;delete process.env.PLATFORM_SMTP_FROM_EMAIL;
  assert.equal(platformMailAvailable(),false);
  process.env.NODE_ENV='production';process.env.PLATFORM_MAIL_MODE='spool';
  assert.throws(()=>platformMailAvailable(),/no está permitido en producción/);
 }finally{for(const name of names){if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];}}
});
