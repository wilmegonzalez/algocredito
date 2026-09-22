import {
  canShareFile,
  daysUntilSignatureDue,
  documentFileName,
  documentOwnerLabel,
  documentSizeLabel,
  signatureTone
} from './document-center.logic';
import type { DocumentCenterItem } from '../models/document-center.models';

function documento(parcial: Partial<DocumentCenterItem> = {}): DocumentCenterItem {
  return {
    id: 'doc-1',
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
    byteSize: 2048,
    integritySha256: 'a'.repeat(64),
    createdByName: 'Wilme',
    contentUrl: '/api/loan-contracts/doc-1/pdf',
    canSign: true,
    signatureDueOn: null,
    rejectedReason: null,
    rejectedAt: null,
    rejectedByName: null,
    ...parcial
  };
}

describe('centro de documentos', () => {
  it('identifica al titular con cliente y préstamo a la vez', () => {
    expect(documentOwnerLabel(documento()))
      .toBe('María Peña · Préstamo PRE-25');
  });

  it('nombra al empleado cuando el documento es suyo', () => {
    expect(documentOwnerLabel(documento({
      kind: 'PAYSLIP', clientName: null, loanNumber: null,
      employeeName: 'Carlos Núñez'
    }))).toBe('Carlos Núñez');
  });

  // Una fila sin titular es rara pero existe; decirlo es mejor que una celda
  // vacía, que se lee como un fallo de carga.
  it('no deja la columna del titular en blanco', () => {
    expect(documentOwnerLabel(documento({
      clientName: null, loanNumber: null, employeeName: null
    }))).toBe('Sin titular asociado');
  });

  it('muestra el tamaño en las mismas unidades que el sistema operativo', () => {
    expect(documentSizeLabel(2048)).toBe('2.0 KB');
    expect(documentSizeLabel(512)).toBe('512 B');
    expect(documentSizeLabel(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(documentSizeLabel(null)).toBe('—');
    expect(documentSizeLabel(0)).toBe('—');
  });

  it('antepone el titular al nombre del archivo descargado', () => {
    expect(documentFileName(documento())).toBe('Maria Pena - CTR-0001.pdf');
  });

  // Los nombres vienen de archivos subidos por gente: pueden traer barras,
  // dos puntos o acentos que ningún sistema de archivos acepta igual.
  it('limpia lo que un sistema de archivos no admite', () => {
    const nombre = documentFileName(documento({
      clientName: 'Ana/José: Núñez',
      originalName: 'cédula*frente.jpg'
    }));
    expect(nombre).toBe('Ana Jose Nunez - cedula frente.jpg');
    expect(nombre).not.toMatch(/[/:*]/);
  });

  it('conserva la extensión aunque el nombre quede vacío al limpiarlo', () => {
    expect(documentFileName(documento({
      clientName: null, employeeName: null, originalName: '中文.pdf'
    }))).toBe('documento.pdf');
  });

  it('cuenta los días que faltan para el plazo de firma', () => {
    expect(daysUntilSignatureDue(
      documento({ signatureDueOn: '2026-08-30' }), '2026-08-26'
    )).toBe(4);
  });

  // El plazo solo importa mientras se espera la firma. En un documento ya
  // firmado o rechazado avisar de un vencimiento sería ruido y confusión.
  it('ignora el plazo si el documento ya no espera firma', () => {
    expect(daysUntilSignatureDue(
      documento({ status: 'SIGNED', signatureDueOn: '2026-08-30' }), '2026-08-26'
    )).toBeNull();
    expect(daysUntilSignatureDue(documento(), '2026-08-26')).toBeNull();
  });

  it('distingue los cuatro estados por tono', () => {
    expect(signatureTone('SIGNED')).toBe('success');
    expect(signatureTone('PENDING_SIGNATURE')).toBe('warning');
    expect(signatureTone('REJECTED')).toBe('danger');
    expect(signatureTone('EXPIRED')).toBe('danger');
    expect(signatureTone('NOT_APPLICABLE')).toBe('neutral');
  });

  describe('compartir', () => {
    const archivo = new File(['x'], 'a.pdf', { type: 'application/pdf' });

    it('no comparte donde el navegador no lo admite', () => {
      expect(canShareFile(undefined, archivo)).toBe(false);
      expect(canShareFile({ share: undefined } as never, archivo)).toBe(false);
    });

    it('comparte cuando el navegador acepta el archivo', () => {
      expect(canShareFile(
        { share: async () => undefined, canShare: () => true } as never,
        archivo
      )).toBe(true);
    });

    // Safari lanza en canShare con ciertos tipos en vez de devolver false.
    // Dejar escapar esa excepción rompería el botón entero.
    it('trata una excepción del navegador como que no se puede', () => {
      expect(canShareFile(
        {
          share: async () => undefined,
          canShare: () => { throw new TypeError('no'); }
        } as never,
        archivo
      )).toBe(false);
    });
  });
});
