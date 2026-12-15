import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { AuditPage } from './audit.page';
import { SecurityApiService } from '../data-access/security-api.service';
import { SessionService } from '../../../core/session.service';
import type { AuditLog, AuditResponse } from '../models/security.models';

/*
 * La auditoría servía una sola lista para necesidades distintas, en mitad
 * inglés, con identificadores internos en la columna donde debería leerse el
 * hecho. Lo que se comprueba aquí es que eso no vuelva.
 */

function evento(patch: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 'evento-1',
    action: 'LOAN_STATUS_CHANGED',
    entityType: 'loan',
    entityId: '3c54200e-c3d5-4b0d-8d04-ae96bda21bfe',
    metadata: {
      previousStatus: 'PENDING_APPROVAL',
      newStatus: 'APPROVED',
      reason: 'Documentación completa',
      requestId: '4c139022-bdb3-4c1e-bf71-6cdc18d14253',
      clientType: 'WEB'
    },
    requestId: '4c139022-bdb3-4c1e-bf71-6cdc18d14253',
    ipAddress: '127.0.0.1',
    userAgent: 'Mozilla/5.0 (Macintosh) Version/26.6 Safari/605.1.15',
    createdAt: '2026-09-04T18:22:00.000Z',
    actorId: 'usuario-1',
    actorName: 'Wilme González',
    actorEmail: 'wilme@example.com',
    result: 'SUCCESS',
    branchName: 'Sucursal principal',
    section: 'INTERNAL',
    subject: {
      reference: 'PRE-2026-2D84CDD090', holder: 'Cliente Moroso a6d460'
    },
    ...patch
  };
}

let permisos: string[] = ['audit.view', 'audit.security.view', 'audit.system.view'];
let ultimaPeticion: Record<string, unknown> = {};

function respuesta(items: AuditLog[]): AuditResponse {
  return {
    items,
    retentionMonths: 24,
    pagination: { page: 1, limit: 25, total: items.length, totalPages: 1 },
    summary: {
      total: 430, last24Hours: 223, accessEvents: 27, securityEvents: 3,
      internalEvents: 40, securitySectionEvents: 22, adminEvents: 4,
      systemEvents: 364
    },
    options: {
      actions: ['LOAN_STATUS_CHANGED'],
      entityTypes: ['loan'],
      results: ['SUCCESS', 'DENIED'],
      actors: [{ id: 'usuario-1', name: 'Wilme González', email: 'w@example.com' }],
      branches: [{ id: '54634b7c-2d11-4347-867f-8d21cbd7c9df', name: 'Sucursal principal' }]
    },
    sections: ['INTERNAL', 'SECURITY', 'ADMIN', 'SYSTEM'],
    actor: null
  };
}

async function montar(items: AuditLog[] = [evento()]) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [AuditPage],
    providers: [
      provideRouter([]),
      {
        provide: SecurityApiService,
        useValue: {
          auditLogs: (filtros: Record<string, unknown>) => {
            ultimaPeticion = filtros;
            return of(respuesta(items));
          },
          userAuditLogs: () => of(respuesta(items))
        }
      },
      {
        provide: SessionService,
        useValue: {
          session: () => ({ role: 'OWNER', isTenantOwner: true }),
          hasPermission: (permiso: string) => permisos.includes(permiso)
        }
      }
    ]
  });
  const fixture = TestBed.createComponent(AuditPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture;
}

function texto(fixture: ComponentFixture<AuditPage>): string {
  return ((fixture.nativeElement as HTMLElement).textContent ?? '')
    .replace(/\s+/g, ' ');
}

