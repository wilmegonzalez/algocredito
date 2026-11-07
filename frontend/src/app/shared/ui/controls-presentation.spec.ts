import {Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {RowActionsMenuComponent} from './row-actions-menu.component';
@Component({standalone:true,imports:[RowActionsMenuComponent],template:`
<section class="page" style="width:280px">
 <label>Buscar<input type="search" name="search"></label>
 <label>Fecha<input type="date" name="date"></label>
 <label>Producto<select name="product"><option>Cuenta de ahorro</option><option disabled>No disponible</option></select></label>
 <button class="button primary">Guardar cambios</button>
 <label>Notas<textarea name="notes"></textarea></label>
 <label><input type="checkbox" name="member">Socio</label>
 <div class="table-wrap"><table class="data-table"><tbody><tr><td class="row-actions" style="width:1%"><button class="button secondary">Consultar documentos</button><button class="button danger" disabled>Desactivar cuenta</button></td></tr></tbody></table></div>
 <app-row-actions-menu [actions]="actions" />
</section>`})
class ControlsHost {actions=[{id:'view',label:'Consultar el expediente completo y sus documentos'},{id:'blocked',label:'Bloqueado',disabled:true},{id:'edit',label:'Editar'}];}
describe('controles y acciones compartidos',()=>{
 afterEach(()=>{TestBed.resetTestingModule();document.documentElement.removeAttribute('data-theme');});
 function mount(){TestBed.configureTestingModule({imports:[ControlsHost]});const f=TestBed.createComponent(ControlsHost);f.detectChanges();return f;}
 for(const theme of ['light','dark'])it(`controles fuera de form-grid tienen presentación coherente (${theme})`,()=>{
  document.documentElement.setAttribute('data-theme',theme);const f=mount();
  for(const el of f.nativeElement.querySelectorAll('input:not([type="checkbox"]),select,textarea') as NodeListOf<HTMLElement>){const s=getComputedStyle(el);expect(s.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');expect(parseFloat(s.minHeight)).toBeGreaterThanOrEqual(42);expect(parseFloat(s.borderRadius)).toBeGreaterThan(0);expect(s.color).not.toBe(s.backgroundColor);}
  expect((f.nativeElement.querySelector('select') as HTMLSelectElement).options[1].disabled).toBeTrue();
  const luminance=(color:string)=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d')!;ctx.fillStyle=color;ctx.fillRect(0,0,1,1);const rgb=[...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>{const n=v/255;return n<=.04045?n/12.92:Math.pow((n+.055)/1.055,2.4);});return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};
  for(const el of f.nativeElement.querySelectorAll('input:not([type="checkbox"]),select,textarea,.button.primary') as NodeListOf<HTMLElement>){const s=getComputedStyle(el),a=luminance(s.color),b=luminance(s.backgroundColor);expect((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).withContext('Contraste del texto de '+el.tagName).toBeGreaterThanOrEqual(4.5);}

 });
 it('la acción de tabla conserva palabras horizontales y espacio intrínseco',()=>{const f=mount();const b=f.nativeElement.querySelector('.button') as HTMLElement;const s=getComputedStyle(b);expect(s.overflowWrap).toBe('normal');expect(s.writingMode).toBe('horizontal-tb');expect(s.flexShrink).toBe('0');expect(b.getBoundingClientRect().width).toBeGreaterThan(100);});
 it('los menús admiten flechas, Home/End y Escape y devuelven el foco',async()=>{
  const f=mount();const trigger=f.nativeElement.querySelector('.row-menu-trigger') as HTMLButtonElement;trigger.click();f.detectChanges();await f.whenStable();
  const menu=document.body.querySelector('.row-menu-list') as HTMLElement;const buttons=menu.querySelectorAll('button');expect(document.activeElement).toBe(buttons[0]);
  menu.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));expect(document.activeElement).toBe(buttons[2]);
  menu.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));expect(document.activeElement).toBe(buttons[0]);
  menu.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}));expect(document.activeElement).toBe(buttons[2]);
  menu.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));f.detectChanges();expect(document.activeElement).toBe(trigger);expect(menu.hidden).toBeTrue();
 });
});
