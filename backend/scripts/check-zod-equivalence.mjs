// Differential validation against an isolated source/dependency snapshot from before the upgrade.
// Never loads .env, connects to a database or adds Zod3 to the application dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import ts from 'typescript';
const here=path.dirname(fileURLToPath(import.meta.url)), backend=path.resolve(here,'..');
const mode=process.argv[2];
const encode=value=>value===undefined?{$type:'undefined'}:typeof value==='number'&&!Number.isFinite(value)?{$type:String(value)}:value instanceof Date?{$type:'date',value:value.toISOString()}:Array.isArray(value)?value.map(encode):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,encode(v)])):value;
const decode=value=>value?.$type==='undefined'?undefined:value?.$type==='Infinity'?Infinity:value?.$type==='-Infinity'?-Infinity:value?.$type==='NaN'?NaN:value?.$type==='date'?new Date(value.value):Array.isArray(value)?value.map(decode):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,decode(v)])):value;
function unwrap(s){for(let i=0;i<20;i++){let d=s?._def;if(!d)return s;let next=d.innerType??(typeof d.schema==='object'?d.schema:undefined)??(d.type==='pipe'?d.in:undefined);if(!next&&d.type==='union'&&d.options[0]?._def.type==='undefined')next=d.options[1];if(!next)return s;s=next;}return s;}
function shape(s){return s.shape??(typeof s._def.shape==='function'?s._def.shape():s._def.shape);}
function at(s,steps){for(const key of steps){s=unwrap(s);s=key==='[]'?(s.element??s._def.type):shape(s)[key];}return s;}
function sample(s,depth=0){if(depth>8)return undefined;const d=s._def,t=d.typeName;
 if(t==='ZodDefault')return d.defaultValue();if(t==='ZodOptional')return undefined;if(t==='ZodNullable')return null;if(t==='ZodEffects')return sample(d.schema,depth+1);
 if(t==='ZodString'){const c=d.checks;return c.some(x=>x.kind==='uuid')?'11111111-1111-4111-8111-111111111111':c.some(x=>x.kind==='email')?'person@example.test':c.some(x=>x.kind==='datetime')?'2026-10-30T10:00:00Z':'A'.repeat(Math.max(8,...c.filter(x=>x.kind==='min').map(x=>x.value)));}
 if(t==='ZodNumber')return Math.max(1,...d.checks.filter(x=>x.kind==='min').map(x=>x.value));if(t==='ZodBoolean')return true;if(t==='ZodLiteral')return d.value;if(t==='ZodEnum')return d.values[0];if(t==='ZodNativeEnum')return Object.values(d.values)[0];
 if(t==='ZodObject')return Object.fromEntries(Object.entries(shape(s)).map(([k,v])=>[k,sample(v,depth+1)]));
 if(t==='ZodArray')return Array.from({length:d.minLength?.value??0},()=>sample(d.type,depth+1));if(t==='ZodRecord')return {};if(t==='ZodUnion')return sample(d.options[0],depth+1);return undefined;}
const common=[undefined,null,'',' ','abc',0,1,-1,1.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,true,false,[],{},'0','1','false','Infinity','2026-10-30','2024-02-29T10:15Z','2026-02-29T10:15:00Z','2026-10-30T10:15:30+0400','2026-10-30T10:15:30+04:00','2026-10-30T10:15:30+99:99','11111111-1111-0111-1111-111111111111','FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF','00000000-0000-0000-0000-000000000000','a.b+tag@example.test','.bad@example.test','a..b@example.test'];
function values(s){const base=unwrap(s),d=base._def;const out=[sample(s),...common];if(d.values)out.push(...(Array.isArray(d.values)?d.values:Object.values(d.values)));for(const c of d.checks??[]){if(typeof c.value==='number')out.push(c.value-1,c.value,c.value+1);if(c.kind==='min'||c.kind==='max'){if(d.typeName==='ZodString'&&c.value<=2000)out.push('x'.repeat(Math.max(0,c.value-1)),'x'.repeat(c.value),'x'.repeat(c.value+1));}}
 if(d.typeName==='ZodArray'){const item=sample(d.type);out.push([item],[null],Array.from({length:(d.maxLength?.value??3)+1},()=>item));}
 if(d.typeName==='ZodObject'){const object=sample(base);out.push(object,{...object,unknownField:true});for(const [key,field] of Object.entries(shape(base))){for(const value of [undefined,null,'',sample(field)])out.push({...object,[key]:value});const omitted={...object};delete omitted[key];out.push(omitted);}}
 return [...new Map(out.map(v=>[JSON.stringify(encode(v)),v])).values()];}
