import { createTextPdf } from '../../shared/simple-pdf.js';
import type { ScheduleItem } from '../loans/amortization.service.js';

export interface ContractSnapshot {
  /** Marca visible al momento de emitir el contrato; nunca se recalcula. */
  applicationName?: string;
  contractNumber: string;
  contractVersion: number;
  generatedAt: string;
  operationalDate: string;
  renderedText: string;
  company: Record<string, unknown>;
  client: Record<string, unknown>;
  loan: Record<string, unknown>;
  schedule: ScheduleItem[];
}

export function createLoanContractPdf(snapshot: ContractSnapshot): Buffer {
  // Los snapshots anteriores al rebranding fueron emitidos como AlgoCredito.
  // Conservar ese valor mantiene el PDF y su hash histórico verificables.
  const applicationName = snapshot.applicationName?.trim() || 'PrestaFlow';
  const scheduleLines = snapshot.schedule.map((installment) =>
    `Cuota ${installment.installmentNumber}: vence ${installment.dueDate}; `
    + `capital ${installment.principalAmount}; interes ${installment.interestAmount}; `
    + `total ${installment.totalAmount}; saldo ${installment.balanceAfter}.`
  );
  return createTextPdf(
    `${applicationName.toUpperCase()} - CONTRATO ${snapshot.contractNumber}`,
    [
      `Version de contrato: ${snapshot.contractVersion}`,
      `Generado: ${snapshot.generatedAt}`,
      `Fecha operativa: ${snapshot.operationalDate}`,
      '',
      ...snapshot.renderedText.split(/\r?\n/),
      '',
      'CALENDARIO PLANIFICADO',
      ...scheduleLines
    ]
  );
}
