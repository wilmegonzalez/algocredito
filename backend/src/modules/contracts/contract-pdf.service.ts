import { createTextPdf } from '../../shared/simple-pdf.js';
import { createModernPdf } from '../../shared/modern-pdf.js';
import type { ScheduleItem } from '../loans/amortization.service.js';

export interface ContractSnapshot {
  /** Marca visible al momento de emitir el contrato; nunca se recalcula. */
  applicationName?: string;
  contractNumber: string;
  contractVersion: number;
  /** Versiona solo la composición visual; no altera los términos del contrato. */
  pdfLayoutVersion?: number;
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
  const title = `${applicationName.toUpperCase()} - CONTRATO ${snapshot.contractNumber}`;
  const lines = [
    `Version de contrato: ${snapshot.contractVersion}`,
    `Generado: ${snapshot.generatedAt}`,
    `Fecha operativa: ${snapshot.operationalDate}`,
    '',
    ...snapshot.renderedText.split(/\r?\n/),
    '',
    'CALENDARIO PLANIFICADO',
    ...scheduleLines
  ];
  // Los snapshots previos no traen versión y siguen reconstruyéndose con el
  // renderizador original para que su PDF conserve la huella histórica.
  return snapshot.pdfLayoutVersion === 2
    ? createModernPdf(title, lines, String(snapshot.company['name'] ?? 'AlgoCrédito'))
    : createTextPdf(title, lines);
}
