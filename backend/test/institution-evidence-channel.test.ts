import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,writeFile,chmod,rm} from 'node:fs/promises';
import {createServer,type Server} from 'node:http';
import {startEvidenceSocket,requestEvidence,capabilityClaims,readEvidenceKey} from '../src/institution-evidence/channel.js';
const close=(server:Server)=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});
test('Evidence Unix transport: key expiration, rotation, concurrency and partial/MAC responses',async t=>{
 const dir=await mkdtemp('/tmp/ac-channel-');await chmod(dir,0o710);t.after(()=>rm(dir,{recursive:true,force:true}));
 const keyFile=dir+'/key',socket=dir+'/read.sock',secret=randomBytes(32).toString('base64url');
 const put=(value:string,expires=Date.now()+60000)=>writeFile(keyFile,JSON.stringify({secret:value,expiresAt:new Date(expires).toISOString()}),{mode:0o600});await put(secret);
 const config={socket,keyFile};let release:(()=>void)|undefined,gate:Promise<void>|undefined,denied=0;
 const server=await startEvidenceSocket(config,{admit:async()=>{},capability:async()=>{await gate;},read:async()=>({}),denied:async()=>{denied++;}});
 try{
  assert.equal((await requestEvidence(config,capabilityClaims())).protocol,'algocredito-institution-evidence/1');
  await put(secret,Date.now()-1);await assert.rejects(readEvidenceKey(keyFile));await put(randomBytes(32).toString('base64url'));
  assert.equal((await requestEvidence(config,capabilityClaims())).protocol,'algocredito-institution-evidence/1');
  gate=new Promise<void>(resolve=>{release=resolve;});
  const first=requestEvidence(config,capabilityClaims()),second=requestEvidence(config,capabilityClaims());
  await new Promise(resolve=>setTimeout(resolve,30));await assert.rejects(requestEvidence(config,capabilityClaims()));release!();await Promise.all([first,second]);assert.ok(denied>0);
 }finally{release?.();await close(server);}
 for(const partial of [false,true]){
  const bad=createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'application/json','Content-Length':partial?100:2,'X-Evidence-Mac':'x'.repeat(43)});res.end('{}');if(partial)res.socket?.destroy();});
  await new Promise<void>(resolve=>bad.listen(socket,resolve));
  try{await assert.rejects(requestEvidence(config,capabilityClaims()));}finally{await close(bad);}
 }
});
