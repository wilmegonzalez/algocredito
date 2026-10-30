import {dateTimeText} from '../shared/zod-compat.js';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, ftruncateSync, openSync, readFileSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createCancellationRecoverySchema } from '../modules/internal-platform/cancellation-recovery.contract.js';
import { hashInternalBody, signInternalRequest } from '../modules/internal-platform/internal-platform.signature.js';

const uuid = z.string().guid('Invalid uuid');
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{2,119}$/);
const reason = z.string().trim().min(3).max(500);
const bodySchema = createCancellationRecoverySchema(reason);
const profileSchema = z.object({ origin:z.string().url(), clientId:identifier, keyId:identifier,
  actorId:uuid, secret:z.string().regex(/^[A-Za-z0-9_-]{43,86}$/) }).strict();
const inspectionSchema = z.object({ tenantId:uuid, externalSubscriptionId:z.number().refine(Number.isInteger, 'Expected integer, received float').positive().safe(),
  currentState:z.string(), operation:z.object({id:uuid,status:z.literal('RECONCILIATION_REQUIRED'),
    requestedAt:dateTimeText({offset:true}),cancellationIntentConfirmed:z.boolean()}).nullable(),
  proposals:z.array(z.object({id:uuid,actor_id:uuid,evidence_reference:z.string()})) });
const requestSchema = z.object({ version:z.literal(1), tenantId:uuid, clientId:identifier, actorId:uuid,
  idempotencyKey:uuid, correlationId:uuid, evidenceHash:z.string().regex(/^[a-f0-9]{64}$/), body:bodySchema }).strict();
const resultSchema = z.object({ status:z.enum(['REVIEW_REQUIRED','RESOLVED']), proposalId:uuid,
  operationId:uuid, externalSubscriptionId:z.number().refine(Number.isInteger, 'Expected integer, received float').positive().safe() });
const receiptSchema = z.object({ version:z.literal(1), status:z.literal('CONFIRMED'), request:requestSchema, result:resultSchema }).strict();

const usage = `Recuperación auditada de cancelación (sin cobros ni cancelaciones remotas).
inspect --profile FILE --tenant UUID --output FILE
prepare-proposal --profile FILE --inspection FILE --evidence FILE --reference REF --confirmed-at ISO --reason TEXT --output FILE
prepare-approval --profile FILE --receipt FILE --evidence FILE --reason TEXT --output FILE
submit --profile FILE --request FILE --evidence FILE --output FILE --execute
Cada archivo de salida debe ser nuevo. No genere otra solicitud tras un timeout.
No se generan identidades, claves HMAC, fechas de confirmación ni aprobaciones.`;

class RejectedRequest extends Error {
  constructor(readonly status:number,readonly code:string){super(code);}
}
const safeServerCodes=new Set(['INTERNAL_API_DISABLED','INVALID_MACHINE_CREDENTIAL','STALE_MACHINE_REQUEST',
  'INVALID_MACHINE_SIGNATURE','MACHINE_REQUEST_REPLAYED','INDEPENDENT_REVIEW_REQUIRED',
  'RECOVERY_EVIDENCE_TIME_INVALID','RECOVERY_OPERATION_NOT_PENDING','RECOVERY_OPERATION_SUPERSEDED',
  'RECOVERY_CANCELLATION_INTENT_REQUIRED','RECOVERY_REMOTE_STATE_CONFLICT','RECOVERY_IDENTITY_MISMATCH',
  'RECOVERY_REVIEW_IDENTITY_MISMATCH','RECOVERY_PROPOSAL_NOT_FOUND','ALGOBACK_AUTHORITY_REQUIRED']);

function fail(code:string):never { throw new Error(code); }
function readFile(path:string, privateFile=false, limit=65536):Buffer {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const stat=fstatSync(fd);
    if(!stat.isFile() || stat.size>limit)fail('INVALID_FILE');
    if(privateFile && ((stat.mode&0o077)!==0 || (process.getuid && stat.uid!==process.getuid())))fail('PRIVATE_PROFILE_REQUIRED');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}
