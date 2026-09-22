/**
 * Modo de operación de la empresa.
 *
 * El producto sirve tanto a una financiera con expediente completo como a
 * quien solo quiere llevar el registro de a quién le prestó y cuánto le
 * deben. La diferencia entre ambos no es una funcionalidad distinta: son
 * las mismas políticas documentales, encendidas o apagadas.
 *
 * Esto **no** es una política nueva ni toca la base de datos. Es un atajo
 * sobre banderas que ya existen, para no tener que buscarlas una a una.
 * Cada bandera sigue pudiendo ajustarse por separado, y quien la cambie a
 * mano deja el modo en «personalizado», que es la verdad.
 *
 * Lo que ningún modo apaga: aislamiento entre empresas, permisos, auditoría
 * ni las reglas financieras. El modo simple pide menos papeles, no menos
 * control.
 */

/** Las banderas documentales que distinguen un modo de otro. */
export interface DocumentaryPolicies {
  requireClientDocument: boolean;
  requireClientEmail: boolean;
  requireClientAddress: boolean;
  requireClientApproval: boolean;
  requireLoanApproval: boolean;
  requireIdentityDocumentForDisbursement: boolean;
  requireSignedContractForDisbursement: boolean;
  requireSignedContractCopyForDisbursement: boolean;
}

export type OperatingMode = 'SIMPLE' | 'COMPLETE' | 'CUSTOM';

/** Registro llano: solo identidad mínima y teléfono; sin expediente formal. */
export const SIMPLE_MODE: DocumentaryPolicies = {
  requireClientDocument: false,
  requireClientEmail: false,
  requireClientAddress: false,
  requireClientApproval: false,
  requireLoanApproval: false,
  requireIdentityDocumentForDisbursement: false,
  requireSignedContractForDisbursement: false,
  requireSignedContractCopyForDisbursement: false
};

/**
 * Expediente completo.
 *
 * La copia firmada adjunta se queda fuera a propósito: exige escanear cada
 * contrato y muchas empresas con expediente completo no lo hacen. Quien la
 * quiera la enciende aparte.
 */
export const COMPLETE_MODE: DocumentaryPolicies = {
  requireClientDocument: true,
  requireClientEmail: false,
  requireClientAddress: true,
  requireClientApproval: true,
  requireLoanApproval: true,
  requireIdentityDocumentForDisbursement: true,
  requireSignedContractForDisbursement: true,
  requireSignedContractCopyForDisbursement: false
};

function matches(
  current: DocumentaryPolicies,
  preset: DocumentaryPolicies
): boolean {
  return (Object.keys(preset) as (keyof DocumentaryPolicies)[])
    .every((key) => current[key] === preset[key]);
}

/**
 * Qué modo describe la configuración actual.
 *
 * Cualquier combinación que no sea exactamente uno de los dos preajustes es
 * «personalizado». No se fuerza a encajar: una empresa puede querer
 * aprobación de préstamos sin contrato firmado, y eso es legítimo.
 */
export function detectMode(current: DocumentaryPolicies): OperatingMode {
  if (matches(current, SIMPLE_MODE)) return 'SIMPLE';
  if (matches(current, COMPLETE_MODE)) return 'COMPLETE';
  return 'CUSTOM';
}

export function policiesForMode(mode: OperatingMode): DocumentaryPolicies | null {
  if (mode === 'SIMPLE') return { ...SIMPLE_MODE };
  if (mode === 'COMPLETE') return { ...COMPLETE_MODE };
  // «Personalizado» no es algo que se aplique: es lo que queda al ajustar
  // una bandera suelta.
  return null;
}

export function modeLabel(mode: OperatingMode): string {
  if (mode === 'SIMPLE') return 'Registro simple';
  if (mode === 'COMPLETE') return 'Expediente completo';
  return 'Personalizado';
}

export function modeDescription(mode: OperatingMode): string {
  if (mode === 'SIMPLE') {
    return 'Anota clientes y préstamos sin aprobaciones, documento, correo ni dirección obligatorios. '
      + 'Pensado para quien trabaja solo y lleva el control desde el móvil.';
  }
  if (mode === 'COMPLETE') {
    return 'Aprobación de clientes y préstamos, identidad verificada y '
      + 'contrato firmado antes de desembolsar.';
  }
  return 'Tienes una combinación propia de exigencias. '
    + 'Puedes seguir ajustando cada una por separado.';
}
