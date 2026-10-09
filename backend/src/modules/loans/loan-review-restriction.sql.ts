/**
 * Por qué una persona no puede aprobar un préstamo, en una sola expresión SQL.
 *
 * La usan la revisión (que decide), la ficha y las bandejas (que solo lo
 * muestran), así la pantalla nunca promete una aprobación que el backend
 * rechazaría ni replica la regla en Angular.
 *
 * - `CREATOR`: creó la solicitud (`LOAN_SELF_REVIEW_FORBIDDEN`).
 * - `MATERIAL_EDITOR`: hizo un cambio material en el ciclo de aprobación
 *   vigente. El ciclo empieza en la última edición material que invalidó una
 *   aprobación completa; sin ninguna, abarca toda la vida de la solicitud.
 * - `EVIDENCE_INCOMPLETE`: falta la constancia de quién produjo alguna
 *   revisión de términos (préstamos anteriores a `loan_term_edits` cuya
 *   auditoría ya no existe). Sin constancia no se puede afirmar que no la
 *   editó: solo el propietario la revisa.
 *
 * El propietario conserva su excepción explícita. La evidencia vive en
 * `loan_term_edits` (148), de solo añadir y sin la retención de la bitácora.
 *
 * `loan` es el alias de `loans`; `user` y `owner` son parámetros SQL
 * (uuid y boolean).
 */
export function loanReviewRestrictionSql(loan: string, user: string, owner: string): string {
  const edits = `loan_term_edits edit
     WHERE edit.tenant_id = ${loan}.tenant_id AND edit.loan_id = ${loan}.id
       AND edit.terms_revision <= ${loan}.terms_revision`;
  return `CASE
    WHEN ${owner}::boolean THEN NULL
    WHEN ${loan}.created_by = ${user}::uuid THEN 'CREATOR'
    WHEN EXISTS (
      SELECT 1 FROM ${edits}
         AND edit.edited_by = ${user}::uuid AND edit.material
         AND edit.terms_revision >= COALESCE((
           SELECT max(boundary.terms_revision) FROM loan_term_edits boundary
            WHERE boundary.tenant_id = ${loan}.tenant_id AND boundary.loan_id = ${loan}.id
              AND boundary.terms_revision <= ${loan}.terms_revision AND boundary.invalidated_approval
         ), 2)
    ) THEN 'MATERIAL_EDITOR'
    WHEN (SELECT count(*) FROM ${edits}) < GREATEST(${loan}.terms_revision - 1, 0) THEN 'EVIDENCE_INCOMPLETE'
    ELSE NULL
  END`;
}

export type LoanReviewRestriction = 'CREATOR' | 'MATERIAL_EDITOR' | 'EVIDENCE_INCOMPLETE';
