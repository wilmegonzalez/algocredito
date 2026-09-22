import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { DocumentCenterPage } from './document-center.page';
import type {
  DocumentCenterItem,
  DocumentCenterResponse
} from '../models/document-center.models';
import { environment } from '../../../../environments/environment';
import { ConfirmationService } from '../../../core/confirmation.service';

function documento(parcial: Partial<DocumentCenterItem> = {}): DocumentCenterItem {
  return {
    id: 'ctr-1',
    kind: 'LOAN_CONTRACT',
    title: 'Contrato CTR-0001',
    documentType: 'CONTRACT',
    status: 'PENDING_SIGNATURE',
    version: 1,
    createdAt: '2026-08-01T12:00:00.000Z',
    clientId: 'cli-1',
    clientName: 'María Peña',
    loanId: 'loa-1',
    loanNumber: 'PRE-25',
    employeeId: null,
    employeeName: null,
    originalName: 'CTR-0001.pdf',
    mimeType: 'application/pdf',
    byteSize: 4096,
    integritySha256: 'a'.repeat(64),
    createdByName: 'Wilme',
    contentUrl: '/api/loan-contracts/ctr-1/pdf',
    canSign: true,
    signatureDueOn: null,
    rejectedReason: null,
    rejectedAt: null,
    rejectedByName: null,
    ...parcial
  };
}

function respuesta(items: DocumentCenterItem[]): DocumentCenterResponse {
  return {
    items,
    pagination: { page: 1, limit: 25, total: items.length, totalPages: 1 },
    availableKinds: ['LOAN_CONTRACT']
  };
}

