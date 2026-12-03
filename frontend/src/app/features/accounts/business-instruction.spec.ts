import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { AccountsApi } from './accounts-api.service';
import type { BusinessAuthorities } from './accounts.models';
import { BusinessInstructionComponent, type BusinessInstructionState } from './components/business-instruction.component';

/** K5-B: el selector solo prepara la instrucción; la base revalida firmantes, poderes y límites al ejecutar. */
function authorities(overrides: Partial<BusinessAuthorities> = {}): BusinessAuthorities {
  return { company: true, operationsEnabled: true, mandates: [], documents: [{ id: 'doc-1', title: 'Acta de firmantes' }],
    signers: [
      { id: 's-a', title: 'Firmante A', name: 'Ana', acts: ['ACCOUNT_WITHDRAW'], maxAmount: '1000.00', currency: 'DOP', validUntil: null,
        signatureMode: 'INDIVIDUAL', requiredSignatures: 1 },
      { id: 's-b', title: 'Firmante B', name: 'Bruno', acts: ['ACCOUNT_TRANSFER'], maxAmount: null, currency: 'DOP', validUntil: null,
        signatureMode: 'JOINT', requiredSignatures: 2 }
    ], ...overrides };
}

describe('Cuentas de Clientes — instrucción de firmantes de empresas', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['businessAuthorities']);
    TestBed.configureTestingModule({ imports: [BusinessInstructionComponent], providers: [{ provide: AccountsApi, useValue: api }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  function mount(value: BusinessAuthorities, act: 'ACCOUNT_WITHDRAW' | 'ACCOUNT_TRANSFER' = 'ACCOUNT_WITHDRAW') {
    api.businessAuthorities.and.returnValue(of(value));
    const fixture = TestBed.createComponent(BusinessInstructionComponent);
    const states: BusinessInstructionState[] = [];
    fixture.componentInstance.stateChange.subscribe(state => states.push(state));
    fixture.componentRef.setInput('accountId', 'acc-1');
    fixture.componentRef.setInput('act', act);
    fixture.detectChanges();
    return { fixture, states };
  }

  it('solo ofrece firmantes con el acto y exige firmante y evidencia', () => {
    const { fixture, states } = mount(authorities());
    const labels = Array.from(fixture.nativeElement.querySelectorAll('label.choice')) as HTMLElement[];
    expect(labels.length).toBe(1);
    expect(labels[0]!.textContent).toContain('Ana');
    expect(labels[0]!.textContent).toContain('individual');
    expect(states.at(-1)).toEqual({ company: true, instruction: null });
    fixture.componentInstance.toggle('s-a');
    expect(states.at(-1)!.instruction).toBeNull();
    fixture.componentInstance.evidenceId = 'doc-1';
    fixture.componentInstance.emit();
    expect(states.at(-1)!.instruction).toEqual({ signerInstrumentIds: ['s-a'], evidenceId: 'doc-1' });
  });

  it('una persona titular no necesita instrucción', () => {
    const { fixture, states } = mount(authorities({ company: false, signers: [], documents: [] }));
    expect(fixture.nativeElement.querySelector('fieldset')).toBeNull();
    expect(states.at(-1)).toEqual({ company: false, instruction: null });
  });

  it('avisa cuando no hay firmantes visibles con facultad', () => {
    const { fixture } = mount(authorities(), 'ACCOUNT_TRANSFER');
    fixture.componentInstance.toggle('s-a');
    expect(fixture.componentInstance.available.map(s => s.id)).toEqual(['s-b']);
    const { fixture: empty } = mount(authorities({ signers: [] }));
    expect(empty.nativeElement.textContent).toContain('No hay firmantes vigentes');
  });
});
