import {
  TEAM_FILTERS,
  TEAM_LIST_VIEWS,
  matchesTeamFilter,
  readTeamListView,
  teamCountLabel,
  teamSearchHaystack,
  visibleTeamMembers,
  type RosterMember
} from './users-page.list';

function persona(patch: Partial<RosterMember> = {}): RosterMember {
  return {
    name: 'Ana Pérez',
    email: 'ana@empresa.test',
    username: 'ana.perez',
    roleName: 'Cajero',
    isActive: true,
    mustChangePassword: false,
    primaryBranchName: 'Sucursal Norte',
    ...patch
  };
}

describe('listado de usuarios', () => {
  it('vuelve a la tabla cuando lo guardado no es una vista', () => {
    expect(readTeamListView('CARDS')).toBe('CARDS');
    expect(readTeamListView('COMPACT')).toBe('COMPACT');
    // Basura, vacío o ausente: la pantalla se dibuja igual.
    expect(readTeamListView('GALERIA')).toBe('TABLE');
    expect(readTeamListView(null)).toBe('TABLE');
    expect(readTeamListView(undefined)).toBe('TABLE');
  });

  it('ofrece las mismas tres vistas que los demás listados', () => {
    expect(TEAM_LIST_VIEWS.map((view) => view.value))
      .toEqual(['CARDS', 'TABLE', 'COMPACT']);
    // Cada vista se anuncia con una frase, no solo con un icono.
    for (const view of TEAM_LIST_VIEWS) expect(view.hint.length).toBeGreaterThan(8);
  });

  it('separa activos, inactivos y clave pendiente', () => {
    const activa = persona();
    const inactiva = persona({ isActive: false });
    const pendiente = persona({ mustChangePassword: true });

    expect(matchesTeamFilter(activa, 'ACTIVE')).toBe(true);
    expect(matchesTeamFilter(inactiva, 'ACTIVE')).toBe(false);
    expect(matchesTeamFilter(inactiva, 'INACTIVE')).toBe(true);
    expect(matchesTeamFilter(pendiente, 'PENDING_PASSWORD')).toBe(true);
    expect(matchesTeamFilter(activa, 'PENDING_PASSWORD')).toBe(false);
    // Sin filtro pasa todo el mundo, también quien está inactivo.
    for (const quien of [activa, inactiva, pendiente]) {
      expect(matchesTeamFilter(quien, '')).toBe(true);
    }
    expect(TEAM_FILTERS.map((item) => item.value))
      .toEqual(['', 'ACTIVE', 'INACTIVE', 'PENDING_PASSWORD']);
  });

  it('busca por nombre, correo, usuario, rol y sucursal', () => {
    const texto = teamSearchHaystack(persona({
      roles: [{ roleName: 'Auditor' }]
    }));
    for (const dato of [
      'ana pérez', 'ana@empresa.test', 'ana.perez', 'cajero',
      'sucursal norte', 'auditor'
    ]) {
      expect(texto).toContain(dato);
    }
  });

  it('encuentra a alguien por su sucursal sin leer la tabla entera', () => {
    const usuarios = [
      persona({ name: 'Ana Pérez', primaryBranchName: 'Sucursal Norte' }),
      persona({ name: 'Luis Gómez', primaryBranchName: 'Sucursal Principal' })
    ];
    const encontrados = visibleTeamMembers({
      members: usuarios, filter: '', search: '  NORTE '
    });
    expect(encontrados.map((quien) => quien.name)).toEqual(['Ana Pérez']);
  });

  it('cruza el filtro con la búsqueda', () => {
    const usuarios = [
      persona({ name: 'Ana Pérez', isActive: true }),
      persona({ name: 'Ana Rodríguez', isActive: false })
    ];
    const encontrados = visibleTeamMembers({
      members: usuarios, filter: 'INACTIVE', search: 'ana'
    });
    expect(encontrados.map((quien) => quien.name)).toEqual(['Ana Rodríguez']);
  });

  it('no dice «1 persona en esta empresa» cuando hay más escondidas', () => {
    expect(teamCountLabel(1, 1)).toBe('1 persona en esta empresa');
    expect(teamCountLabel(4, 4)).toBe('4 personas en esta empresa');
    // Con filtro puesto, la frase distingue lo que se ve de lo que hay.
    expect(teamCountLabel(1, 4)).toBe('1 persona de 4 en esta empresa');
  });
});
