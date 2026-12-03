import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,link,rm,rename,chmod} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readConfinedEvidence,readConfinedReportLogo} from '../dist/institution-evidence/confined-reader.js';
const bytes=Buffer.from('%PDF-1.7\nSynthetic legal evidence only.\n');
async function fixture(t){
 const root=await mkdtemp('/tmp/evidence-');await chmod(root,0o700);
 t.after(()=>rm(root,{recursive:true,force:true}));
 const tenantId=randomUUID(),id=randomUUID(),storageKey=`${tenantId}/${id.slice(0,2)}/${id}.pdf`;
 await mkdir(`${root}/${tenantId}/${id.slice(0,2)}`,{recursive:true,mode:0o700});
 await writeFile(`${root}/${storageKey}`,bytes,{mode:0o600});
 return {root,path:`${root}/${storageKey}`,meta:{tenantId,storageKey,sha256:createHash('sha256').update(bytes).digest('hex'),byteSize:bytes.length,mimeType:'application/pdf'}};
}
test('Linux: authorized metadata yields exact bytes; traversal, other tenant and path inputs denied',async t=>{
 const f=await fixture(t);assert.deepEqual(await readConfinedEvidence(f.root,f.meta),bytes);
 for(const storageKey of ['../secret','/etc/passwd',`${f.meta.tenantId}/../secret`,`${randomUUID()}/ab/${randomUUID()}.pdf`,`${f.meta.storageKey}\0`]){
  await assert.rejects(readConfinedEvidence(f.root,{...f.meta,storageKey}),/^Error: INSTITUTION_EVIDENCE_UNAVAILABLE$/);
 }
});
test('Linux: leaf symlinks and ancestor symlinks denied; no arbitrary private bytes',async t=>{
 const f=await fixture(t),secret=`${f.root}/private-secret`;await writeFile(secret,bytes,{mode:0o600});
 await rm(f.path);await symlink(secret,f.path);await assert.rejects(readConfinedEvidence(f.root,f.meta));
 await rm(f.path);const parent=f.path.slice(0,f.path.lastIndexOf('/'));await rename(parent,parent+'-old');await symlink(parent+'-old',parent);
 await assert.rejects(readConfinedEvidence(f.root,f.meta));
 await assert.rejects(readConfinedEvidence(parent,f.meta));
});
test('Linux: hardlinks, permissions, removal, byte size, hash, MIME and signature mismatch fail closed',async t=>{
 const f=await fixture(t);
 for(const bad of [{sha256:'0'.repeat(64)},{byteSize:bytes.length+1},{byteSize:10*1024*1024+1},{mimeType:'text/html'}])await assert.rejects(readConfinedEvidence(f.root,{...f.meta,...bad}));
 await writeFile(f.path,Buffer.alloc(bytes.length,65));await assert.rejects(readConfinedEvidence(f.root,{...f.meta,sha256:createHash('sha256').update(Buffer.alloc(bytes.length,65)).digest('hex')}));
 await writeFile(f.path,bytes);await chmod(f.path,0o640);await assert.rejects(readConfinedEvidence(f.root,f.meta));
 await chmod(f.path,0o600);await link(f.path,f.path+'-link');await assert.rejects(readConfinedEvidence(f.root,f.meta));
 await rm(f.path+'-link');await rm(f.path);await assert.rejects(readConfinedEvidence(f.root,f.meta));
});
test('Linux: file modifications never return unverified content; non-regular file cannot hang reader',async t=>{
 const f=await fixture(t);
 const mutate=(async()=>{for(let i=0;i<30;i++){await writeFile(f.path,Buffer.alloc(bytes.length,65));await writeFile(f.path,bytes);}})();
 for(let i=0;i<30;i++){try{assert.deepEqual(await readConfinedEvidence(f.root,f.meta),bytes);}catch(e){assert.equal(e.message,'INSTITUTION_EVIDENCE_UNAVAILABLE');}}
 await mutate;await rm(f.path);
 assert.equal(spawnSync('mkfifo',[f.path]).status,0);
 await assert.rejects(readConfinedEvidence(f.root,f.meta));
});
test('Linux: another unprivileged identity cannot read custodian files, even with known path',async t=>{
 const f=await fixture(t);
 const script=`import {readFile} from 'node:fs/promises';try{await readFile(${JSON.stringify(f.path)});process.exit(8);}catch(e){if(e.code!=='EACCES')process.exit(9);}`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{uid:65534,gid:65534});assert.equal(result.status,0,result.stderr.toString());
});

test('Linux: only the report reader opens a custodied logo and rejects symlinks', async t => {
  const f = await fixture(t);
  const content = Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]);
  const id = randomUUID(), storageKey = `${f.meta.tenantId}/institution-logos/${id.slice(0,2)}/${id}.jpg`;
  const path = `${f.root}/${storageKey}`;
  await mkdir(path.slice(0, path.lastIndexOf('/')), {recursive:true,mode:0o700});
  await writeFile(path, content, {mode:0o600});
  const logo = {tenantId:f.meta.tenantId, storageKey, mimeType:'image/jpeg', byteSize:content.length,
    sha256:createHash('sha256').update(content).digest('hex')};
  assert.deepEqual(await readConfinedReportLogo(f.root,logo), content);
  await assert.rejects(readConfinedEvidence(f.root,logo));
  await assert.rejects(readConfinedReportLogo(f.root,f.meta));
  await assert.rejects(readConfinedReportLogo(f.root,{...logo,tenantId:randomUUID()}));
  await rm(path);
  await symlink(f.path,path);
  await assert.rejects(readConfinedReportLogo(f.root,logo));
});
