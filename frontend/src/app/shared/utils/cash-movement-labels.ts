/** Nombres de los tipos de movimiento de Caja, compartidos por Caja y la supervisión de funciones. */
export const CASH_MOVEMENT_LABELS: Readonly<Record<string, string>> = {
  ADDITIONAL_FUND: 'Fondo adicional',
  WITHDRAWAL: 'Retiro',
  AUTHORIZED_EXPENSE: 'Gasto autorizado',
  DEPOSIT: 'Depósito',
  FORMAL_ADJUSTMENT: 'Ajuste formal',
  CUSTOMER_ACCOUNT_DEPOSIT: 'Depósito a cuenta de cliente',
  CUSTOMER_ACCOUNT_WITHDRAWAL: 'Retiro de cuenta de cliente',
  OTHER: 'Otro'
};
