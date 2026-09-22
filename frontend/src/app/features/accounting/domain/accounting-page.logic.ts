const OPERATION_TYPE_LABELS: Readonly<Record<string, string>> = {
  VAULT_FUNDING: 'Apertura y fondeo de bóveda',
  VAULT_WITHDRAWAL: 'Retiro de bóveda',
  OFFICER_FUNDING: 'Entrega de fondos al oficial',
  CASHIER_FUNDING: 'Entrega de fondos al cajero',
  CASHIER_FUND_RETURN: 'Devolución del cajero al oficial',
  OFFICER_FUND_RETURN: 'Devolución del oficial a bóveda',
  LOAN_PAYMENT: 'Pago de préstamo',
  LOAN_DISBURSEMENT: 'Desembolso',
  CASH_INFLOW: 'Entrada de efectivo',
  CASH_OUTFLOW: 'Salida de efectivo',
  CASH_TRANSFER: 'Transferencia entre bóvedas',
  OVERAGE: 'Sobrante',
  SHORTAGE: 'Faltante',
  BANK_DEPOSIT: 'Depósito bancario',
  BANK_WITHDRAWAL: 'Retiro bancario',
  CASHIER_CLOSURE: 'Cierre de caja',
  VAULT_CLOSURE: 'Cierre de bóveda'
};

export function accountingOperationTypeLabel(type: string): string {
  return OPERATION_TYPE_LABELS[type] ?? type;
}

const ACCOUNT_TYPE_LABELS: Readonly<Record<string, string>> = {
  ASSET: 'Activo',
  LIABILITY: 'Pasivo',
  EQUITY: 'Patrimonio',
  INCOME: 'Ingreso',
  EXPENSE: 'Gasto'
};

export function accountingAccountTypeLabel(type: string): string {
  return ACCOUNT_TYPE_LABELS[type] ?? type;
}

const SOURCE_TYPE_LABELS: Readonly<Record<string, string>> = {
  cash_vault_movement: 'Movimiento de bóveda',
  cash_movement: 'Movimiento de caja',
  cash_fund_delivery: 'Entrega o devolución de fondos',
  cash_transfer: 'Transferencia de efectivo',
  cash_session_closure: 'Cierre de jornada',
  cash_officer_custody: 'Custodia del oficial',
  cash_reconciliation_difference: 'Diferencia de caja',
  payment: 'Pago',
  loan_disbursement: 'Desembolso de préstamo'
};

export function accountingSourceTypeLabel(type: string): string {
  return SOURCE_TYPE_LABELS[type] ?? type;
}

/** Operaciones posteables: las 15 que exigen mapeo de cuentas configurado. */
export const ACCOUNTING_POSTING_OPERATION_TYPES = [
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT',
  'LOAN_DISBURSEMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER',
  'OVERAGE', 'SHORTAGE', 'BANK_DEPOSIT', 'BANK_WITHDRAWAL'
] as const;

export const ACCOUNTING_ENTRY_OPERATION_TYPES = [
  ...ACCOUNTING_POSTING_OPERATION_TYPES, 'CASHIER_CLOSURE', 'VAULT_CLOSURE'
] as const;

const ACCOUNT_ROLE_LABELS: Readonly<Record<string, string>> = {
  LOAN_PRINCIPAL_RECEIVABLE: 'Cartera por cobrar (capital)',
  INTEREST_INCOME: 'Ingresos por intereses',
  LATE_FEE_INCOME: 'Ingresos por mora',
  OTHER_CHARGE_INCOME: 'Ingresos por cargos',
  PAYMENT_CASH_CONTROL: 'Medio de cobro: efectivo',
  PAYMENT_BANK_CONTROL: 'Medio de cobro: banco',
  PAYMENT_CARD_CONTROL: 'Medio de cobro: tarjeta',
  WORKOUT_CAPITALIZATION: 'Reestructuración: capitalización (contrapartida)',
  WORKOUT_PRINCIPAL_WRITEDOWN: 'Reestructuración: condonación de capital',
  PAYROLL_EXPENSE: 'Nómina: gasto de sueldos',
  PAYROLL_NET_PAYABLE: 'Nómina: neto por pagar',
  PAYROLL_DEDUCTIONS_PAYABLE: 'Nómina: retenciones por pagar',
  EMPLOYEE_ADVANCES_RECEIVABLE: 'Adelantos a empleados por cobrar'
};

export function accountingAccountRoleLabel(role: string): string {
  return ACCOUNT_ROLE_LABELS[role] ?? role;
}