describe('Centro de documentos', () => {
  let fixture: ComponentFixture<DocumentCenterPage>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DocumentCenterPage],
      providers: [
        provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        /*
         * Rechazar un contrato pide confirmación antes de enviarse. Aquí se
         * responde que sí para poder comprobar lo que la prueba mira, que es
         * la validación del motivo, no el diálogo.
         */
        {
          provide: ConfirmationService,
          useValue: { ask: () => Promise.resolve(true) }
        }
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(DocumentCenterPage);
    // En Angular 22 el TestBed no usa zonas: mutar una propiedad y llamar a
    // `detectChanges()` no repinta nada. La forma de que la vista siga a los
    // cambios es dejarla en detección automática y esperar a que se estabilice.
    fixture.autoDetectChanges(true);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /** Resuelve la carga inicial y deja la vista pintada. */
  async function cargar(items: DocumentCenterItem[]): Promise<void> {
    await fixture.whenStable();
    http.expectOne(
      (request) => request.url === `${environment.apiUrl}/operations/documents`
    ).flush(respuesta(items));
    await fixture.whenStable();
  }

  function texto(): string {
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  /**
   * Pulsa un botón como lo haría una persona.
   *
   * Hace falta pulsar de verdad y no llamar al método: sin zonas, mutar una
   * propiedad desde la prueba no le dice nada a Angular y la vista se queda
   * como estaba. Un evento del DOM sí lo notifica, y de paso comprueba que el
   * botón existe y está enlazado.
   */
  async function pulsar(selector: string): Promise<void> {
    const boton = (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>(selector);
    if (!boton) throw new Error(`No existe el botón ${selector}`);
    boton.click();
    await fixture.whenStable();
  }

  /**
   * Las acciones secundarias de la fila viven en el menú «Más acciones»;
   * se localizan por su nombre escrito, que es como las ve la persona.
   */
  function accionDeFila(nombre: string): HTMLButtonElement | null {
    return Array.from(
      (fixture.nativeElement as HTMLElement)
        .querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    ).find((item) => item.textContent?.trim() === nombre) ?? null;
  }

  async function pulsarAccion(nombre: string): Promise<void> {
    const boton = accionDeFila(nombre);
    if (!boton) throw new Error(`No existe la acción ${nombre}`);
    boton.click();
    await fixture.whenStable();
  }

  it('identifica documento, tipo, titular, fecha y estado en cada fila', async () => {
    await cargar([documento()]);
    const contenido = texto();
    expect(contenido).toContain('Contrato CTR-0001');
    expect(contenido).toContain('Contrato');
    expect(contenido).toContain('María Peña · Préstamo PRE-25');
    expect(contenido).toContain('01/08/2026');
    expect(contenido).toContain('Pendiente de firma');
    // El tamaño ayuda a saber si vale la pena descargarlo con datos móviles.
    expect(contenido).toContain('4.0 KB');
  });

  it('envía búsqueda, tipo y estado al servidor, no filtra en el navegador', async () => {
    await cargar([documento()]);
    const componente = fixture.componentInstance;
    componente.filters.q = 'PRE-25';
    componente.filters.kind = 'LOAN_CONTRACT';
    componente.filters.status = 'PENDING_SIGNATURE';
    componente.applyFilters();
    const peticion = http.expectOne(
      (request) => request.url === `${environment.apiUrl}/operations/documents`
    );
    expect(peticion.request.params.get('q')).toBe('PRE-25');
    expect(peticion.request.params.get('kind')).toBe('LOAN_CONTRACT');
    expect(peticion.request.params.get('status')).toBe('PENDING_SIGNATURE');
    // Volver a filtrar siempre empieza por la primera página: quedarse en la
    // cuarta de un resultado nuevo enseña una lista vacía sin explicación.
    expect(peticion.request.params.get('page')).toBe('1');
    peticion.flush(respuesta([]));
    await fixture.whenStable();
    expect(texto()).toContain('No hay documentos para estos filtros');
  });

  it('ofrece vistas del archivo y consulta el estado elegido en el servidor', async () => {
    await cargar([documento({ status: 'PENDING_SIGNATURE' })]);

    expect(texto()).toContain('Pendientes');
    expect(texto()).toContain('Firmados');
    expect(texto()).toContain('Rechazados');

    await pulsar('[data-document-status="SIGNED"]');
    const peticion = http.expectOne(
      (request) => request.url === `${environment.apiUrl}/operations/documents`
    );
    expect(peticion.request.params.get('status')).toBe('SIGNED');
    peticion.flush(respuesta([]));
    await fixture.whenStable();

    const signedButton = (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[data-document-status="SIGNED"]');
    expect(signedButton?.classList).toContain('active');
  });

  it('muestra los cuatro estados de firma con su nombre en español', async () => {
    await cargar([
      documento({ id: 'a', status: 'PENDING_SIGNATURE' }),
      documento({ id: 'b', status: 'SIGNED', canSign: false }),
      documento({
        id: 'c', status: 'REJECTED', canSign: false,
        rejectedReason: 'El cliente desistió', rejectedByName: 'Wilme'
      }),
      documento({ id: 'd', status: 'EXPIRED', canSign: false })
    ]);
    const contenido = texto();
    for (const etiqueta of ['Pendiente de firma', 'Firmado', 'Rechazado', 'Vencido']) {
      expect(contenido).toContain(etiqueta);
    }
    // El motivo del rechazo se ve en la lista: es lo que hay que explicarle a
    // quien pregunte, y obligar a abrir un detalle lo esconde.
    expect(contenido).toContain('El cliente desistió');
    expect(contenido).toContain('Wilme');
  });

  it('avisa del plazo mientras el documento espera firma', async () => {
    await cargar([documento({ signatureDueOn: '2026-09-15' })]);
    expect(texto()).toContain('Vence el 15/09/2026');
  });

  it('pide el archivo por la ruta que dio el servidor, nunca una compuesta', async () => {
    await cargar([documento()]);
    void fixture.componentInstance.download(documento());
    const peticion = http.expectOne(
      `${environment.apiUrl}/loan-contracts/ctr-1/pdf`
    );
    expect(peticion.request.responseType).toBe('blob');
    peticion.flush(new Blob(['x'], { type: 'application/pdf' }));
  });

  it('recupera el contrato original si falta solo la copia firmada', async () => {
    const firmado = documento({
      status: 'SIGNED',
      canSign: false,
      contentUrl: '/api/loan-contracts/ctr-1/signed-copy'
    });
    await cargar([firmado]);

    const descarga = fixture.componentInstance.download(firmado);
    http.expectOne(`${environment.apiUrl}/loan-contracts/ctr-1/signed-copy`)
      .flush(new Blob(['No encontrado'], { type: 'application/json' }), {
        status: 404,
        statusText: 'Not Found'
      });
    await Promise.resolve();
    http.expectOne(`${environment.apiUrl}/loan-contracts/ctr-1/pdf`)
      .flush(new Blob(['contrato'], { type: 'application/pdf' }));

    await descarga;
  });

  describe('rechazo de firma', () => {
    it('solo lo ofrece donde el servidor dijo que se puede firmar', async () => {
      await cargar([documento({ canSign: false })]);
      expect(accionDeFila('Rechazar la firma')).toBeNull();
    });

    it('exige un motivo largo antes de dejar enviarlo', async () => {
      await cargar([documento()]);
      const componente = fixture.componentInstance;
      await pulsarAccion('Rechazar la firma');

      expect(componente.rejectReasonTooShort).toBe(true);
      componente.rejectReason = 'corto';
      expect(componente.rejectReasonTooShort).toBe(true);
      // Confirmar con un motivo insuficiente no puede llegar al servidor: lo
      // rechazaría igual y el usuario vería un error en vez de una guía.
      await componente.confirmRejection();
      http.expectNone(
        (request) => request.url.includes('/reject')
      );

      componente.rejectReason = 'El cliente desistió del préstamo';
      expect(componente.rejectReasonTooShort).toBe(false);
      await componente.confirmRejection();
      const peticion = http.expectOne(
        `${environment.apiUrl}/loan-contracts/ctr-1/reject`
      );
      expect(peticion.request.body).toEqual({
        reason: 'El cliente desistió del préstamo'
      });
      peticion.flush({ id: 'ctr-1', status: 'REJECTED' });

      // Tras registrarlo se recarga: el estado cambió y la lista tiene que
      // decirlo, no quedarse enseñando el anterior.
      const recarga = http.expectOne(
        (request) => request.url === `${environment.apiUrl}/operations/documents`
      );
      recarga.flush(respuesta([documento({
        status: 'REJECTED', canSign: false,
        rejectedReason: 'El cliente desistió del préstamo'
      })]));
      await fixture.whenStable();
      expect(fixture.componentInstance.rejecting).toBeNull();
      expect(texto()).toContain('Rechazado');
    });

    it('deja escrito que el documento no se borra', async () => {
      await cargar([documento()]);
      await pulsarAccion('Rechazar la firma');
      expect(texto()).toContain('El documento no se borra');
    });

    // El formulario vive dentro de un modal que recorta por diseño. Sin región
    // desplazable, el motivo y el botón quedarían fuera de alcance.
    it('el formulario del modal se puede desplazar', async () => {
      await cargar([documento()]);
      await pulsarAccion('Rechazar la firma');
      const rejilla = (fixture.nativeElement as HTMLElement)
        .querySelector('.modal-backdrop.form-modal .form-grid');
      expect(rejilla).not.toBeNull();
      expect(rejilla!.classList.contains('panel-body')).toBe(true);
    });
  });
});
