import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccessibleDialogDirective } from './accessible-dialog.directive';
import { PendingRequirementsComponent } from './pending-requirements.component';
import { PaginationBarComponent } from './pagination-bar.component';
import { StatusBadgeComponent } from './status-badge.component';
import { PageHeaderComponent } from './page-header.component';
import { provideRouter } from '@angular/router';

@Component({
  standalone: true,
  imports: [AccessibleDialogDirective],
  template: `
    <section role="dialog" aria-modal="true" aria-labelledby="dialog-title">
      <h2 id="dialog-title">Confirmación</h2>
      <button class="close-button" type="button" (click)="closed = true">Cerrar</button>
      <button type="button">Continuar</button>
    </section>
  `
})
class DialogHost {
  closed = false;
}

describe('componentes comunes de experiencia', () => {
  it('presenta el estado interno con texto en español', async () => {
    await TestBed.configureTestingModule({ imports: [StatusBadgeComponent] }).compileComponents();
    const fixture = TestBed.createComponent(StatusBadgeComponent);
    fixture.componentRef.setInput('value', 'APPROVED_PENDING_DOCUMENTS');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Aprobado, pendiente de documentos');
  });

  it('un mismo estado se ve igual en toda la aplicación', async () => {
    // La etiqueta sale de un único sitio: escribirla a mano en cada
    // pantalla acabaría diciendo cosas distintas para lo mismo.
    await TestBed.configureTestingModule({ imports: [StatusBadgeComponent] }).compileComponents();
    const fixture = TestBed.createComponent(StatusBadgeComponent);
    fixture.componentRef.setInput('value', 'DEFAULTED');
    fixture.detectChanges();

    const badge = fixture.nativeElement.querySelector('.status');
    expect(badge.classList).toContain('DEFAULTED');
    expect(badge.getAttribute('aria-label')).toContain('Estado:');
  });

  it('CANCELLED y CANCELED se pintan igual: conviven en el histórico', async () => {
    await TestBed.configureTestingModule({ imports: [StatusBadgeComponent] }).compileComponents();
    const fixture = TestBed.createComponent(StatusBadgeComponent);
    fixture.componentRef.setInput('value', 'CANCELLED');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.status').classList)
      .toContain('CANCELED');
  });

  it('un indicador derivado usa tono sin fingir un estado que no existe', async () => {
    // "5 clientes" no es un estado guardado, pero debe compartir colores.
    await TestBed.configureTestingModule({ imports: [StatusBadgeComponent] }).compileComponents();
    const fixture = TestBed.createComponent(StatusBadgeComponent);
    fixture.componentRef.setInput('label', '5 CLIENTE(S)');
    fixture.componentRef.setInput('tone', 'POSITIVE');
    fixture.detectChanges();

    const badge = fixture.nativeElement.querySelector('.status');
    expect(badge.textContent.trim()).toBe('5 CLIENTE(S)');
    // El tono es una clase propia, no un código de estado prestado.
    expect(badge.classList).toContain('tone-positive');
    expect(badge.classList).not.toContain('ACTIVE');
    // Sin código de estado, no se anuncia como tal.
    expect(badge.getAttribute('aria-label')).toBe('5 CLIENTE(S)');
  });

  it('un estado real admite una etiqueta más precisa sin perder su color', async () => {
    // «Vigente» dice más que «Activa» para una política, pero el color sigue
    // siendo el de ACTIVE en toda la aplicación.
    await TestBed.configureTestingModule({ imports: [StatusBadgeComponent] }).compileComponents();
    const fixture = TestBed.createComponent(StatusBadgeComponent);
    fixture.componentRef.setInput('value', 'ACTIVE');
    fixture.componentRef.setInput('label', 'Vigente');
    fixture.detectChanges();

    const badge = fixture.nativeElement.querySelector('.status');
    expect(badge.textContent.trim()).toBe('Vigente');
    expect(badge.classList).toContain('ACTIVE');
    expect(badge.getAttribute('aria-label')).toBe('Estado: Vigente');
  });

  it('el encabezado de una ficha lleva el enlace de vuelta encima del título', async () => {
    await TestBed.configureTestingModule({
      imports: [PageHeaderComponent],
      providers: [provideRouter([])]
    }).compileComponents();
    const fixture = TestBed.createComponent(PageHeaderComponent);
    fixture.componentRef.setInput('title', 'Ana Pérez');
    fixture.componentRef.setInput('eyebrow', 'EQUIPO');
    fixture.componentRef.setInput('backLink', '/empleados');
    fixture.componentRef.setInput('backLabel', 'Volver a empleados');
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const back = host.querySelector('a.back-link');
    expect(back?.textContent?.trim()).toBe('Volver a empleados');
    expect(back?.getAttribute('href')).toBe('/empleados');
    // El enlace precede al encabezado: primero se sabe de dónde se viene.
    expect(host.firstElementChild).toBe(back);
    expect(host.querySelector('.page-heading h1')?.textContent).toBe('Ana Pérez');
    expect(host.querySelector('.eyebrow')?.textContent).toBe('EQUIPO');
  });

  it('sin enlace de vuelta no deja un hueco encima del título', async () => {
    await TestBed.configureTestingModule({
      imports: [PageHeaderComponent],
      providers: [provideRouter([])]
    }).compileComponents();
    const fixture = TestBed.createComponent(PageHeaderComponent);
    fixture.componentRef.setInput('title', 'Préstamos');
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.back-link')).toBeNull();
  });

  it('explica los requisitos faltantes', async () => {
    await TestBed.configureTestingModule({ imports: [PendingRequirementsComponent] }).compileComponents();
    const fixture = TestBed.createComponent(PendingRequirementsComponent);
    fixture.componentRef.setInput('items', ['SIGNED_CONTRACT', 'PRODUCT_GUARANTEES']);
    fixture.componentRef.setInput('action', 'confirmar el desembolso');
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Contrato firmado');
    expect(text).toContain('Garantías requeridas por el producto');
  });

  it('la barra de páginas dice cuántos registros hay detrás', async () => {
    // Sin el total, «página 1 de 1» no distingue entre tres clientes y un
    // filtro que se comió a los demás.
    await TestBed.configureTestingModule({ imports: [PaginationBarComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaginationBarComponent);
    fixture.componentRef.setInput('page', 3);
    fixture.componentRef.setInput('totalPages', 800);
    fixture.componentRef.setInput('total', 20000);
    fixture.componentRef.setInput('noun', 'clientes');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Página 3 de 800');
    expect(text).toContain('20000 clientes');
  });

  it('dice qué tramo se está viendo cuando conoce el tamaño de página', async () => {
    // «Página 3 de 800» no dice si se está viendo el registro 51 o el 5000.
    await TestBed.configureTestingModule({ imports: [PaginationBarComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaginationBarComponent);
    fixture.componentRef.setInput('page', 3);
    fixture.componentRef.setInput('totalPages', 6);
    fixture.componentRef.setInput('total', 137);
    fixture.componentRef.setInput('pageSize', 25);
    fixture.componentRef.setInput('noun', 'préstamos');
    fixture.detectChanges();

    const text = (fixture.nativeElement.textContent as string).replace(/\s+/g, ' ');
    expect(text).toContain('51–75 de 137 préstamos');
  });

  it('la última página no promete más registros de los que hay', async () => {
    await TestBed.configureTestingModule({ imports: [PaginationBarComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaginationBarComponent);
    fixture.componentRef.setInput('page', 6);
    fixture.componentRef.setInput('totalPages', 6);
    fixture.componentRef.setInput('total', 137);
    fixture.componentRef.setInput('pageSize', 25);
    fixture.detectChanges();

    const text = (fixture.nativeElement.textContent as string).replace(/\s+/g, ' ');
    expect(text).toContain('126–137 de 137');
  });

  /*
   * Con muchas páginas, avanzar de una en una es el único camino: llegar a la
   * doce son once clics.
   */
  it('ofrece números y extremos para saltar de página', async () => {
    await TestBed.configureTestingModule({ imports: [PaginationBarComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaginationBarComponent);
    fixture.componentRef.setInput('page', 8);
    fixture.componentRef.setInput('totalPages', 20);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    const numeros = [...element.querySelectorAll('.page-number')]
      .map((boton) => boton.textContent?.trim());
    expect(numeros).toEqual(['6', '7', '8', '9', '10']);
    expect(element.querySelector('.page-number.active')?.textContent?.trim()).toBe('8');

    const saltos: number[] = [];
    fixture.componentInstance.pageChange.subscribe((page) => saltos.push(page));
    element.querySelector<HTMLButtonElement>('[aria-label="Ir a la última página"]')!.click();
    element.querySelector<HTMLButtonElement>('[aria-label="Ir a la primera página"]')!.click();
    element.querySelector<HTMLButtonElement>('[aria-label="Ir a la página 6"]')!.click();
    expect(saltos).toEqual([20, 1, 6]);
  });

  it('la ventana de números se pega al extremo sin salirse del rango', async () => {
    await TestBed.configureTestingModule({ imports: [PaginationBarComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaginationBarComponent);
    fixture.componentRef.setInput('page', 1);
    fixture.componentRef.setInput('totalPages', 3);
    fixture.detectChanges();
    const primera = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('.page-number')].map((boton) => boton.textContent?.trim());
    // Tres páginas: tres números, y ninguno inventado ni un cero.
    expect(primera).toEqual(['1', '2', '3']);

    fixture.componentRef.setInput('page', 20);
    fixture.componentRef.setInput('totalPages', 20);
    fixture.detectChanges();
    const ultima = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('.page-number')].map((boton) => boton.textContent?.trim());
    expect(ultima).toEqual(['16', '17', '18', '19', '20']);
  });

  /*
   * Con una sola página no hay a dónde ir: dos flechas apagadas son dos
   * bloques grises que no llevan a ninguna parte y compiten con el recuento,
   * que es la información.
   */
  it('con una sola página no enseña controles', async () => {
    await TestBed.configureTestingModule({ imports: [PaginationBarComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaginationBarComponent);
    fixture.componentRef.setInput('page', 1);
    fixture.componentRef.setInput('totalPages', 1);
    fixture.componentRef.setInput('total', 3);
    fixture.componentRef.setInput('noun', 'préstamos');
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelectorAll('button').length).toBe(0);
    // Pero sigue diciendo cuántos hay: es lo único que aporta ahí.
    expect(element.textContent).toContain('3 préstamos');
  });

  it('la barra de páginas no deja salirse por los extremos', async () => {
    await TestBed.configureTestingModule({ imports: [PaginationBarComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaginationBarComponent);
    fixture.componentRef.setInput('page', 1);
    fixture.componentRef.setInput('totalPages', 3);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    const anterior = element
      .querySelector<HTMLButtonElement>('[aria-label="Ir a la página anterior"]')!;
    const siguiente = element
      .querySelector<HTMLButtonElement>('[aria-label="Ir a la página siguiente"]')!;
    expect(anterior.disabled).toBeTrue();
    expect(siguiente.disabled).toBeFalse();

    fixture.componentRef.setInput('page', 3);
    fixture.detectChanges();
    expect(element
      .querySelector<HTMLButtonElement>('[aria-label="Ir a la página siguiente"]')!
      .disabled).toBeTrue();
  });

  it('la barra de páginas emite la página pedida', async () => {
    await TestBed.configureTestingModule({ imports: [PaginationBarComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaginationBarComponent);
    fixture.componentRef.setInput('page', 4);
    fixture.componentRef.setInput('totalPages', 9);
    fixture.detectChanges();

    const emitted: number[] = [];
    fixture.componentInstance.pageChange.subscribe((page) => emitted.push(page));
    // Por su nombre accesible y no por su posición: la barra también trae
    // primera y última cuando hay páginas de sobra, y el orden cambiaría.
    const element = fixture.nativeElement as HTMLElement;
    element.querySelector<HTMLButtonElement>('[aria-label="Ir a la página anterior"]')!.click();
    element.querySelector<HTMLButtonElement>('[aria-label="Ir a la página siguiente"]')!.click();
    expect(emitted).toEqual([3, 5]);
  });

  it('cierra un diálogo con Escape y conserva un nombre accesible', async () => {
    await TestBed.configureTestingModule({ imports: [DialogHost] }).compileComponents();
    const fixture = TestBed.createComponent(DialogHost);
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(fixture.componentInstance.closed).toBeTrue();
    expect(dialog.getAttribute('aria-labelledby')).toBe('dialog-title');
  });
});
