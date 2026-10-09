import type { LoanReviewRestriction } from '../models/loans.models';

/**
 * Por qué no se ofrece «Aprobar crédito», en palabras de quien cobra.
 *
 * Solo traduce el motivo que decidió el backend (`reviewRestriction`); no
 * vuelve a calcular la regla. Cada motivo con su texto: no se mezclan.
 */
export function loanReviewNotice(restriction: LoanReviewRestriction | null | undefined): string {
  switch (restriction) {
    case 'CREATOR':
      return 'Requiere revisión por otro usuario: quien crea la solicitud no la aprueba.';
    case 'MATERIAL_EDITOR':
      return 'No puedes aprobar este préstamo porque modificaste sus condiciones. Puedes rechazarlo; aprobarlo le corresponde a otra persona.';
    case 'EVIDENCE_INCOMPLETE':
      return 'No consta quién modificó las condiciones de este préstamo: lo aprueba el propietario.';
    default:
      return '';
  }
}
