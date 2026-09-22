import { accessRoleLabel, initials } from './person';

describe('person presentation', () => {
  it('crea iniciales consistentes', () => {
    expect(initials('  Ana María Pérez  ')).toBe('AM');
    expect(initials('', 'PF')).toBe('PF');
  });

  it('traduce roles conocidos y conserva extensiones', () => {
    expect(accessRoleLabel('OWNER')).toBe('Propietario');
    expect(accessRoleLabel('CUSTOM')).toBe('CUSTOM');
  });
});