describe('auditoría', () => {
  beforeEach(() => {
    permisos = ['audit.view', 'audit.security.view', 'audit.system.view'];
  });

  it('ofrece las cuatro revisiones y abre la interna', async () => {
    const fixture = await montar();
    const pestanas = (fixture.nativeElement as HTMLElement)
      .querySelectorAll('.audit-sections button');
    expect([...pestanas].map((b) => b.querySelector('strong')?.textContent))
      .toEqual([
        'Auditoría interna', 'Seguridad', 'Administración',
        'Actividad del sistema'
      ]);
    expect(fixture.componentInstance.filters.section).toBe('INTERNAL');
    expect(ultimaPeticion['section']).toBe('INTERNAL');
  });

  /*
   * Un auditor financiero no ve la pestaña de seguridad, y tampoco la pide:
   * la consulta sale acotada a lo suyo. El permiso lo vuelve a comprobar el
   * servidor, pero pedir lo que no toca ni siquiera se intenta.
   */
  it('sin permiso de seguridad esas revisiones no existen', async () => {
    permisos = ['audit.view'];
    const fixture = await montar();
    const pestanas = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('.audit-sections button')]
      .map((b) => b.querySelector('strong')?.textContent);
    expect(pestanas).toEqual(['Auditoría interna', 'Administración']);
    expect(texto(fixture)).not.toContain('Seguridad');
  });

  it('cuenta cada revisión con la cifra de su sección', async () => {
    const fixture = await montar();
    const cifras = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('.section-count')].map((n) => n.textContent?.trim());
    expect(cifras).toEqual(['40', '22', '4', '364']);
  });

  it('cambiar de revisión limpia los filtros de la anterior', async () => {
    const fixture = await montar();
    fixture.componentInstance.filters.action = 'LOAN_STATUS_CHANGED';
    fixture.componentInstance.selectSection('SECURITY');
    expect(fixture.componentInstance.filters.action)
      .toBe('', 'una acción de otra sección deja la lista vacía sin explicar por qué');
    expect(ultimaPeticion['section']).toBe('SECURITY');
  });

  /*
   * El caso del enunciado: en vez de UPDATE_LOAN_STATUS y un UUID, una frase.
   */
  it('cuenta el evento en español y con nombres, no con códigos', async () => {
    const fixture = await montar();
    const resumen = fixture.componentInstance.eventSummary(evento());
    expect(resumen).toContain('Wilme González');
    expect(resumen).toContain('Estado del préstamo modificado');
    expect(resumen).toContain('de “Pendiente de aprobación” a “Aprobado”');
    expect(resumen).toContain('Sucursal principal');
    expect(resumen).toContain('Motivo: Documentación completa');
    expect(resumen).not.toContain('LOAN_STATUS_CHANGED');
  });

  it('la vista principal no enseña identificadores ni códigos internos', async () => {
    const fixture = await montar();
    const contenido = texto(fixture);
    expect(contenido).not.toContain('LOAN_STATUS_CHANGED');
    expect(contenido).not.toContain('3c54200e');
    expect(contenido).not.toContain('4c139022');
    // Y sí lo que se entiende.
    expect(contenido).toContain('Estado del préstamo modificado');
  });

  /*
   * Nada se borra del registro: lo técnico se aparta a un nivel avanzado.
   */
  it('el detalle separa el cambio de la tubería técnica', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    // Se pulsa el botón, como haría quien mira: así se redibuja de verdad.
    element.querySelector<HTMLButtonElement>('button.expand')!.click();
    fixture.detectChanges();

    const cambio = element.querySelector('.change-pair')?.textContent ?? '';
    expect(cambio.replace(/\s+/g, ' ')).toContain('Pendiente de aprobación');
    expect(cambio.replace(/\s+/g, ' ')).toContain('Aprobado');

    // `requestId` y `clientType` son tubería: no son «información del cambio».
    const negocio = fixture.componentInstance.metadataEntries(evento())
      .map(([clave]) => clave);
    expect(negocio).not.toContain('requestId');
    expect(negocio).not.toContain('clientType');
    // Pero siguen estando, en el detalle técnico.
    const tecnico = fixture.componentInstance.technicalEntries(evento())
      .map(([clave]) => clave);
    expect(tecnico).toContain('requestId');
    expect(tecnico).toContain('clientType');
    expect(element.querySelector('.technical')?.textContent)
      .toContain('LOAN_STATUS_CHANGED');
  });

  /*
   * «Préstamo desembolsado sobre préstamo» no dice cuál, que es lo primero
   * que se pregunta al auditar un desembolso.
   */
  it('dice sobre qué préstamo fue, no solo que fue un préstamo', async () => {
    const fixture = await montar();
    expect(texto(fixture)).toContain('PRE-2026-2D84CDD090');
    expect(texto(fixture)).toContain('Cliente Moroso a6d460');
    expect(texto(fixture)).not.toContain('Cambio sobre préstamo');
    expect(fixture.componentInstance.eventSummary(evento()))
      .toContain('PRE-2026-2D84CDD090 (Cliente Moroso a6d460)');
  });

  it('sin referencia resuelta no inventa una', async () => {
    const fixture = await montar();
    const sinSujeto = evento({ subject: null, action: 'LOAN_CREATED' });
    expect(fixture.componentInstance.actionDescription(sinSujeto))
      .toBe('Cambio sobre préstamo');
  });

  /*
   * `principal: 100000` no es cien mil: son cien mil pesos, y leerlo sin
   * moneda invita a confundirlo con las cuotas de al lado.
   */
  it('los importes, tasas y fechas se leen con sus unidades', async () => {
    const fixture = await montar();
    const componente = fixture.componentInstance;
    expect(componente.metadataValue(100000, 'principal')).toContain('100,000.00');
    expect(componente.metadataValue(150000, 'amountMinor')).toContain('1,500.00');
    expect(componente.metadataValue(24, 'annualInterestRate')).toBe('24%');
    expect(componente.metadataValue('2026-09-03', 'operationalDate'))
      .toContain('sept');
    expect(componente.metadataValue('DOP', 'currency')).toBe('DOP');
  });

  /*
   * El importe de un evento se lee en la moneda de su hecho. Un préstamo en
   * dólares de una empresa en pesos aparecía como «RD$ 1,000.00».
   */
  it('los importes de un evento usan su propia moneda, no la de la empresa', async () => {
    const enDolares = evento({
      id: 'evento-usd', action: 'PAYMENT_VOIDED', entityType: 'payment',
      metadata: { currency: 'USD', amount: 150, currentBalance: 1000, reason: 'Cobro duplicado' }
    });
    const fixture = await montar([enDolares]);
    const componente = fixture.componentInstance;
    const valores = componente.metadataEntries(enDolares)
      .map(([clave, valor]) => componente.metadataValue(valor, clave, componente.eventCurrency(enDolares)));
    expect(valores.join(' | ')).toContain('1,000.00');
    expect(valores.join(' | ')).not.toContain('RD$');
    expect(componente.eventCurrency(enDolares)).toBe('USD');
    // Sin moneda en el evento (historia anterior) se conserva la de la empresa.
    expect(componente.eventCurrency(evento())).toBe('DOP');
  });

  /*
   * Los identificadores internos no son «información del cambio»: ocupaban el
   * mismo sitio y el mismo peso que el capital del préstamo.
   */
  it('los identificadores bajan solos al detalle técnico', async () => {
    const fixture = await montar();
    const conUuid = evento({
      metadata: {
        principal: 100000,
        originBranchId: '54634b7c-2d11-4347-867f-8d21cbd7c9df',
        policyHash: 'adc8146282c5f66c7857f1f3c6521b4bf5b587680e8659dca1f408654a9e202a'
      }
    });
    const negocio = fixture.componentInstance.metadataEntries(conUuid)
      .map(([clave]) => clave);
    expect(negocio).toEqual(['principal']);
    const tecnico = fixture.componentInstance.technicalEntries(conUuid)
      .map(([clave]) => clave);
    expect(tecnico).toContain('originBranchId');
    expect(tecnico).toContain('policyHash');
  });

  it('un identificador de sucursal conocido se enseña por su nombre', async () => {
    const fixture = await montar();
    expect(fixture.componentInstance.metadataValue(
      '54634b7c-2d11-4347-867f-8d21cbd7c9df', 'originBranchId'
    )).toBe('Sucursal principal');
  });

  /*
   * Un evento de creación no tiene «antes». «No disponible» junto a una flecha
   * sugiere que el dato se perdió, cuando lo que pasa es que no existía.
   */
  it('la creación se enseña como estado inicial, no como dato perdido', async () => {
    const fixture = await montar([evento({
      metadata: { newStatus: 'APPROVED_PENDING_DOCUMENTS' }
    })]);
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('button.expand')!.click();
    fixture.detectChanges();
    const par = (fixture.nativeElement as HTMLElement)
      .querySelector('.change-pair')?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(par).toContain('ESTADO INICIAL');
    expect(par).not.toContain('No disponible');
  });

  it('el estado y el resultado se leen en español', async () => {
    const fixture = await montar([evento({ result: 'DENIED' })]);
    expect(texto(fixture)).toContain('DENEGADO');
    expect(fixture.componentInstance.actionLabel('ACCOUNTING_ENTRY_POSTED'))
      .toBe('Asiento contable registrado');
    expect(fixture.componentInstance.actionLabel('DPOP_PROOF_REJECTED'))
      .toBe('Prueba de sesión rechazada');
    expect(fixture.componentInstance.entityLabel('billing_card_registration'))
      .toBe('Registro de tarjeta');
  });

  it('se puede filtrar por sucursal', async () => {
    const fixture = await montar();
    const opciones = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('select[name="branchId"] option')]
      .map((o) => o.textContent?.trim());
    expect(opciones).toEqual(['Todas', 'Sucursal principal']);
  });
});


describe('nombre persistente de búsqueda de auditoría',()=>{
 it('asocia la etiqueta sin cambiar el modelo search',async()=>{
  permisos=['audit.view'];const fixture=await montar([]);const input=fixture.nativeElement.querySelector('input[name=search]') as HTMLInputElement;
  expect(input.id).toBe('audit-search-query');expect(Array.from(input.labels??[]).map(l=>l.textContent).join('')).toContain('Buscar acción, usuario o identificador');
  input.value='consulta';input.dispatchEvent(new Event('input',{bubbles:true}));await fixture.whenStable();expect(fixture.componentInstance.filters.search).toBe('consulta');
 });
});
