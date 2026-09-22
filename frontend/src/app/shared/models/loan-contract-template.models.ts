/**
 * Plantilla de contrato de préstamo, tal como la devuelve el servidor.
 *
 * La administra Configuración (plantillas de documentos) y la consulta la
 * ficha del préstamo para saber si se puede generar un contrato: contrato
 * neutral entre las dos features.
 */
export interface LoanContractTemplate {
  id: string;
  name: string;
  version: number;
  templateBody: string;
  createdAt: string;
}

/** Una versión publicada de la plantilla, vigente o retirada. */
export interface LoanContractTemplateVersion extends LoanContractTemplate {
  isActive: boolean;
  deactivatedAt: string | null;
}
