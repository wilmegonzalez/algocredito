/** Isolated presentation stress fixture using actual global CSS; no API, auth or financial decisions. */
import {chromium,firefox,webkit} from '@playwright/test';
import {readFileSync,readdirSync,mkdirSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {compileString} from 'sass-embedded';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const root=resolve('../artifacts/visual-modernization'),out=resolve(root,'controls-comparison');mkdirSync(out,{recursive:true});
const built=resolve('dist/algocredito-frontend');const current=readFileSync(resolve(built,readdirSync(built).find(p=>/^styles-.*\.css$/.test(p))),'utf8');
const ref=process.env.VISUAL_BASELINE_REF??'e16f90d10bb868b73c108f1a2970445bede275be';
const baselineCommit=execFileSync('git',['rev-parse','--verify',ref+'^{commit}'],{encoding:'utf8'}).trim();
const temporary=mkdtempSync(resolve(tmpdir(),'algocredito-visual-css-'));let baseline;
try{
 const show=path=>execFileSync('git',['show',baselineCommit+':'+path],{encoding:'utf8'});
 const paths=execFileSync('git',['ls-tree','-r','--name-only',baselineCommit,'frontend/src/app/shared/styles'],{encoding:'utf8',cwd:resolve('..')}).trim().split('\n').filter(Boolean);
 for(const file of paths){const relative=file.slice('frontend/src/'.length),target=resolve(temporary,relative);mkdirSync(resolve(target,'..'),{recursive:true});writeFileSync(target,show(file));}
 baseline=compileString(show('frontend/src/styles.scss'),{loadPaths:[temporary],style:'compressed'}).css;
 writeFileSync(resolve(root,'before-global.css'),baseline);writeFileSync(resolve(out,'baseline.json'),JSON.stringify({baselineCommit},null,2));
}finally{rmSync(temporary,{recursive:true,force:true});}
const results=[];
for(const [name,type] of Object.entries({chromium,firefox,webkit})){
 const browser=await type.launch();try{const page=await browser.newPage();await page.route('**/*',r=>r.abort());
 for(const width of [320,375,768,1024,1440])for(const theme of ['light','dark'])for(const phase of ['before','after']){
  await page.setViewportSize({width,height:850});await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
  await page.setContent(`<style>${phase==='before'?baseline:current}</style><main class="page" style="padding:16px"><header class="page-heading"><div><h1>Clientes y cuentas</h1><p>Comprobación visual con datos sintéticos.</p></div></header><section class="surface"><header class="surface-header"><h2>Afiliación y apertura</h2></header><div class="surface-body" style="display:grid;gap:16px"><label style="display:grid;gap:6px">Buscar cliente<input type="search" placeholder="Nombre o identificación"></label><label style="display:grid;gap:6px">Tipo de persona<select aria-label="Tipo de persona"><option value="person">Persona física</option><option value="company">Empresa</option></select></label><label style="display:grid;gap:6px">Fecha de ingreso<input type="date" value="2026-11-05"></label><label><input type="checkbox">Afiliación vigente</label><div class="table-wrap"><table class="data-table" style="min-width:0;table-layout:fixed;width:100%"><thead><tr><th>Cliente</th><th style="width:64px">Acción</th></tr></thead><tbody><tr><td>Cliente con nombres y apellidos extensos</td><td><button class="button primary">Consultar documentación</button></td></tr></tbody></table></div><div class="action-row"><button class="button secondary">Cancelar</button><button class="button primary" disabled>Guardar cambios</button></div></div></section></main>`);
  const stacked=await page.locator('td .button').evaluate(el=>{const node=el.firstChild,word=node.textContent.split(' ')[0],tops=new Set();for(let i=0;i<word.length;i++){const r=document.createRange();r.setStart(node,i);r.setEnd(node,i+1);tops.add(Math.round(r.getBoundingClientRect().top));}return tops.size>1;});
  if(phase==='after'){
   assert.equal(stacked,false,`${name}/${width}/${theme}: palabra comprimida`);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`${name}/${width}: overflow`);
   await page.getByLabel('Tipo de persona').selectOption('company');assert.equal(await page.getByLabel('Tipo de persona').inputValue(),'company');await page.getByLabel('Tipo de persona').selectOption('person');
   await page.getByLabel('Afiliación vigente').check();assert.ok(await page.getByLabel('Afiliación vigente').isChecked());await page.getByLabel('Afiliación vigente').uncheck();assert.ok(await page.getByRole('button',{name:'Guardar cambios'}).isDisabled());
  }
  if(phase==='after'){await page.locator('td .button').focus();await page.locator('.table-wrap').evaluate(e=>{e.scrollLeft=e.scrollWidth;});const button=await page.locator('td .button').boundingBox(),wrap=await page.locator('.table-wrap').boundingBox();assert.ok(button.x>=wrap.x-1&&button.x+button.width<=wrap.x+wrap.width+1,`${name}: acción recuperable con teclado/scroll`);}
  results.push({browser:name,width,theme,phase,stacked});
  if([320,1440].includes(width))await page.screenshot({path:resolve(out,`${name}-${width}-${theme}-${phase}.png`),fullPage:true});
 }
 }finally{await browser.close();}
}
writeFileSync(resolve(out,'results.json'),JSON.stringify(results,null,2));assert.ok(results.some(r=>r.phase==='before'&&r.stacked),'La fixture debe reproducir la compresión anterior.');console.log(`PASS ${results.length} combinaciones de controles; compresión original reproducida, sin compresión después.`);
