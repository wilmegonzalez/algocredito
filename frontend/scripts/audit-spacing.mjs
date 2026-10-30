// Read-only inventory of external and inline Angular templates.
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import ts from 'typescript';
import {parseTemplate} from '@angular/compiler';
const root=resolve('src/app'),templates=[],candidates=[],errors=[];
function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(resolve(dir,e.name)):[resolve(dir,e.name)]);}
const all=files(root);
for(const path of all){
 if(!/\.(ts|html)$/.test(path)||path.endsWith('.spec.ts'))continue;
 const source=readFileSync(path,'utf8');
 if(path.endsWith('.html'))templates.push({path,source});
 else {const ast=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true);
  function visit(n){if(ts.isPropertyAssignment(n)&&n.name.getText(ast)==='template'&&(ts.isStringLiteral(n.initializer)||ts.isNoSubstitutionTemplateLiteral(n.initializer)))templates.push({path,source:n.initializer.text});ts.forEachChild(n,visit);}visit(ast);}
}
for(const {path,source} of templates){
 const result=parseTemplate(source,path);if(result.errors?.length)errors.push({path,errors:result.errors.map(e=>e.toString())});
 function walk(node,parent){
  if(node.name&&node.attributes){
   const classes=node.attributes.find(a=>a.name==='class')?.value.split(/\s+/)||[];
   const pclasses=parent?.attributes?.find(a=>a.name==='class')?.value.split(/\s+/)||[];
   if(['button','a'].includes(node.name)&&classes.some(c=>['button','btn'].includes(c))&&pclasses.includes('surface'))candidates.push({path,line:node.sourceSpan.start.line+1,kind:'action-directly-in-surface'});
   if(classes.some(c=>['actions','action-row','filter-actions','assignment-actions','setting-editor-actions'].includes(c)))candidates.push({path,line:node.sourceSpan.start.line+1,kind:'action-group',classes:classes.join(' '),parent:pclasses.join(' ')});
   parent=node;
  }
  for(const key of ['children','branches','cases'])for(const child of node[key]??[])walk(child,parent);
 }
 for(const node of result.nodes)walk(node,null);
}
const report={externalTemplates:templates.filter(t=>t.path.endsWith('.html')).length,inlineTemplates:templates.filter(t=>t.path.endsWith('.ts')).length,styles:all.filter(p=>p.endsWith('.scss')).length,parseErrors:errors,candidates};
writeFileSync(process.env['SPACING_INVENTORY']||'/tmp/algocredito-system-spacing-inventory.json',JSON.stringify(report,null,2));console.log(JSON.stringify({...report,candidates:candidates.length}));
if(errors.length)process.exitCode=1;
