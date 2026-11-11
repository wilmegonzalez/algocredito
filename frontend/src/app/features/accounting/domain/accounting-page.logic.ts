import type { AccountingAccount, AccountingAccountType } from '../models/accounting.models';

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
  VAULT_CLOSURE: 'Cierre de bóveda',
  LOAN_PAYMENT_BANK: 'Pago de préstamo (banco)',
  LOAN_PAYMENT_CARD: 'Pago de préstamo (tarjeta)',
  LOAN_DISBURSEMENT_CASH: 'Desembolso en efectivo',
  LOAN_WORKOUT: 'Reestructuración o refinanciamiento',
  LOAN_BRANCH_TRANSFER: 'Traslado de préstamo entre sucursales',
  PAYROLL_ACCRUAL: 'Devengo de nómina',
  MANUAL_JOURNAL: 'Asiento manual',
  OPENING_BALANCE: 'Saldo de apertura',
  LOAN_INTEREST_ACCRUAL: 'Devengo de interés',
  LOAN_LATE_FEE_ACCRUAL: 'Devengo de mora',
  LOAN_FEE_RECOGNITION: 'Reconocimiento de cargos',
  LOAN_FEE_AMORTIZATION: 'Amortización de comisiones diferidas',
  LOAN_CAPITALIZATION_REALIZATION: 'Realización de lo capitalizado',
  LOAN_CREDIT_LOSS_PROVISION: 'Provisión para pérdidas de crédito',
  LOAN_CHARGE_OFF: 'Castigo de préstamo',
  OPERATIONAL_EXPENSE: 'Gasto operativo',
  OPERATIONAL_EXPENSE_PAYMENT: 'Pago de cuenta por pagar',
  PAYROLL_PAYMENT: 'Pago de nómina',
  CUSTOMER_ACCOUNT_DEPOSIT: 'Depósito a cuenta de cliente',
  CUSTOMER_ACCOUNT_WITHDRAWAL: 'Retiro de cuenta de cliente',
  CUSTOMER_ACCOUNT_TRANSFER: 'Transferencia entre cuentas de clientes',
  ACCOUNT_INTEREST_ACCRUAL: 'Devengo de intereses de ahorro',
  ACCOUNT_INTEREST_CREDIT: 'Acreditación de intereses de ahorro',
  ACCOUNT_FEE_CHARGE: 'Comisión de mantenimiento de cuentas'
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
  loan_disbursement: 'Desembolso de préstamo',
  loan_workout: 'Reestructuración',
  loan_branch_transfer: 'Traslado de préstamo',
  payroll_period: 'Nómina',
  accounting_manual_entry: 'Asiento manual',
  loan_accounting_adjustment: 'Ajuste de cartera',
  loan_charge_off: 'Castigo',
  operational_expense: 'Gasto operativo',
  operational_expense_payment: 'Pago de gasto',
  payroll_payment: 'Pago de nómina'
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
  ...ACCOUNTING_POSTING_OPERATION_TYPES, 'CASHIER_CLOSURE', 'VAULT_CLOSURE',
  'OPERATIONAL_EXPENSE', 'OPERATIONAL_EXPENSE_PAYMENT', 'PAYROLL_PAYMENT'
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
  EMPLOYEE_ADVANCES_RECEIVABLE: 'Adelantos a empleados por cobrar',
  INTEREST_RECEIVABLE: 'Intereses por cobrar',
  LATE_FEE_RECEIVABLE: 'Mora por cobrar',
  LOAN_FEE_RECEIVABLE: 'Cargos y comisiones por cobrar',
  LOAN_FEE_INCOME: 'Ingresos por comisiones',
  LOAN_FEE_DEFERRED_INCOME: 'Comisiones diferidas (interés efectivo)',
  LOAN_FEE_PASS_THROUGH_PAYABLE: 'Cobros por cuenta de terceros',
  LOAN_FEE_TAX_PAYABLE: 'Impuestos cobrados por pagar',
  LOAN_FEE_COST_RECOVERY: 'Recuperación de gastos (legales y otros)',
  CREDIT_LOSS_EXPENSE: 'Gasto por provisión de crédito',
  CREDIT_LOSS_ALLOWANCE: 'Provisión para pérdidas de crédito',
  CHARGE_OFF_LOSS_EXPENSE: 'Pérdida por castigo (sin provisión)',
  CHARGED_OFF_RECOVERY_INCOME: 'Recuperación de créditos castigados',
  CUSTOMER_DEPOSITS_LIABILITY: 'Depósitos de clientes (pasivo)',
  CUSTOMER_SAVINGS_INTEREST_EXPENSE: 'Gasto por intereses de ahorro',
  CUSTOMER_SAVINGS_INTEREST_PAYABLE: 'Intereses de ahorro por pagar',
  CUSTOMER_ACCOUNT_FEE_INCOME: 'Ingreso por comisiones de cuentas',
  VAULT_CASH_CONTROL: 'Caja: bóveda',
  CASHIER_CASH_CONTROL: 'Caja: gavetas',
  OFFICER_CASH_CONTROL: 'Caja: oficiales',
  CASH_IN_TRANSIT_CONTROL: 'Caja: efectivo en tránsito',
  LEGACY_CASH_OPENING: 'Caja: efectivo histórico'
};

