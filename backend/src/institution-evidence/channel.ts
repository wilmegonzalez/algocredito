import { constants } from 'node:fs';
import { open, lstat, unlink, chmod, chown } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, isAbsolute } from 'node:path';
import { EVIDENCE_PROTOCOL, EVIDENCE_PATH, EvidenceRequestVerifier, signEvidenceRequest, evidenceResponseMac, verifyEvidenceResponse, type EvidenceClaims } from './protocol.js';
const MAX_RESPONSE=14*1024*1024;
export class EvidenceChannelError extends Error { constructor(){super('INSTITUTION_DOCUMENT_REVIEW_UNAVAILABLE');} }
export interface EvidenceChannelConfig { socket:string; keyFile:string; gid?:number }
export function evidenceChannelConfig():EvidenceChannelConfig|null {
 const socket=process.env.INSTITUTION_EVIDENCE_SOCKET,keyFile=process.env.INSTITUTION_EVIDENCE_KEY_FILE;
 if(!socket&&!keyFile)return null;
 if(!socket||!keyFile||!isAbsolute(socket)||!isAbsolute(keyFile)||socket.length>100||socket.includes('\0'))throw new EvidenceChannelError();
 const gid=process.env.INSTITUTION_EVIDENCE_SOCKET_GID;
 if(gid&&!/^\d+$/.test(gid))throw new EvidenceChannelError();
 return {socket,keyFile,...(gid?{gid:Number(gid)}:{})};
}
export async function readEvidenceKey(file:string):Promise<string>{
 let handle;
 try{
  handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const st=await handle.stat();
  if(!st.isFile()||st.nlink!==1||st.size>512||(st.mode&0o027)!==0||![0,process.geteuid!()].includes(st.uid))throw new EvidenceChannelError();
  const raw=Buffer.alloc(513);const read=await handle.read(raw,0,raw.length,0);
  if(read.bytesRead!==st.size)throw new EvidenceChannelError();
  const key=JSON.parse(raw.subarray(0,read.bytesRead).toString());
  if(Object.keys(key).sort().join(',')!=='expiresAt,secret'||!(/^[A-Za-z0-9_-]{43}$/).test(key.secret)||Buffer.from(key.secret,'base64url').length!==32
   ||typeof key.expiresAt!=='string'||!Number.isFinite(Date.parse(key.expiresAt))||Date.parse(key.expiresAt)<=Date.now())throw new EvidenceChannelError();
  return key.secret;
 }catch{throw new EvidenceChannelError();}finally{await handle?.close();}
}
function safeParent(st:Awaited<ReturnType<typeof lstat>>){return st.isDirectory()&&(Number(st.mode)&0o027)===0;}
export interface CustodianDependencies {
 admit:(claims:EvidenceClaims,nonce:string,timestamp:string)=>Promise<void>;
 read:(claims:EvidenceClaims)=>Promise<unknown>;
 capability:()=>Promise<void>;
 denied:(claims:EvidenceClaims|null)=>Promise<void>;
}
/** Only this private listener owns these paths. Never mount it in createApp. */
export async function startEvidenceSocket(config:EvidenceChannelConfig,dep:CustodianDependencies):Promise<Server>{
 await readEvidenceKey(config.keyFile);
 const parent=await lstat(dirname(config.socket));
 if(!safeParent(parent)||parent.uid!==process.geteuid!())throw new EvidenceChannelError();
 const old=await lstat(config.socket).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
 if(old){
  if(!old.isSocket()||old.uid!==process.geteuid!())throw new EvidenceChannelError();
  // Never unlink a listener which is still serving, even on a second startup.
  const active=await new Promise<boolean>(resolve=>{const r=request({socketPath:config.socket,path:'/',timeout:500,signal:AbortSignal.timeout(500)},()=>{r.destroy();resolve(true);});r.on('error',(e:NodeJS.ErrnoException)=>resolve(e.code!=='ECONNREFUSED'&&e.code!=='ENOENT'));r.on('timeout',()=>{r.destroy();resolve(true);});r.end();});
  if(active)throw new EvidenceChannelError();
  await unlink(config.socket);
 }
 let inFlight=0;const admissions=new Map<string,{at:number;n:number}>();
 const server=createServer({maxHeaderSize:4096},async(req,res)=>{
  let claims:EvidenceClaims|null=null,secret:string|null=null;const nonce=String(req.headers['x-evidence-nonce']??'');
  const respond=(status:number,value:unknown)=>{if(res.destroyed||res.writableEnded)return;const bytes=Buffer.from(JSON.stringify(value));res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Content-Length':bytes.length,...(secret?{'X-Evidence-Mac':evidenceResponseMac(secret,nonce,status,bytes)}:{})});res.end(bytes);};
  if(inFlight>=2){req.resume();try{await dep.denied(null);}catch{/* Already denied. */}respond(503,{code:'EVIDENCE_UNAVAILABLE'});return;}inFlight++;
  const deadline=setTimeout(()=>{res.destroy();req.destroy();},5000);deadline.unref();
  try{
   if(req.method!=='POST'||req.url!==EVIDENCE_PATH||req.headers['content-type']!=='application/json'||req.headers.authorization||req.headers.cookie)throw new EvidenceChannelError();
   const parts:Buffer[]=[];let size=0;
   for await(const part of req){size+=part.length;if(size>2048)throw new EvidenceChannelError();parts.push(part);}
   secret=await readEvidenceKey(config.keyFile);
   const timestamp=String(req.headers['x-evidence-time']??'');
   claims=new EvidenceRequestVerifier(secret).verify(Buffer.concat(parts),timestamp,nonce,String(req.headers['x-evidence-signature']??''));
   const now=Date.now();for(const [k,v]of admissions)if(now-v.at>60_000)admissions.delete(k);
   const rate=admissions.get(claims.actorId)??{at:now,n:0};
   if(admissions.size>=128&&!admissions.has(claims.actorId)||++rate.n>120)throw new EvidenceChannelError();admissions.set(claims.actorId,rate);
   await dep.admit(claims,nonce,timestamp); // Durable nonce and mandatory audit, BEFORE any file read.
   if(claims.purpose==='CAPABILITY'){await dep.capability();respond(200,{protocol:EVIDENCE_PROTOCOL});}
   else respond(200,await dep.read(claims));
  }catch{
   try{await dep.denied(claims);}catch{/* No bytes or success may escape after mandatory audit failure. */}
   if(!res.headersSent)respond(503,{code:'EVIDENCE_UNAVAILABLE'});
  }finally{clearTimeout(deadline);inFlight--;}
 });
 server.maxConnections=4;server.maxRequestsPerSocket=1;server.requestTimeout=4000;server.headersTimeout=5000;server.keepAliveTimeout=1;
 server.on('connection',s=>{s.setTimeout(5000,()=>s.destroy());});
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(config.socket,resolve);});
 try{
  if(config.gid!==undefined)await chown(config.socket,process.geteuid!(),config.gid);
  await chmod(config.socket,0o620);
 }catch(error){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));throw error;}
 // Node removes its Unix pathname on normal close; SIGKILL leaves it for the
 // guarded stale-listener probe at startup. Do not asynchronously unlink a new socket.
 return server;
}
export async function requestEvidence(config:EvidenceChannelConfig,claims:EvidenceClaims):Promise<Record<string,unknown>>{
 try{
  const st=await lstat(config.socket),parent=await lstat(dirname(config.socket));
  if(!st.isSocket()||!safeParent(parent))throw new EvidenceChannelError();
  const secret=await readEvidenceKey(config.keyFile),nonce=randomBytes(32).toString('base64url'),timestamp=String(Date.now());
  const signed=signEvidenceRequest(secret,claims,timestamp,nonce);
  return await new Promise((resolve,reject)=>{
   const fail=()=>reject(new EvidenceChannelError());
   const r=request({socketPath:config.socket,path:EVIDENCE_PATH,method:'POST',agent:false,timeout:5000,signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json','Content-Length':signed.body.length,'X-Evidence-Time':timestamp,'X-Evidence-Nonce':nonce,'X-Evidence-Signature':signed.signature}},res=>{
    let size=0;const chunks:Buffer[]=[];
    res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>MAX_RESPONSE){res.destroy();fail();}else chunks.push(chunk);});
    res.on('error',fail);res.on('aborted',fail);
    res.on('end',()=>{try{const bytes=Buffer.concat(chunks);if(!res.complete||Number(res.headers['content-length'])!==size||!verifyEvidenceResponse(secret,nonce,res.statusCode??0,bytes,String(res.headers['x-evidence-mac']??''))||res.statusCode!==200)throw new EvidenceChannelError();resolve(JSON.parse(bytes.toString()));}catch{fail();}});
   });r.on('error',fail);r.on('timeout',()=>{r.destroy();fail();});r.end(signed.body);
  });
 }catch{throw new EvidenceChannelError();}
}
export const capabilityClaims=():EvidenceClaims=>({tenantId:'00000000-0000-4000-8000-000000000000',linkId:'00000000-0000-4000-8000-000000000000',documentId:'00000000-0000-4000-8000-000000000000',actorId:'00000000-0000-4000-8000-000000000000',sessionId:'00000000-0000-4000-8000-000000000000',expectedVersion:1,purpose:'CAPABILITY'});
export async function evidenceCapability(){try{const c=evidenceChannelConfig();return !!c&&(await requestEvidence(c,capabilityClaims())).protocol===EVIDENCE_PROTOCOL;}catch{return false;}}
export function nonceUuid(nonce:string){const h=createHash('sha256').update(nonce).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20,32)}`;}
