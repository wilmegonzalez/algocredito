import { grantsPermission } from '../../core/security/permissions.js';

// Sources: SOD_C07_AUDIT (composition risks), client KYB and accounting 148
// (guards that apply to a concrete proposal). This view never decides a case.
const pairs = [
  { code:'C07A', label:'Preparar y pagar gastos', permissions:['accounting.journal.create','accounting.journal.post'], restriction:null },
  { code:'C07B', label:'Abrir, conciliar y cerrar una conciliación bancaria',
    permissions:['accounting.journal.create','accounting.journal.post','accounting.period.manage'], restriction:null },
  { code:'C07C', label:'Cerrar y reabrir períodos', permissions:['accounting.period.manage','accounting.period.reopen'], restriction:null },
  { code:'C07D', label:'Cerrar el ejercicio y revertir el cierre', permissions:['accounting.year_close'], restriction:null },
  { code:'C07E', label:'Cobrar y anular cobros', permissions:['payments.create','payments.void'], restriction:null },
  { code:'C07F', label:'Aprobar y desembolsar créditos', permissions:['loans.approve','loans.disburse'], restriction:null },
  { code:'C07G', label:'Condonar mora y cambiar tasa',
    permissions:['collections.late-fee.waive','loans.interest-rate.change'], restriction:null },
  { code:'C07H', label:'Preparar, aprobar y pagar nómina', permissions:['payroll.manage','payroll.approve','accounting.journal.post'], restriction:null },
  { code:'C07I', label:'Registrar y revertir movimientos de caja',
    permissions:['cash.movements.create','cash.movements.reverse'], restriction:null },
  { code:'KYB', label:'Preparar y revisar el expediente KYB', permissions:['clients.company.manage','clients.company.review'],
    restriction:'La versión propia requiere otro revisor.' },
  { code:'MANUAL_REVERSAL',label:'Solicitar y revisar reversos contables manuales',
    permissions:['accounting.journal.post'],
    restriction:'La solicitud de reverso propia requiere otro revisor.' }
] as const;

export function permissionConflicts(permissions: string[], selected: string) {
  return pairs.filter(pair=>pair.permissions.some(key=>key===selected) &&
    pair.permissions.every(key=>grantsPermission(permissions,key))).map(pair=>({
    code:pair.code,label:pair.label,classification:'POTENTIAL' as const,
    enforcement:pair.restriction ? 'CASE_GUARD' as const : 'OBSERVATION' as const,
    restriction:pair.restriction
  }));
}
