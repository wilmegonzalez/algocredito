import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  DocumentCenterFilters,
  DocumentCenterItem,
  DocumentCenterResponse
} from '../models/document-center.models';

@Injectable({ providedIn: 'root' })
export class DocumentsApiService extends ApiClient {
  list(filters: DocumentCenterFilters) {
    const params = this.optionalParams({
      q: filters.q,
      kind: filters.kind,
      status: filters.status,
      page: filters.page,
      limit: filters.limit
    });
    return this.http.get<DocumentCenterResponse>(
      `${this.base}/operations/documents`,
      { params }
    );
  }

  /**
   * El contenido se pide siempre a la ruta que devolvió el backend. La
   * pantalla nunca compone rutas de almacenamiento ni conoce dónde vive el
   * archivo: el permiso y el aislamiento por empresa se comprueban del otro
   * lado, en cada descarga.
   */
  content(item: DocumentCenterItem) {
    return this.http.get(this.resolve(item.contentUrl), { responseType: 'blob' });
  }

  /**
   * Solo para una copia firmada que ya no está disponible en el almacén. El
   * contrato original sigue pasando por su validación de integridad backend.
   */
  originalContractContent(item: DocumentCenterItem) {
    const originalUrl = item.contentUrl.replace(/\/signed-copy$/, '/pdf');
    return this.http.get(this.resolve(originalUrl), { responseType: 'blob' });
  }

  signContract(contractId: string, body: {
    signedByName: string; method: string; reason: string;
  }) {
    return this.http.post<{ id: string; status: string }>(
      `${this.base}/loan-contracts/${contractId}/sign`,
      body
    );
  }

  rejectContract(contractId: string, reason: string) {
    return this.http.post<{ id: string; status: string }>(
      `${this.base}/loan-contracts/${contractId}/reject`,
      { reason }
    );
  }

  setSignatureDue(contractId: string, signatureDueOn: string | null, reason: string) {
    return this.http.put<{ id: string; signatureDueOn: string | null }>(
      `${this.base}/loan-contracts/${contractId}/signature-due`,
      { signatureDueOn, reason }
    );
  }

  /**
   * El backend devuelve rutas absolutas de API (`/api/...`). En despliegues
   * donde la API no cuelga de la raíz, `base` ya trae el prefijo correcto, así
   * que se cambia una por otra en vez de concatenar.
   */
  private resolve(contentUrl: string): string {
    return contentUrl.startsWith('/api/')
      ? `${this.base}${contentUrl.slice('/api'.length)}`
      : contentUrl;
  }
}
