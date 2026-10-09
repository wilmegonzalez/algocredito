import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PaymentsOverviewComponent } from './payments-overview.component';

describe('Payment overview metric universe', () => {
  it('identifies monetary sums and receipt counts as page summaries, not filtered-universe totals', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentsOverviewComponent], providers: [provideRouter([])] }).compileComponents();
    const fixture = TestBed.createComponent(PaymentsOverviewComponent);
    fixture.componentInstance.total = 100;
    fixture.componentInstance.totalPages = 4;
    fixture.componentInstance.totalByCurrency = [{ currency: 'DOP', amount: 110 }];
    fixture.componentInstance.todayTotalByCurrency = [{ currency: 'USD', amount: 20 }];
    fixture.componentInstance.availableReceiptCount = 2;
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('CONFIRMADOS EN ESTA PÁGINA');
    expect(text).toContain('RECIBOS DE ESTA PÁGINA');
    expect(text).toContain('HOY EN ESTA PÁGINA');
    fixture.destroy();
  });
});
