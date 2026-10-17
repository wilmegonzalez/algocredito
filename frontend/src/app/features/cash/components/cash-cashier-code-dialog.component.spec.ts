import { TestBed } from '@angular/core/testing';
import { CashCashierCodeDialogComponent } from './cash-cashier-code-dialog.component';

describe('CashCashierCodeDialogComponent', () => {
  async function mount(currentCode: string | null, code: string) {
    await TestBed.configureTestingModule({ imports: [CashCashierCodeDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(CashCashierCodeDialogComponent);
    fixture.componentRef.setInput('draft', { cashierUserId: 'u1', code, reason: '' });
    fixture.componentRef.setInput('cashierName', 'Juan Pérez');
    fixture.componentRef.setInput('currentCode', currentCode);
    fixture.componentRef.setInput('saving', false);
    fixture.componentRef.setInput('error', '');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  const submit = (fixture: { nativeElement: HTMLElement }) =>
    fixture.nativeElement.querySelector('button[type="submit"]') as HTMLButtonElement;

  it('muestra el código actual y no ofrece ni prefijo ni próximo número', async () => {
    const fixture = await mount('CAJ0001', 'CAJ0001');
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('CAJ0001');
    expect(text).toContain('Numeraciones y secuencias');
    expect(fixture.nativeElement.querySelector('input[name="prefix"]')).toBeNull();
    expect(text).not.toContain('Próximo número');
  });

  it('no guarda mientras consulta ni si el código no cambió (sin distinguir mayúsculas)', async () => {
    expect(submit(await mount(null, '')).disabled).toBeTrue();
    TestBed.resetTestingModule();
    expect(submit(await mount('CAJ0001', 'caj0001')).disabled).toBeTrue();
    TestBed.resetTestingModule();
    expect(submit(await mount('CAJ0001', 'CAJ-MARIA')).disabled).toBeFalse();
  });
});
