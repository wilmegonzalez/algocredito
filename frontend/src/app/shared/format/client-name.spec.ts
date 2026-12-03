import { ClientNamePipe, clientDisplayName, clientInitials } from './client-name';

describe('Nombre visible de cliente (K0)', () => {
  it('une nombre y apellido sin espacios sobrantes, como antes', () => {
    expect(clientDisplayName({ firstName: 'Ana', lastName: 'Pérez' })).toBe('Ana Pérez');
    expect(clientDisplayName({ firstName: ' José Miguel ', lastName: 'De la Cruz' })).toBe('José Miguel De la Cruz');
    expect(clientDisplayName({ firstName: 'Ana', lastName: null })).toBe('Ana');
  });

  it('acepta las variantes de las respuestas sin cambiar el contrato HTTP', () => {
    expect(clientDisplayName({ holderFirstName: 'Lucía', holderLastName: 'Ahorro' })).toBe('Lucía Ahorro');
    expect(clientDisplayName({ clientFirstName: 'Mario', clientLastName: 'Coincidencia' })).toBe('Mario Coincidencia');
  });

  it('sin datos devuelve vacío; el pipe da lo mismo', () => {
    expect(clientDisplayName(null)).toBe('');
    expect(new ClientNamePipe().transform({ firstName: 'Ana', lastName: 'Pérez' })).toBe('Ana Pérez');
    expect(new ClientNamePipe().transform(undefined)).toBe('');
  });

  it('K1: una empresa se muestra con su razón social y sus iniciales', () => {
    const company = { partyType: 'COMPANY', legalName: 'Distribuidora Caribe, S.R.L.', firstName: 'Distribuidora Caribe, S.R.L.', lastName: '' };
    expect(clientDisplayName(company)).toBe('Distribuidora Caribe, S.R.L.');
    expect(clientInitials(company)).toBe('DC');
    expect(clientInitials({ partyType: 'PERSON', firstName: 'ana', lastName: 'pérez' })).toBe('AP');
    // Respuesta antigua o empresa anonimizada sin razón social: nombre y apellido.
    expect(clientDisplayName({ legalName: null, firstName: 'Cliente', lastName: 'anonimizado-1a2b' })).toBe('Cliente anonimizado-1a2b');
  });
});
