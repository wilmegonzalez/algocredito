/**
 * Quien crea una solicitud no la revisa, salvo el propietario.
 *
 * Es el reflejo de la regla del backend para clientes (`canReviewClient`),
 * préstamos (`LOAN_SELF_REVIEW_FORBIDDEN`) y workouts (`SELF_REVIEW`): solo
 * sirve para no ofrecer acciones que el servidor rechazaría. No autoriza; el
 * backend sigue rechazando el intento directo.
 */
export function selfReviewBlocked(
  requesterId: string | null | undefined,
  reviewer: { isTenantOwner?: boolean; userId?: string | null }
): boolean {
  if (!requesterId || !reviewer.userId) return false;
  return reviewer.isTenantOwner !== true && requesterId === reviewer.userId;
}

/** Texto común cuando la revisión corresponde a otra persona. */
export const AWAITING_OTHER_REVIEWER = 'Requiere revisión por otro usuario.';
