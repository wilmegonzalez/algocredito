import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { AccountingApiService } from '../../accounting/data-access/accounting-api.service';
import { createCashMovementForm } from '../domain/cash-page.logic';
import { CashMovementDialogComponent } from './cash-movement-dialog.component';

describe('CashMovementDialogComponent', () => {
  async function render(correctionOnly: boolean): Promise<string[]> {
    await TestBed.configureTestingModule({
      imports: [CashMovementDialogComponent],
      providers: [{
        provide: AccountingApiService,
        useValue: { bankAccounts: () => of([]), operationalExpenses: () => of([]) }
      }]
    }).compileComponents();
    const fixture = TestBed.createComponent(CashMovementDialogComponent);
    fixture.componentRef.setInput('draft', { ...createCashMovementForm(), movementType: 'FORMAL_ADJUSTMENT' });
    fixture.componentRef.setInput('saving', false);
    fixture.componentRef.setInput('uploading', false);
    fixture.componentRef.setInput('error', '');
    fixture.componentRef.setInput('cashRegisterName', 'Caja 1');
    fixture.componentRef.setInput('currency', 'DOP');
    fixture.componentRef.setInput('branchId', 'branch-1');
    fixture.componentRef.setInput('correctionOnly', correctionOnly);
    fixture.detectChanges();
    const select = (fixture.nativeElement as HTMLElement).querySelector<HTMLSelectElement>('select[name="movementType"]')!;
    return Array.from(select.options).map((option) => option.value);
  }

  it('en la caja propia ofrece todos los tipos de movimiento', async () => {
    expect(await render(false)).toEqual(['ADDITIONAL_FUND', 'WITHDRAWAL', 'AUTHORIZED_EXPENSE', 'DEPOSIT', 'FORMAL_ADJUSTMENT', 'OTHER']);
  });

  it('en la caja de otra persona solo ofrece el ajuste formal', async () => {
    expect(await render(true)).toEqual(['FORMAL_ADJUSTMENT']);
  });
});
