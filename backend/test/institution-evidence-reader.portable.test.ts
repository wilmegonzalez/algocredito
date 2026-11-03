import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,link,rm,rename,chmod,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readConfinedEvidence,assertConfinedReaderAvailable} from '../src/institution-evidence/confined-reader.js';
const pdf=Buffer.from('%PDF-1.7\nSynthetic test only\n');
async function fixture(t:any,bytes=pdf,extension='pdf',mime='application/pdf'){
 const root=await realpath(await mkdtemp(tmpdir()+'/evidence-portable-'));await chmod(root,0o700);t.after(()=>rm(root,{recursive:true,force:true}));
 const tenantId=randomUUID(),id=randomUUID(),storageKey=`${tenantId}/${id.slice(0,2)}/${id}.${extension}`;
 await mkdir(`${root}/${tenantId}/${id.slice(0,2)}`,{recursive:true,mode:0o700});const path=`${root}/${storageKey}`;await writeFile(path,bytes,{mode:0o600});
 return {root,path,meta:{tenantId,storageKey,sha256:createHash('sha256').update(bytes).digest('hex'),byteSize:bytes.length,mimeType:mime}};
}
test('installed adapter is available; PDF/PNG/JPEG return exact verified bytes',async t=>{
 await assertConfinedReaderAvailable();
 for(const [bytes,extension,mime]of [[pdf,'pdf','application/pdf'],[Buffer.from([137,80,78,71,13,10,26,10,0]),'png','image/png'],[Buffer.from([255,216,255,0,255,217]),'jpg','image/jpeg']]as const){const f=await fixture(t,bytes,extension,mime);assert.deepEqual(await readConfinedEvidence(f.root,f.meta),bytes);}
});
test('tenant mismatch, traversal, absolute keys and null bytes fail closed',async t=>{
 const f=await fixture(t);
 for(const storageKey of ['../secret','/etc/passwd',`${f.meta.tenantId}/../secret`,`${randomUUID()}/ab/${randomUUID()}.pdf`,`${f.meta.storageKey}\0`])await assert.rejects(readConfinedEvidence(f.root,{...f.meta,storageKey}),/^Error: INSTITUTION_EVIDENCE_UNAVAILABLE$/);
 for(const root of ['/',f.root+'/..',f.root+'\0'])await assert.rejects(readConfinedEvidence(root,f.meta));
});
test('leaf, ancestor and configured-root symlinks are rejected',async t=>{
 const f=await fixture(t),secret=f.root+'/secret';await writeFile(secret,pdf,{mode:0o600});await rm(f.path);await symlink(secret,f.path);await assert.rejects(readConfinedEvidence(f.root,f.meta));
 await rm(f.path);const parent=f.path.slice(0,f.path.lastIndexOf('/'));await rename(parent,parent+'-old');await symlink(parent+'-old',parent);await assert.rejects(readConfinedEvidence(f.root,f.meta));
 const alias=f.root+'-alias';await symlink(f.root,alias);t.after(()=>rm(alias,{force:true}));await assert.rejects(readConfinedEvidence(alias,f.meta));
});
test('hardlinks, public file permissions and public directory permissions are rejected',async t=>{
 const f=await fixture(t);await link(f.path,f.path+'-link');await assert.rejects(readConfinedEvidence(f.root,f.meta));await rm(f.path+'-link');
 await chmod(f.path,0o640);await assert.rejects(readConfinedEvidence(f.root,f.meta));await chmod(f.path,0o600);
 const parent=f.path.slice(0,f.path.lastIndexOf('/'));await chmod(parent,0o750);await assert.rejects(readConfinedEvidence(f.root,f.meta));await chmod(parent,0o700);
 await chmod(f.root,0o755);await assert.rejects(readConfinedEvidence(f.root,f.meta));
});
test('missing file, altered hash, wrong size and oversized metadata never return bytes',async t=>{
 const f=await fixture(t);for(const bad of [{sha256:'0'.repeat(64)},{byteSize:pdf.length+1},{byteSize:10*1024*1024+1},{byteSize:0},{byteSize:1.5}])await assert.rejects(readConfinedEvidence(f.root,{...f.meta,...bad}));await rm(f.path);await assert.rejects(readConfinedEvidence(f.root,f.meta));
});
test('MIME and physical signature must match the registered extension',async t=>{
 const f=await fixture(t);await assert.rejects(readConfinedEvidence(f.root,{...f.meta,mimeType:'text/html'}));const bad=Buffer.alloc(pdf.length,65);await writeFile(f.path,bad);await assert.rejects(readConfinedEvidence(f.root,{...f.meta,sha256:createHash('sha256').update(bad).digest('hex')}));
});
test('non-regular files do not block the reader',async t=>{
 const f=await fixture(t);await rm(f.path);assert.equal(spawnSync('/usr/bin/mkfifo',[f.path]).status,0);await assert.rejects(readConfinedEvidence(f.root,f.meta));
});
test('concurrent changes can only yield the expected bytes or a closed failure',async t=>{
 const f=await fixture(t);let running=true;const writer=(async()=>{for(let i=0;i<300&&running;i++){await writeFile(f.path,Buffer.alloc(pdf.length,65));await writeFile(f.path,pdf);await new Promise(r=>setTimeout(r,1));}})();
 try{for(let i=0;i<8;i++){try{assert.deepEqual(await readConfinedEvidence(f.root,f.meta),pdf);}catch(e){assert.equal((e as Error).message,'INSTITUTION_EVIDENCE_UNAVAILABLE');}}}finally{running=false;await writer;}
});
