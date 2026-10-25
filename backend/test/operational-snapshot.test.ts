import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, stat, symlink, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { writeOperationalSnapshot } from '../src/operations/accounts-operational-snapshot.js';

test('3C.2: private atomic signals remain valid under concurrent writers, with no temporary leftovers', async()=>{
  const work=await mkdtemp(join(tmpdir(),'ops-snapshot-'));
  try {
    const path=join(work,'ops','health.json');
    await Promise.all(Array.from({length:10},(_,i)=>writeOperationalSnapshot(path,{format:1,captured:i})));
    assert.equal(JSON.parse(await readFile(path,'utf8')).format,1);
    assert.equal((await stat(path)).mode&0o777,0o600);
    assert.deepEqual(await readdir(join(work,'ops')),['health.json']);
  } finally {await rm(work,{recursive:true,force:true});}
});
test('3C.2: replacing a signal symlink never overwrites its target',async()=>{
  const work=await mkdtemp(join(tmpdir(),'ops-snapshot-'));
  try {
    const target=join(work,'original'),link=join(work,'signal');
    await writeOperationalSnapshot(target,{preserve:true});await symlink(target,link);
    await writeOperationalSnapshot(link,{format:1});
    assert.deepEqual(JSON.parse(await readFile(target,'utf8')),{preserve:true});
    assert.equal((await stat(link)).mode&0o777,0o600);
  } finally {await rm(work,{recursive:true,force:true});}
});

test('3C.2: startup discards a previous/restored signal before it could certify new workers',async()=>{
  const {config}=await import('../src/core/config/environment.js');
  const {startOperationalSnapshot}=await import('../src/operations/accounts-operational-snapshot.js');
  const work=await mkdtemp(join(tmpdir(),'ops-snapshot-'));const previous=config.OPERATIONAL_SNAPSHOT_PATH;
  try {
    const path=join(work,'health.json');await writeOperationalSnapshot(path,{format:1,workers:[],capturedAt:'2000-01-01T00:00:00Z',old:true});
    config.OPERATIONAL_SNAPSHOT_PATH=path;
    const stop=startOperationalSnapshot();
    assert.equal(existsSync(path),false,'A restored signal must disappear synchronously');
    await stop();
    if(existsSync(path)) assert.equal(JSON.parse(await readFile(path,'utf8')).old,undefined);
  } finally {config.OPERATIONAL_SNAPSHOT_PATH=previous;await rm(work,{recursive:true,force:true});}
});

test('3C.2: a misplaced signal setting never deletes an unrelated existing document',async()=>{
  const {config}=await import('../src/core/config/environment.js');
  const {startOperationalSnapshot}=await import('../src/operations/accounts-operational-snapshot.js');
  const work=await mkdtemp(join(tmpdir(),'ops-snapshot-'));const previous=config.OPERATIONAL_SNAPSHOT_PATH;
  try {
    const path=join(work,'document.json');await writeOperationalSnapshot(path,{preserve:true});
    config.OPERATIONAL_SNAPSHOT_PATH=path;
    assert.throws(()=>startOperationalSnapshot(),/OPERATIONAL_SNAPSHOT_INVALID/);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{preserve:true});
  } finally {config.OPERATIONAL_SNAPSHOT_PATH=previous;await rm(work,{recursive:true,force:true});}
});