function jsonFile(path:string):unknown { return JSON.parse(readFile(path,true).toString('utf8')); }
function evidenceHash(path:string):string { return hashInternalBody(readFile(path,false,16*1024*1024)); }
function outputFile(path:string, value:unknown):void {
  const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,0o600);
  try { writeSync(fd,JSON.stringify(value,null,2)+'\n');fsyncSync(fd); } finally {closeSync(fd);}
}
function originOf(raw:string):string {
  const url=new URL(raw);
  if(url.username||url.password||url.search||url.hash||url.pathname!=='/'
    || (url.protocol!=='https:' && !(url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname))))fail('INVALID_ORIGIN');
  return url.origin;
}
function parseArgs(args:string[]):{command:string;options:Record<string,string>} {
  const [command,...rest]=args;
  const allowed:Record<string,string[]>={inspect:['profile','tenant','output'],
    'prepare-proposal':['profile','inspection','evidence','reference','confirmed-at','reason','output'],
    'prepare-approval':['profile','receipt','evidence','reason','output'],
    submit:['profile','request','evidence','output','execute']};
  if(!command||!allowed[command])fail('INVALID_ARGUMENTS');
  const options:Record<string,string>={};
  while(rest.length){
    const arg=rest.shift()!;const key=arg.startsWith('--')?arg.slice(2):'';
    if(!allowed[command]!.includes(key)||options[key]!==undefined)fail('INVALID_ARGUMENTS');
    if(key==='execute'){options[key]='true';continue;}
    const value=rest.shift();if(!value||value.startsWith('--'))fail('INVALID_ARGUMENTS');options[key]=value;
  }
  if(allowed[command]!.some(key=>key!=='execute'&&!options[key]))fail('INVALID_ARGUMENTS');
  return {command,options};
}

