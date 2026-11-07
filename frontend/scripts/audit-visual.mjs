/** Read-only source inventory. Findings are review candidates, not proof of a runtime defect. */
import {readdirSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
const root=resolve(import.meta.dirname,'../src/app');
function walk(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(resolve(dir,e.name)):[resolve(dir,e.name)]);}
const files=walk(root),templates=[],styles=[];
for(const file of files){const source=readFileSync(file,'utf8');if(file.endsWith('.html')||file.endsWith('.ts')&&!file.endsWith('.spec.ts')&&/template\s*:\s*`/.test(source)){
 const html=file.endsWith('.html')?source:[...source.matchAll(/template\s*:\s*`([\s\S]*?)`/g)].map(m=>m[1]).join('\n');
 const tags=name=>[...html.matchAll(new RegExp('<'+name+'\\b[^>]*>','g'))];
 const count=name=>tags(name).length;
 templates.push({file:relative(root,file),module:relative(root,file).split('/').slice(0,2).join('/'),buttons:count('button'),inputs:count('input'),selects:count('select'),textareas:count('textarea'),tables:count('table'),dialogs:count('dialog')+(html.match(/role="(?:alert)?dialog"/g)||[]).length,details:count('details'),inlineStyles:(html.match(/\sstyle="/g)||[]).length,selectClasses:tags('select').map(m=>m[0].match(/class="([^"]*)"/)?.[1]??'(sin clase)')});
 }if(file.endsWith('.scss')||file.endsWith('.css'))styles.push({file:relative(root,file),breakAll:/word-break\s*:\s*break-all/.test(source),tableFixed:/table-layout\s*:\s*fixed/.test(source),fixedWidth:(source.match(/(?:min-)?width\s*:\s*\d{3,}px/g)||[]),nativeAppearance:/appearance\s*:\s*(auto|none)/.test(source)});}
const routesSource=readFileSync(resolve(root,'app.routes.ts'),'utf8');
const routes=[...routesSource.matchAll(/path:\s*'([^']+)'/g)].map(m=>m[1]).filter(p=>p!=='**');
const result={templates:templates.length,styleSheets:styles.length,routes,totalControls:templates.reduce((a,t)=>a+t.buttons+t.inputs+t.selects+t.textareas,0),modules:[...new Set(templates.map(t=>t.module))],inventory:templates,styleCandidates:styles.filter(s=>s.breakAll||s.tableFixed||s.fixedWidth.length)};
const output=resolve(process.argv[2]??'../artifacts/visual-modernization/source-inventory.json');mkdirSync(dirname(output),{recursive:true});writeFileSync(output,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({templates:result.templates,styles:result.styleSheets,routes:routes.length,controls:result.totalControls,modules:result.modules.length,report:output}));
