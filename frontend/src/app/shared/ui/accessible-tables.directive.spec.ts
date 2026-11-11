import {Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {AccessibleTablesDirective} from './accessible-tables.directive';
@Component({standalone:true,imports:[AccessibleTablesDirective],template:`<main appAccessibleTables>
<section><h2>Resumen de prueba</h2><div class="table-wrap" style="overflow-x:auto" [style.width.px]="width"><table [style.width.px]="tableWidth"><tr><td>Dato</td></tr></table></div></section>
</main>`})
class Host {width=200;tableWidth=600;}
const settle=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
async function mount(){TestBed.configureTestingModule({imports:[Host]});const f=TestBed.createComponent(Host);f.detectChanges();await settle();return f;}
describe('regiones accesibles de tablas con desbordamiento real',()=>{
 it('añade foco y nombre asociado al encabezado, sin cambiar tabla ni datos',async()=>{
  const f=await mount();const region=f.nativeElement.querySelector('.table-wrap') as HTMLElement;
  expect(region.tabIndex).toBe(0);expect(region.getAttribute('role')).toBe('region');
  const id=region.getAttribute('aria-labelledby')!;expect(document.getElementById(id)?.textContent).toBe('Resumen de prueba');
  expect(region.querySelector('td')?.textContent).toBe('Dato');
 });
 it('retira tabulación y rol generado al dejar de desbordar y los recupera al estrechar',async()=>{
  const f=await mount();const region=f.nativeElement.querySelector('.table-wrap') as HTMLElement;
  region.style.width='1000px';await settle();expect(region.tabIndex).toBe(-1);expect(region.hasAttribute('role')).toBeFalse();
  region.style.width='200px';await settle();expect(region.tabIndex).toBe(0);
 });
 it('detecta tablas incorporadas después de cargar y no intercepta Tab ni flechas',async()=>{
  const f=await mount();const section=f.nativeElement.querySelector('section') as HTMLElement;
  const region=document.createElement('div');region.className='table-scroll';region.style.cssText='width:180px;overflow-x:auto';region.innerHTML='<table style="width:800px"><tr><td>Nuevo</td></tr></table>';section.appendChild(region);await settle();
  expect(region.tabIndex).toBe(0);
  for(const key of ['Tab','ArrowRight']){const event=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true});region.dispatchEvent(event);expect(event.defaultPrevented).toBeFalse();}
 });
 it('preserva nombres explícitos y restaura atributos al destruir el observador',async()=>{
  const f=await mount();const region=f.nativeElement.querySelector('.table-wrap') as HTMLElement;region.setAttribute('aria-label','Nombre elegido');await settle();expect(region.getAttribute('aria-label')).toBe('Nombre elegido');
  f.destroy();expect(region.getAttribute('tabindex')).toBeNull();expect(region.getAttribute('role')).toBeNull();
 });
 it('desplaza con flechas solo la región enfocada y deja Tab y controles internos libres',async()=>{
  const f=await mount();const region=f.nativeElement.querySelector('.table-wrap') as HTMLElement;region.focus();
  const arrow=new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true});region.dispatchEvent(arrow);expect(arrow.defaultPrevented).toBeTrue();expect(region.scrollLeft).toBeGreaterThan(0);
  const button=document.createElement('button');region.appendChild(button);button.focus();const childArrow=new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true});button.dispatchEvent(childArrow);expect(childArrow.defaultPrevented).toBeFalse();
 });

});
