import { REPORT_BY_CODE, type ReportColumn } from '../reports/report-catalog.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import type { StatementSnapshot } from './account-statement-pdf.js';

const columns: ReportColumn[] = [
  { key: 'statementNumber', label: 'Estado de cuenta', type: 'text' },
  { key: 'sequence', label: 'Secuencia', type: 'text' },
  { key: 'operationalDate', label: 'Fecha operativa', type: 'date' },
  { key: 'concept', label: 'Concepto', type: 'text' },
  { key: 'voucher', label: 'Comprobante', type: 'text' },
  { key: 'originalVoucher', label: 'Comprobante original', type: 'text' },
  { key: 'originalDate', label: 'Fecha del movimiento original', type: 'date' },
  { key: 'reversalVoucher', label: 'Comprobante de reverso', type: 'text' },
  { key: 'reversalDate', label: 'Fecha de reverso', type: 'date' },
  { key: 'currency', label: 'Moneda', type: 'text' },
  { key: 'credit', label: 'Crédito', type: 'money' },
  { key: 'debit', label: 'Débito', type: 'money' },
  { key: 'balanceAfter', label: 'Saldo posterior', type: 'money' }
];

export function exportIssuedStatementData(snapshot: StatementSnapshot, format: 'csv' | 'xlsx') {
  const currency = snapshot.account.currency;
  const title = 'Datos del estado de cuenta emitido';
  return renderDetailedReport({
    definition: { ...REPORT_BY_CODE.get('ACCOUNT_MOVEMENTS')!, title, columns },
    organization: { name: snapshot.company.name, currency, timezone: snapshot.timezone },
    period: { ...snapshot.period, operationalDate: snapshot.period.to },
    filters: { 'Estado de cuenta': snapshot.statementNumber, 'Moneda': currency },
    summary: [
      { label: 'Saldo inicial', type: 'money', value: snapshot.summary.openingBalance, currency },
      { label: 'Total de créditos', type: 'money', value: snapshot.summary.totalCredits, currency },
      { label: 'Total de débitos', type: 'money', value: snapshot.summary.totalDebits, currency },
      { label: 'Saldo final', type: 'money', value: snapshot.summary.closingBalance, currency },
      { label: 'Movimientos', type: 'integer', value: snapshot.summary.movementCount }
    ],
    rows: snapshot.movements.map(item => ({
      statementNumber: snapshot.statementNumber, sequence: item.sequence, operationalDate: item.operationalDate,
      concept: item.concept, voucher: item.voucher, originalVoucher: item.original?.voucher,
      originalDate: item.original?.operationalDate, reversalVoucher: item.reversedBy?.voucher,
      reversalDate: item.reversedBy?.operationalDate, currency, credit: item.credit, debit: item.debit,
      balanceAfter: item.balanceAfter
    }))
  }, format);
}
