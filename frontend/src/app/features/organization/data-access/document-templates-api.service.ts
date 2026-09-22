import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  LoanContractTemplate,
  LoanContractTemplateVersion
} from '../../../shared/models/loan-contract-template.models';

/**
 * Plantillas de contrato: las administra Configuración. La ficha del
 * préstamo solo consulta si existe una vigente, desde su propio cliente.
 */
@Injectable({ providedIn: 'root' })
export class DocumentTemplatesApiService extends ApiClient {
  /** Plantilla vigente, o `null` cuando aún no se publicó ninguna. */
  contractTemplate() {
    return this.http.get<LoanContractTemplate | null>(`${this.base}/loan-contract-template`);
  }

  /** Versiones publicadas, de la más reciente a la más antigua. */
  contractTemplateHistory() {
    return this.http.get<LoanContractTemplateVersion[]>(`${this.base}/loan-contract-templates`);
  }

  /**
   * Publica una plantilla nueva. El backend desactiva la anterior y sube la
   * versión: las plantillas no se editan, se reemplazan, y los contratos ya
   * generados conservan la versión con la que se firmaron.
   */
  saveContractTemplate(body: { name: string; templateBody: string; reason: string }) {
    return this.http.post<LoanContractTemplate>(`${this.base}/loan-contract-templates`, body);
  }
}
