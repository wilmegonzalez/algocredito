import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ClientsOverviewComponent } from './clients-overview.component';
import {
  CLIENT_LIST_VIEW_STORAGE_KEY,
  type ClientApprovalFilter
} from '../domain/clients-list.logic';
import type { Client } from '../models/customers.models';

/*
 * El directorio, con la misma mecánica que Préstamos, Roles, Usuarios y
 * Cobranza: buscar, filtrar y tres vistas. Lo propio de aquí es que la lista
 * se pagina en el servidor, así que el filtro de aprobación y el tamaño de
 * página se avisan hacia fuera en vez de recortar lo ya descargado.
 */

function cliente(patch: Partial<Client> = {}): Client {
  return {
    id: 'cliente-1',
    clientCode: 'CLI-0001',
    firstName: 'Ana',
    lastName: 'Pérez',
    documentType: 'CEDULA',
    documentNumber: '001-1234567-8',
    phone: '8095550101',
    email: 'ana@example.test',
    occupation: 'Comerciante',
    status: 'ACTIVE',
    approvalStatus: 'APPROVED',
    createdByName: 'Wilme Demo',
    loanCount: 2,
    isArchived: false,
    isAnonymized: false,
    createdAt: '2026-01-01T00:00:00Z',
    ...patch
  } as Client;
}

const CLIENTES: Client[] = [
  cliente(),
  cliente({
    id: 'cliente-2', firstName: 'Luis', lastName: 'Gómez',
    documentNumber: '002-7654321-9', approvalStatus: 'PENDING_APPROVAL',
    status: 'INACTIVE', loanCount: 0
  })
];

async function montar(
  entradas: Partial<{
    clients: Client[]; loading: boolean; loadError: string;
    total: number; totalPages: number; page: number; pageSize: number;
    approval: ClientApprovalFilter; search: string; assignedPortfolioOnly: boolean;
  }> = {}
): Promise<ComponentFixture<ClientsOverviewComponent>> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ClientsOverviewComponent],
    providers: [provideRouter([])]
  });
  const fixture = TestBed.createComponent(ClientsOverviewComponent);
  const entrada = {
    clients: CLIENTES, assignees: [], search: '', includeArchived: false,
    loading: false, loadError: '', canCreate: true, canEdit: true,
    canApprove: true, canReopenPermission: true, canManageLifecycle: true,
    canAssign: false, canCreateLoan: true, currentRole: 'OWNER',
    currentUserId: 'usuario-1', loanPolicies: undefined,
    organizationCurrency: 'DOP', page: 1, totalPages: 1, total: 2,
    pageSize: 25, approval: '' as ClientApprovalFilter,
    ...entradas
  };
  for (const [nombre, valor] of Object.entries(entrada)) {
    fixture.componentRef.setInput(nombre, valor);
  }
  fixture.detectChanges();
  return fixture;
}

function texto(fixture: ComponentFixture<ClientsOverviewComponent>): string {
  return ((fixture.nativeElement as HTMLElement).textContent ?? '')
    .replace(/\s+/g, ' ');
}

function pulsar(
  fixture: ComponentFixture<ClientsOverviewComponent>,
  selector: string, contiene: string
): void {
  const botones = (fixture.nativeElement as HTMLElement)
    .querySelectorAll<HTMLButtonElement>(selector);
  const boton = [...botones].find((item) => item.textContent?.trim() === contiene)
    ?? [...botones].find((item) => item.textContent?.includes(contiene));
  if (!boton) throw new Error(`No existe el botón ${contiene}`);
  boton.click();
  fixture.detectChanges();
}

