import { spawn } from 'node:child_process';

/** CPython's open(dir_fd=...) exposes Darwin openat, which Node fs does not expose.
 * Fixed system interpreter, isolated mode, no shell, inherited environment or paths
 * from the browser. No dependency on procfs or path-based lstat/readFile fallback.
 * This subprocess belongs exclusively to the public custodian's OS identity.
 */
const PROGRAM = String.raw`
import os, sys, json, stat, hashlib
fds = []
try:
    if sys.platform != 'darwin' or os.open not in os.supports_dir_fd:
        raise ValueError()
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    if sys.argv[1] == 'probe':
        fd = os.open('/', flags)
        fds.append(fd)
        print('openat')
    else:
        raw = sys.stdin.buffer.read(8193)
        if len(raw) > 8192:
            raise ValueError()
        data = json.loads(raw)
        root, key, size = data['root'], data['storageKey'], data['byteSize']
        if not isinstance(size, int) or size < 1 or size > 10 * 1024 * 1024:
            raise ValueError()
        parts = root.split('/')[1:]
        keys = key.split('/')
        if not root.startswith('/') or root == '/' or any(p in ('', '.', '..') for p in parts + keys):
            raise ValueError()
        directory = os.open('/', flags)
        fds.append(directory)
        for index, component in enumerate(parts + keys[:-1]):
            directory = os.open(component, flags, dir_fd=directory)
            fds.append(directory)
            info = os.fstat(directory)
            if index >= len(parts) - 1 and (info.st_uid != os.geteuid() or info.st_mode & 0o077):
                raise ValueError()
        fd = os.open(keys[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        fds.append(fd)
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size != size or before.st_uid != os.geteuid() or before.st_mode & 0o077:
            raise ValueError()
        chunks, remaining = [], size + 1
        while remaining:
            chunk = os.read(fd, min(remaining, 65536))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        after = os.fstat(fd)
        content = b''.join(chunks)
        if len(content) != size or before.st_size != after.st_size or before.st_mtime_ns != after.st_mtime_ns or before.st_ctime_ns != after.st_ctime_ns or after.st_nlink != 1:
            raise ValueError()
        if hashlib.sha256(content).hexdigest() != data['sha256']:
            raise ValueError()
        # No bytes are emitted until the confined read and integrity check finish.
        sys.stdout.buffer.write(content)
except BaseException:
    sys.exit(1)
finally:
    for fd in reversed(fds):
        os.close(fd)
`;

export function darwinDescriptorRead(input?: { root:string; storageKey:string; byteSize:number; sha256:string }):Promise<Buffer>{
  return new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/python3',['-I','-S','-c',PROGRAM,input?'read':'probe'],{
      shell:false,env:{},stdio:['pipe','pipe','ignore']
    });
    const parts:Buffer[]=[];let size=0,failed=false;
    const limit=input?input.byteSize:16;
    const fail=()=>{if(!failed){failed=true;child.kill('SIGKILL');reject(new Error('INSTITUTION_EVIDENCE_UNAVAILABLE'));}};
    const timer=setTimeout(fail,3000);timer.unref();
    child.on('error',fail);child.stdin.on('error',fail);
    child.stdout.on('data',(part:Buffer)=>{size+=part.length;if(size>limit){fail();return;}parts.push(part);});
    child.on('close',code=>{clearTimeout(timer);if(failed)return;if(code!==0){fail();return;}resolve(Buffer.concat(parts));});
    child.stdin.end(input?JSON.stringify(input):'');
  });
}
