/**
 * Los estados en los que un préstamo sigue vivo.
 *
 * «Vivo» significa que el dinero está fuera y la deuda se puede reclamar:
 * desembolsado, activo o en mora. Un préstamo pagado, rechazado, anulado o
 * sustituido por una reestructuración no admite gestión de cobro, y sus
 * cuotas —que siguen existiendo en la tabla— no deben contarse.
 *
 * Estaba escrito literalmente en doce archivos del backend, dos del cliente
 * web y dos de la aplicación móvil. Mientras coincidan no pasa nada; el
 * problema aparece el día que la lista cambie, porque hay dieciséis sitios
 * que actualizar y ninguno avisa si se olvida uno. La longitud mínima de los
 * motivos demostró exactamente esa forma de fallar: la base de datos bajó a
 * tres y las pantallas siguieron pidiendo cinco durante semanas.
 */
export const LIVE_LOAN_STATUSES = [
  'DISBURSED',
  'ACTIVE',
  'DEFAULTED'
] as const;

export type LiveLoanStatus = (typeof LIVE_LOAN_STATUSES)[number];

/** Si el préstamo admite cobro y gestión. */
export function isLiveLoanStatus(status: string): status is LiveLoanStatus {
  return (LIVE_LOAN_STATUSES as readonly string[]).includes(status);
}

/**
 * La misma lista, lista para incrustar en SQL.
 *
 * Se construye desde la constante para que no pueda separarse de ella. No
 * admite entrada de usuario: son literales del propio código.
 *
 * Compárala contra la columna tal cual —`loan.status IN (...)`—, nunca
 * contra `loan.status::text`. `status` es un enum y el cast le esconde al
 * planificador sus estadísticas: pasa a estimar a ciegas. En el contador de
 * cuotas vencidas calculaba 271 préstamos vivos donde hay 22 509, y con esa
 * cifra elegía un bucle anidado que recorría 131 031 cuotas de una en una.
 * Sin el cast estima 6 770, elige un hash join y ese contador baja de 70 ms
 * a 24 ms.
 *
 * Comparar el enum con literales es correcto: PostgreSQL los convierte al
 * tipo del enum. Si la lista incluyera un estado inexistente, fallaría en
 * voz alta en vez de contar cero en silencio.
 */
export const LIVE_LOAN_STATUSES_SQL = LIVE_LOAN_STATUSES
  .map((status) => `'${status}'`)
  .join(', ');

/**
 * Todos los estados por los que pasa un préstamo, en orden de ciclo de vida.
 *
 * Es el vocabulario completo; los conjuntos de abajo son recortes suyos con
 * un significado de negocio concreto. Tenerlos juntos evita que alguien
 * invente un cuarto recorte sin darse cuenta de que ya existía.
 */
export const ALL_LOAN_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED_PENDING_DOCUMENTS',
  'READY_FOR_DISBURSEMENT',
  'DISBURSED',
  'ACTIVE',
  'PAID',
  'DEFAULTED',
  'REJECTED',
  'CANCELED'
] as const;

export type LoanStatus = (typeof ALL_LOAN_STATUSES)[number];

/**
 * Préstamos que siguen su curso: aún no se han cerrado ni se han descartado.
 *
 * Incluye los que todavía no tienen el dinero fuera, así que **no** sirve
 * para cobranza; sirve para saber si un Oficial de negocios todavía tiene
 * trabajo asignado y no se le puede retirar la función.
 */
export const OPEN_LOAN_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED_PENDING_DOCUMENTS',
  'READY_FOR_DISBURSEMENT',
  ...LIVE_LOAN_STATUSES
] as const;

/**
 * Préstamos cuyo dinero llegó a salir alguna vez, pagados incluidos.
 *
 * Es el universo del que se calcula la tasa ponderada de cartera: un
 * préstamo pagado formó cartera mientras existió y cuenta en el histórico,
 * aunque ya no admita cobro.
 */
export const DISBURSED_LOAN_STATUSES = [
  ...LIVE_LOAN_STATUSES,
  'PAID'
] as const;

/** Cualquiera de las listas de arriba, lista para incrustar en SQL. */
export function statusListSql(statuses: readonly string[]): string {
  return statuses.map((status) => `'${status}'`).join(', ');
}