describe('directorio de clientes', () => {
  beforeEach(() => localStorage.removeItem(CLIENT_LIST_VIEW_STORAGE_KEY));
  afterAll(() => localStorage.removeItem(CLIENT_LIST_VIEW_STORAGE_KEY));

  it('abre en la tabla y ofrece las mismas tres vistas', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    const vistas = [...element.querySelectorAll('.view-switch button')]
      .map((boton) => boton.textContent?.trim());
    expect(vistas).toEqual(['Fichas', 'Tabla', 'Lista']);
    expect(element.querySelectorAll('.clients-table tbody tr').length).toBe(2);
  });

  it('las fichas y la lista enseñan a los mismos clientes', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;

    pulsar(fixture, '.view-switch button', 'Fichas');
    expect(element.querySelectorAll('.client-card').length).toBe(2);
    expect(element.querySelectorAll('.clients-table tbody tr').length).toBe(0);

    pulsar(fixture, '.view-switch button', 'Lista');
    expect(element.querySelectorAll('.client-row').length).toBe(2);
  });

  it('la vista elegida se recuerda para la próxima visita', async () => {
    const primera = await montar();
    pulsar(primera, '.view-switch button', 'Fichas');
    expect(localStorage.getItem(CLIENT_LIST_VIEW_STORAGE_KEY)).toBe('CARDS');
    const segunda = await montar();
    expect(segunda.componentInstance.listView).toBe('CARDS');
  });

  /*
   * El directorio se pagina en el servidor: el filtro tiene que salir de la
   * pantalla, no recortar lo ya descargado, o escondería al cliente que está
   * pendiente de aprobación en la página dos.
   */
  it('pide el filtro de aprobación hacia fuera', async () => {
    const fixture = await montar();
    const pedidos: string[] = [];
    fixture.componentInstance.approvalFilterChange
      .subscribe((valor) => pedidos.push(valor));

    pulsar(fixture, '.filter-tabs button', 'Por aprobar');
    expect(pedidos).toEqual(['PENDING_APPROVAL']);
    // Y las filas siguen siendo las que mandó el servidor, sin recortarlas.
    expect((fixture.nativeElement as HTMLElement)
      .querySelectorAll('.clients-table tbody tr').length).toBe(2);
  });

  it('pide el tamaño de página hacia fuera', async () => {
    const fixture = await montar();
    const pedidos: number[] = [];
    fixture.componentInstance.pageSizeChange.subscribe((valor) => pedidos.push(valor));
    pulsar(fixture, '.page-size button', '50');
    expect(pedidos).toEqual([50]);
  });

  it('la barra de páginas dice qué tramo se está viendo', async () => {
    const fixture = await montar({ total: 137, totalPages: 6, page: 3 });
    expect(texto(fixture)).toContain('51–75 de 137 clientes');
  });

  it('con la carga fallida enseña el fallo, no «crea tu primer cliente»', async () => {
    const fixture = await montar({
      clients: [], loadError: 'No pudimos cargar los clientes.', total: 0
    });
    const contenido = texto(fixture);
    expect(contenido).toContain('No pudimos cargar los clientes');
    expect(contenido).not.toContain('Crea tu primer cliente');
  });

  it('el vacío por filtro ofrece quitarlo, no crear un cliente', async () => {
    const fixture = await montar({
      clients: [], total: 0, approval: 'REJECTED'
    });
    const contenido = texto(fixture);
    expect(contenido).toContain('No encontramos coincidencias');
    expect(contenido).toContain('Ver todos los clientes');
    expect(contenido).not.toContain('Agregar cliente');
  });

  it('explica el alcance de cartera sin sugerir un alta duplicada', async () => {
    const fixture = await montar({ clients: [], total: 0, assignedPortfolioOnly: true });
    const contenido = texto(fixture);
    expect(contenido).toContain('No hay clientes en tu cartera visible');
    expect(contenido).toContain('Nuevo cliente');
    expect(contenido).not.toContain('Crea tu primer cliente');
    expect(contenido).not.toContain('Agregar cliente');
  });

  /*
   * Los rótulos y las acciones estaban a 7 y 8 píxeles: por debajo de lo que
   * se lee sin acercarse a la pantalla, y son lo que dice en qué estado está
   * cada cliente.
   */
  it('ningún texto de la lista baja de 10 píxeles', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    document.body.appendChild(element);
    try {
      const sospechosos = element.querySelectorAll<HTMLElement>(
        '.approval-status, .approval-meta, .assignment-name, .contact,'
        + ' .archived-toggle, .cell-copy small'
      );
      expect(sospechosos.length).toBeGreaterThan(0);
      for (const nodo of sospechosos) {
        const tamano = Number.parseFloat(getComputedStyle(nodo).fontSize);
        expect(tamano).toBeGreaterThanOrEqual(10);
      }
    } finally {
      element.remove();
    }
  });

  /*
   * Antes eran hasta siete controles sueltos por fila: se envolvían a una
   * segunda línea y dejaban el lápiz colgando bajo el archivador.
   */
  it('deja un solo control de acciones por fila', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    const filas = element.querySelectorAll('.clients-table tbody tr');
    for (const fila of filas) {
      expect(fila.querySelectorAll('app-row-actions-menu').length).toBe(1);
    }
    // Y ningún botón suelto de los de antes.
    expect(element.querySelectorAll('.loan-action, .review-action').length).toBe(0);
  });

  it('el menú nombra lo que se puede hacer, en vez de dibujar iconos sueltos', async () => {
    const fixture = await montar();
    const acciones = fixture.componentInstance
      .actionsFor(CLIENTES[1]!)
      .map((accion) => accion.label);

    // El segundo cliente está pendiente de aprobación: aparece su cola.
    expect(acciones).toContain('Ver ficha');
    expect(acciones).toContain('Aprobar cliente');
    expect(acciones).toContain('Devolver para corrección');
    expect(acciones).toContain('Rechazar cliente');
    expect(acciones).toContain('Editar cliente');
  });

  /*
   * Que una acción desaparezca sin explicación hace pensar que la aplicación
   * se equivocó. Desactivada con su motivo, se entiende.
   */
  it('editar un cliente archivado se desactiva con su motivo', async () => {
    const fixture = await montar();
    const editar = fixture.componentInstance
      .actionsFor(cliente({ isArchived: true }))
      .find((accion) => accion.id === 'edit');

    expect(editar?.disabled).toBeTrue();
    expect(editar?.disabledReason).toContain('Restaura');
  });

  it('sin permiso de revisión no ofrece aprobar ni rechazar', async () => {
    const fixture = await montar({ });
    fixture.componentRef.setInput('canApprove', false);
    fixture.componentRef.setInput('canReopenPermission', false);
    fixture.detectChanges();
    const acciones = fixture.componentInstance
      .actionsFor(CLIENTES[1]!)
      .map((accion) => accion.id);
    expect(acciones).not.toContain('approve');
    expect(acciones).not.toContain('reject');
    expect(acciones).toContain('open');
  });
  it('el nombre enlaza al expediente individual existente', async () => {
    const fixture = await montar();
    const nameLink: HTMLAnchorElement = fixture.nativeElement.querySelector('.client-link');
    expect(nameLink.textContent).toContain('Ana Pérez');
    expect(nameLink.getAttribute('href')).toBe('/clientes/cliente-1');
  });

});
