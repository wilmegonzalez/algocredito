/**
 * Qué ve cada quien de un empleado.
 *
 * El expediente de personal y el sueldo son dos cosas distintas. Quien
 * administra altas, contratos y documentos no tiene por qué saber cuánto
 * gana cada uno, y en una empresa pequeña esa diferencia importa más, no
 * menos: la persona de recursos humanos suele sentarse al lado.
 *
 * **Se omite, no se oculta.** Enmascarar en la pantalla dejaría el importe
 * viajando en la respuesta, a un clic de las herramientas del navegador. Sin
 * `employees.salary.view` los campos no salen del servidor.
 */

/** Campos que solo salen con `employees.salary.view`. */
export const SALARY_FIELDS = [
  'baseSalary',
  'currency',
  'payFrequency',
  'bankName',
  'bankAccountType',
  'bankAccountNumber'
] as const;

export type SalaryField = (typeof SALARY_FIELDS)[number];

/**
 * Devuelve la fila sin los campos salariales cuando no corresponde verlos.
 *
 * `payFrequency` entra en la lista aunque no sea un importe: junto con el
 * cargo revela el orden de magnitud del sueldo, y quien no puede ver el
 * número tampoco necesita esa pista.
 */
export function withSalaryVisibility<T extends Record<string, unknown>>(
  row: T,
  canSeeSalary: boolean
): Partial<T> & { salaryHidden?: true } {
  if (canSeeSalary) return row;
  const visible: Record<string, unknown> = { ...row };
  for (const field of SALARY_FIELDS) delete visible[field];
  /*
   * Se avisa de que falta algo. Sin la marca, la pantalla no distingue «no
   * tiene sueldo registrado» de «no puedes verlo», y acabaría enseñando
   * cero pesos, que es peor que no enseñar nada.
   */
  return { ...(visible as Partial<T>), salaryHidden: true };
}

/** La misma decisión, aplicada a una lista. */
export function listWithSalaryVisibility<T extends Record<string, unknown>>(
  rows: T[],
  canSeeSalary: boolean
): Array<Partial<T> & { salaryHidden?: true }> {
  return rows.map((row) => withSalaryVisibility(row, canSeeSalary));
}
