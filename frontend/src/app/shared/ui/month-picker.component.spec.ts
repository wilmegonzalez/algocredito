import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { MonthPickerComponent } from './month-picker.component';

describe('MonthPickerComponent', () => {
  let fixture: ComponentFixture<MonthPickerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MonthPickerComponent]
    }).compileComponents();
    fixture = TestBed.createComponent(MonthPickerComponent);
  });

  it('muestra el mes en español y conserva AAAA-MM', () => {
    fixture.componentRef.setInput('value', '2028-02');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Febrero de 2028');
    expect(fixture.componentInstance.month).toBe('02');
    expect(fixture.componentInstance.year).toBe('2028');
  });

  it('emite un mes estable al cambiar mes y año', () => {
    const emitted: string[] = [];
    fixture.componentInstance.valueChange.subscribe((value) => emitted.push(value));
    fixture.componentInstance.setYear(2026);
    fixture.componentInstance.setMonth('07');
    expect(emitted.at(-1)).toBe('2026-07');
  });

  it('usa controles de teclado nativos con etiquetas accesibles', () => {
    fixture.componentRef.setInput('ariaLabel', 'Mes de la meta');
    fixture.detectChanges();
    const select = fixture.debugElement.query(By.css('select')).nativeElement;
    const selects = fixture.debugElement.queryAll(By.css('select'));
    expect(select.getAttribute('aria-label')).toContain('Mes de la meta');
    expect(selects.length).toBe(2);
    expect(selects[1].nativeElement.getAttribute('aria-label'))
      .toContain('Mes de la meta');
  });

  it('no selecciona 2000 ni otro año cuando no existe valor operativo', () => {
    fixture.componentRef.setInput('value', '');
    fixture.detectChanges();
    expect(fixture.componentInstance.year).toBe('');
    expect(fixture.componentInstance.month).toBe('');
    expect(fixture.nativeElement.textContent).not.toContain('Marzo de 2000');
  });
});
