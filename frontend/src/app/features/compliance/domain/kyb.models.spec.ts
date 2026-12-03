import { riskFactorsOf } from './risk.models';
import { KYB_ATTENTION, KYB_FLAG_LABELS } from './kyb.models';

describe('K3 · matriz KYB y avisos', () => {
  it('los factores de la matriz KYB salen de la matriz aprobada, con sus nombres', () => {
    const factors = riskFactorsOf({ schema: 'compliance-kyb-risk-v1', labels: { structure: 'Estructura' },
      factors: { sector: [], structure: [] }, bands: [] });
    expect(factors).toEqual([{ key: 'sector', label: 'sector' }, { key: 'structure', label: 'Estructura' }]);
  });
  it('sin matriz KYB se usan los cinco factores de C2', () => {
    expect(riskFactorsOf(null).map(f => f.key)).toEqual(['client', 'product', 'channel', 'jurisdiction', 'activity']);
  });
  it('todo aviso que exige acción tiene su texto', () => {
    for (const flag of KYB_ATTENTION) expect(KYB_FLAG_LABELS[flag]).toBeTruthy();
  });
});