export function accountingAccountRoleLabel(role: string): string {
  return ACCOUNT_ROLE_LABELS[role] ?? role;
}

// --- Plan de cuentas (138) ----------------------------------------------------

const CLASS_NUMBER: Readonly<Record<string, string>> = {
  ASSET: '1', LIABILITY: '2', EQUITY: '3', INCOME: '4', EXPENSE: '5'
};

const CLASS_LABELS: Readonly<Record<string, string>> = {
  ASSET: 'Activo', LIABILITY: 'Pasivo', EQUITY: 'Patrimonio', INCOME: 'Ingresos', EXPENSE: 'Gastos'
};

/** «1 · Activo»: la clase con su número. */
export function accountingClassLabel(type: string): string {
  return CLASS_NUMBER[type] ? `${CLASS_NUMBER[type]} · ${CLASS_LABELS[type]}` : type;
}

const NATURAL_SIDE: Readonly<Record<string, 'DEBIT' | 'CREDIT'>> = {
  ASSET: 'DEBIT', EXPENSE: 'DEBIT', LIABILITY: 'CREDIT', EQUITY: 'CREDIT', INCOME: 'CREDIT'
};

export function accountingNaturalSide(type: AccountingAccountType | string): 'DEBIT' | 'CREDIT' {
  return NATURAL_SIDE[type] ?? 'DEBIT';
}

export function accountingNormalSideLabel(side: string): string {
  return side === 'CREDIT' ? 'Acreedora' : 'Deudora';
}

/** Contracuenta: naturaleza contraria a la de su clase (provisión, depreciación). */
export function isContraAccount(account: AccountingAccount): boolean {
  const side = account.normalSide ?? account.normalBalance;
  return side !== accountingNaturalSide(account.accountClass ?? account.accountType);
}

export function isPostableAccount(account: AccountingAccount): boolean {
  return account.isPostable ?? account.allowsPosting ?? true;
}

export interface AccountTreeRow {
  account: AccountingAccount;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

/**
 * Filas visibles del árbol, en orden de código y con su profundidad. Solo
 * presenta lo que devuelve el backend (padre, nivel, código): no decide nada
 * contable. Una cuenta cuyo padre no llegó se muestra como raíz para no
 * esconderla. `collapsed` son los id plegados; `query` filtra por código o
 * nombre y muestra los ancestros de cada coincidencia.
 */
export function buildAccountTree(
  accounts: readonly AccountingAccount[],
  collapsed: ReadonlySet<string> = new Set(),
  query = ''
): AccountTreeRow[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const children = new Map<string | null, AccountingAccount[]>();
  for (const account of accounts) {
    const parent = account.parentId && byId.has(account.parentId) ? account.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(account);
    children.set(parent, list);
  }
  for (const list of children.values()) {
    list.sort((left, right) => left.code.localeCompare(right.code, 'es', { numeric: false }));
  }

  const needle = query.trim().toLocaleLowerCase('es');
  let visible: Set<string> | null = null;
  if (needle) {
    visible = new Set<string>();
    for (const account of accounts) {
      if (account.code.toLocaleLowerCase('es').includes(needle)
          || account.name.toLocaleLowerCase('es').includes(needle)) {
        let current: AccountingAccount | undefined = account;
        while (current && !visible.has(current.id)) {
          visible.add(current.id);
          current = current.parentId ? byId.get(current.parentId) : undefined;
        }
      }
    }
  }

  const rows: AccountTreeRow[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const account of children.get(parent) ?? []) {
      if (visible && !visible.has(account.id)) continue;
      const hasChildren = (children.get(account.id) ?? []).length > 0;
      // Al buscar se despliega todo lo que coincide.
      const expanded = hasChildren && (Boolean(visible) || !collapsed.has(account.id));
      rows.push({ account, depth, hasChildren, expanded });
      if (expanded) walk(account.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/** Cuentas que pueden ser padre de una nueva: agrupadoras activas. */
export function accountingParentOptions(accounts: readonly AccountingAccount[]): AccountingAccount[] {
  return accounts
    .filter((account) => account.isActive && !isPostableAccount(account))
    .sort((left, right) => left.code.localeCompare(right.code));
}

/** Cuentas que reciben movimientos, roles y mapeos: hojas posteables activas. */
export function accountingPostableOptions(accounts: readonly AccountingAccount[]): AccountingAccount[] {
  return accounts.filter((account) => account.isActive && isPostableAccount(account));
}

/** Una cuenta se puede borrar solo si es propia y nunca se usó. */
export function isDeletableAccount(account: AccountingAccount): boolean {
  return !account.isSystem && !account.hasChildren && !account.hasMovements && !account.hasConfiguration;
}

export const MONTH_LABELS: readonly string[] = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto',
  'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
];

const FRAMEWORK_LABELS: Readonly<Record<string, string>> = {
  IFRS_FOR_SMES: 'NIIF para las PYMES',
  IFRS: 'NIIF completas',
  OTHER: 'Otro marco'
};

export function accountingFrameworkLabel(framework: string): string {
  return FRAMEWORK_LABELS[framework] ?? framework;
}