async function load(root,module){return (await import(pathToFileURL(path.join(root,module)))).__zodAudit;}
if(mode==='capture'||mode==='compare'){
 const [root,inventoryFile,fixtureFile,resultFile]=process.argv.slice(3);const inventory=JSON.parse(fs.readFileSync(inventoryFile));
 const cases=mode==='compare'?JSON.parse(fs.readFileSync(fixtureFile)):[];const modules=new Map();const loadErrors=[];
 for(const module of inventory){try{modules.set(module,await load(root,module));}catch(e){loadErrors.push({module,message:e.message});}}
 function result(schema,input){try{const r=schema.safeParse(input);return r.success?{success:true,data:encode(r.data)}:{success:false};}catch(error){return {throw:error.name,message:error.message};}}
 if(mode==='capture'){
  function walk(module,name,s,steps=[],depth=0){if(depth>5)return;for(const input of values(s))cases.push({module,name,steps,input:encode(input),expected:result(s,input)});
   const base=unwrap(s);if(base._def.typeName==='ZodObject')for(const [key,field]of Object.entries(shape(base)))walk(module,name,field,[...steps,key],depth+1);
   else if(base._def.typeName==='ZodArray')walk(module,name,base._def.type,[...steps,'[]'],depth+1);}
  function inspect(module,name,value,depth=0){
   if(value?.safeParse&&value?._def){walk(module,name,value);return;}
   if(depth<3&&value&&Object.getPrototypeOf(value)===Object.prototype)
    for(const [key,child]of Object.entries(value))inspect(module,name+'.'+key,child,depth+1);
  }
  for(const [module,bindings]of modules)for(const [name,s]of Object.entries(bindings))inspect(module,name,s);
  fs.writeFileSync(fixtureFile,JSON.stringify(cases));fs.writeFileSync(resultFile,JSON.stringify({cases:cases.length,modules:modules.size,loadErrors},null,2));process.exitCode=loadErrors.length?1:0;
 }else{
  const failures=[];for(const c of cases){try{const actual=result(at(c.name.split('.').reduce((value,key)=>value[key],modules.get(c.module)),c.steps),decode(c.input));if(JSON.stringify(actual)!==JSON.stringify(c.expected))failures.push({...c,actual});}catch(e){failures.push({...c,actual:{throw:e.name,message:e.message}});}}
  fs.writeFileSync(resultFile,JSON.stringify({cases:cases.length,passing:cases.length-failures.length,failures,loadErrors},null,2));process.exitCode=failures.length||loadErrors.length?1:0;
 }
 process.exit(process.exitCode??0);
}
const reference=process.argv[2],output=process.argv[3];
if(!reference||!output)throw new Error('Usage: node scripts/check-zod-equivalence.mjs <isolated-old-backend> <evidence-directory>');
fs.mkdirSync(output,{recursive:true});const work=fs.mkdtempSync(path.join(os.tmpdir(),'zod-equivalence-'));
try{
 const inventory=[];
 for(const [label,source]of [['old',reference],['new',backend]]){
  const target=path.join(work,label);fs.cpSync(path.join(source,'src'),path.join(target,'src'),{recursive:true});fs.copyFileSync(path.join(source,'package.json'),path.join(target,'package.json'));fs.symlinkSync(path.join(source,'node_modules'),path.join(target,'node_modules'),'dir');
  function visit(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory()){visit(file);continue;}if(!file.endsWith('.ts'))continue;const text=fs.readFileSync(file,'utf8');if(!/from ['"]zod['"]/.test(text))continue;
   const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true),names=[];for(const statement of ast.statements)if(ts.isVariableStatement(statement))for(const d of statement.declarationList.declarations)if(ts.isIdentifier(d.name))names.push(d.name.text);
   fs.appendFileSync(file,'\nexport const __zodAudit={'+names.join(',')+'};\n');if(label==='old')inventory.push(path.relative(target,file));}}
  visit(path.join(target,'src'));
 }
 const inv=path.join(output,'inventory.json'),fixtures=path.join(output,'zod3-contract-fixtures.json');fs.writeFileSync(inv,JSON.stringify(inventory,null,2));
 const env={...process.env,DOTENV_CONFIG_PATH:'/dev/null',DATABASE_URL:'postgresql://build:build@127.0.0.1:1/build',JWT_SECRET:'zod-equivalence-synthetic-never-production-0001'};
 for(const phase of ['capture','compare']){
  const result=spawnSync(process.execPath,['--import',path.join(backend,'node_modules/tsx/dist/loader.mjs'),fileURLToPath(import.meta.url),phase,path.join(work,phase==='capture'?'old':'new'),inv,fixtures,path.join(output,phase+'.json')],{env,encoding:'utf8'});
  if(result.status!==0){process.stderr.write(result.stderr);process.exitCode=1;break;}
 }
 if(process.exitCode)throw new Error('Equivalence failed; inspect capture.json / compare.json and worker diagnostics.');
 const summary=JSON.parse(fs.readFileSync(path.join(output,'compare.json')));console.log(JSON.stringify({...summary,failures:summary.failures.length},null,2));
}finally{fs.rmSync(work,{recursive:true,force:true});}