export async function runRecoveryCli(args:string[], dependencies:{fetch?:typeof fetch;print?:(message:string)=>void}={}):Promise<void> {
  const print=dependencies.print??console.log;
  if(args.length===1&&['--help','-h'].includes(args[0]!)){print(usage);return;}
  const {command,options:o}=parseArgs(args);
  const profile=profileSchema.parse(jsonFile(o.profile!));const origin=originOf(profile.origin);
  if(Buffer.from(profile.secret,'base64url').length<32)fail('INVALID_PROFILE');
  const transport=dependencies.fetch??fetch;
  const fresh=(tenantId:string,body:z.infer<typeof bodySchema>,hash:string)=>requestSchema.parse({version:1,
    tenantId,clientId:profile.clientId,actorId:profile.actorId,idempotencyKey:randomUUID(),correlationId:randomUUID(),evidenceHash:hash,body});
  const send=async(tenantId:string,request?:z.infer<typeof requestSchema>)=>{
    const method=request?'POST':'GET',body=request?JSON.stringify(request.body):'';
    const path=`/internal/platform/tenants/${tenantId}/subscription/cancellation-recovery`;
    const context={method,path,clientId:profile.clientId,keyId:profile.keyId,
      timestamp:String(Math.floor(Date.now()/1000)),nonce:randomUUID(),correlationId:request?.correlationId??randomUUID(),
      actorId:profile.actorId,idempotencyKey:request?.idempotencyKey??'',bodyHash:hashInternalBody(body)};
    const response=await transport(origin+path,{method,body:request?body:undefined,redirect:'error',signal:AbortSignal.timeout(20000),headers:{
      'Content-Type':'application/json','X-Internal-Client-Id':context.clientId,'X-Internal-Key-Id':context.keyId,
      'X-Internal-Timestamp':context.timestamp,'X-Internal-Nonce':context.nonce,'X-Correlation-Id':context.correlationId,
      'X-Platform-Actor-Id':context.actorId,'Idempotency-Key':context.idempotencyKey,
      'X-Content-SHA256':context.bodyHash,'X-Internal-Signature':signInternalRequest(profile.secret,context)}});
    const chunks:Uint8Array[]=[];let bytes=0;
    if(!response.body)fail('EMPTY_RESPONSE');
    for await(const chunk of response.body){bytes+=chunk.byteLength;if(bytes>65536){fail('RESPONSE_TOO_LARGE');}chunks.push(chunk);}
    const value:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!response.ok){
      const code=value&&typeof value==='object'&&'code' in value?value.code:undefined;
      if(response.status>=400&&response.status<500)throw new RejectedRequest(response.status,
        typeof code==='string'&&safeServerCodes.has(code)?code:'REQUEST_REJECTED');
      fail('SERVER_RESULT_UNKNOWN');
    }
    return value;
  };
  if(command==='inspect'){
    const tenantId=uuid.parse(o.tenant);
    // Reserve the output before the authenticated request, to avoid accidental overwrites.
    const fd=openSync(o.output!,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,0o600);
    try {const value=inspectionSchema.parse({...await send(tenantId) as object,tenantId});writeSync(fd,JSON.stringify(value,null,2)+'\n');fsyncSync(fd);}
    finally {closeSync(fd);}
    print('Inspección guardada. No resuelve la operación ni habilita acceso pagado.');return;
  }
  if(command==='prepare-proposal'){
    const inspection=inspectionSchema.parse(jsonFile(o.inspection!));
    if(!inspection.operation?.cancellationIntentConfirmed)fail('CANCELLATION_INTENT_REQUIRED');
    if(!['cancelada','expirada'].includes(inspection.currentState))fail('TERMINAL_STATE_REQUIRED');
    const confirmed=o['confirmed-at']!,instant=Date.parse(confirmed);
    if(!Number.isFinite(instant)||instant<Date.parse(inspection.operation.requestedAt)||instant>Date.now())fail('INVALID_EVIDENCE_TIME');
    const hash=evidenceHash(o.evidence!);
    outputFile(o.output!,fresh(inspection.tenantId,bodySchema.parse({stage:'PROPOSE',operationId:inspection.operation.id,
      externalSubscriptionId:inspection.externalSubscriptionId,evidence:{reference:o.reference,sha256:hash,confirmedAt:confirmed},reason:o.reason}),hash));
    print('Propuesta preparada localmente. Revise el archivo antes de submit --execute.');return;
  }
  if(command==='prepare-approval'){
    const receipt=receiptSchema.parse(jsonFile(o.receipt!));
    if(receipt.request.body.stage!=='PROPOSE'||receipt.result.status!=='REVIEW_REQUIRED')fail('PROPOSAL_RECEIPT_REQUIRED');
    if(receipt.request.actorId===profile.actorId)fail('INDEPENDENT_REVIEW_REQUIRED');
    if(receipt.request.clientId!==profile.clientId)fail('REVIEW_AUTHORITY_MISMATCH');
    if(evidenceHash(o.evidence!)!==receipt.request.evidenceHash)fail('EVIDENCE_HASH_MISMATCH');
    outputFile(o.output!,fresh(receipt.request.tenantId,bodySchema.parse({stage:'APPROVE',proposalId:receipt.result.proposalId,reason:o.reason}),receipt.request.evidenceHash));
    print('Aprobación preparada. La segunda persona debe revisar la evidencia y autorizar submit --execute.');return;
  }
  if(o.execute!=='true')fail('EXECUTE_REQUIRED');
  const request=requestSchema.parse(jsonFile(o.request!));
  if(request.clientId!==profile.clientId||request.actorId!==profile.actorId)fail('REQUEST_IDENTITY_MISMATCH');
  if(evidenceHash(o.evidence!)!==request.evidenceHash
    || (request.body.stage==='PROPOSE'&&request.body.evidence.sha256!==request.evidenceHash))fail('EVIDENCE_HASH_MISMATCH');
  const fd=openSync(o.output!,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,0o600);
  const save=(value:unknown)=>{ftruncateSync(fd,0);writeSync(fd,JSON.stringify(value,null,2)+'\n',0,'utf8');fsyncSync(fd);};
  try {
    save({version:1,status:'UNKNOWN',request});
    const result=resultSchema.parse(await send(request.tenantId,request));
    if(request.body.stage==='PROPOSE'&&(result.status!=='REVIEW_REQUIRED'||result.operationId!==request.body.operationId||result.externalSubscriptionId!==request.body.externalSubscriptionId))fail('RESPONSE_MISMATCH');
    if(request.body.stage==='APPROVE'&&(result.status!=='RESOLVED'||result.proposalId!==request.body.proposalId))fail('RESPONSE_MISMATCH');
    save({version:1,status:'CONFIRMED',request,result});
    print(result.status==='RESOLVED'?'Revisión resuelta. Consulte Billing; no se cobró ni se concedió acceso pagado.':'Propuesta registrada; falta aprobación independiente.');
  } catch(error) {
    if(error instanceof RejectedRequest){
      save({version:1,status:'REJECTED',httpStatus:error.status,code:error.code,request});
      print('Solicitud rechazada: '+error.code+'. Conserve los archivos; revise la causa antes de continuar.');
      fail(error.code);
    }
    print('Resultado no confirmado. Conserve esta solicitud y su clave; inspeccione antes de reintentar. No prepare otra solicitud.');
    fail('RESULT_UNKNOWN');
  } finally {closeSync(fd);}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  runRecoveryCli(process.argv.slice(2)).catch(error=>{
    const code=error instanceof Error&&/^[A-Z][A-Z0-9_]+$/.test(error.message)?error.message:'INVALID_INPUT_OR_LOCAL_FILE';
    console.error(code+' — revise la guía de recuperación; no se muestran credenciales ni respuestas sin filtrar.');process.exitCode=1;
  });
}
