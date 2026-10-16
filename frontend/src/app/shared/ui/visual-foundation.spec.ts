import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PageHeaderComponent } from './page-header.component';
import { StatusBadgeComponent } from './status-badge.component';

@Component({
  standalone: true,
  imports: [PageHeaderComponent, StatusBadgeComponent],
  template: `<main class="page">
    <app-page-header title="Empresa" eyebrow="CONFIGURACIÓN" description="Revisa los datos existentes." />
    <section class="surface"><div class="surface-body">
      <div class="segmented-control" role="group" aria-label="Vista">
        <button type="button" aria-pressed="true">Tabla</button>
        <button type="button" disabled (click)="changes = changes + 1">No disponible</button>
      </div>
      <details><summary>Ver información</summary><p>Datos disponibles</p></details>
      <div class="form-grid">
        <label>Moneda<select><option>DOP</option><option>USD</option></select></label>
        <label>Roles<select multiple><option>Consulta</option><option>Operación</option></select></label>
      </div>
      <app-status-badge value="ACTIVE" />
      <table class="data-table"><tbody><tr><td class="numeric">72.28</td></tr></tbody></table>
      <table class="data-table compact"><tbody><tr><td class="numeric">72.28</td></tr></tbody></table>
    </div></section>
  </main>`
})
class FoundationHost { changes = 0; }

describe('lenguaje visual compartido', () => {
  afterEach(() => { document.documentElement.removeAttribute('data-theme'); TestBed.resetTestingModule(); });
  function mount() {
    TestBed.configureTestingModule({ imports: [FoundationHost], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(FoundationHost);
    fixture.detectChanges();
    return fixture;
  }
  it('mantiene selección nativa y excluye los selectores múltiples de la flecha personalizada', () => {
    const fixture = mount();
    const [single, multiple] = fixture.nativeElement.querySelectorAll('select') as NodeListOf<HTMLSelectElement>;
    expect(getComputedStyle(single).appearance).toBe('none');
    expect(getComputedStyle(multiple).appearance).not.toBe('none');
    single.value = 'USD'; single.dispatchEvent(new Event('change'));
    expect(single.value).toBe('USD');
    expect(single.options.length).toBe(2);
  });
  it('conserva expansión nativa y muestra un indicador diferente al abrir', () => {
    const fixture = mount();
    const details = fixture.nativeElement.querySelector('details') as HTMLDetailsElement;
    const summary = details.querySelector('summary')!;
    const closedIndicator = getComputedStyle(summary, '::after').backgroundImage;
    expect(details.open).toBeFalse();
    summary.click();
    expect(details.open).toBeTrue();
    expect(getComputedStyle(summary, '::after').backgroundImage).not.toBe(closedIndicator);
    expect(getComputedStyle(summary).minHeight).toBe('44px');
  });
  it('no convierte una opción deshabilitada en una acción', () => {
    const fixture = mount();
    (fixture.nativeElement.querySelector('button:disabled') as HTMLButtonElement).click();
    expect(fixture.componentInstance.changes).toBe(0);
  });
  it('mantiene densidad compacta y los valores numéricos', () => {
    const fixture = mount();
    const [regular, compact] = fixture.nativeElement.querySelectorAll('td') as NodeListOf<HTMLTableCellElement>;
    expect(parseFloat(getComputedStyle(compact).paddingTop)).toBeLessThan(parseFloat(getComputedStyle(regular).paddingTop));
    expect(getComputedStyle(regular).fontVariantNumeric).toContain('tabular-nums');
    expect(regular.textContent).toBe(compact.textContent);
  });
  for (const theme of ['light', 'dark']) {
    it(`hereda superficies y estados legibles en tema ${theme}`, () => {
      document.documentElement.setAttribute('data-theme', theme);
      const fixture = mount();
      const surface = fixture.nativeElement.querySelector('.surface') as HTMLElement;
      const status = fixture.nativeElement.querySelector('.status') as HTMLElement;
      expect(getComputedStyle(surface).borderRadius).toBe('18px');
      expect(getComputedStyle(status).color).not.toBe(getComputedStyle(status).backgroundColor);
      expect(status.getAttribute('aria-label')).toContain('Estado:');
      expect(status.textContent?.trim()).toBe('Activo');
    });
  }
});
