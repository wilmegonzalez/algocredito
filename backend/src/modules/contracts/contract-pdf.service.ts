import { createTextPdf } from '../../shared/simple-pdf.js';
import { createModernPdf } from '../../shared/modern-pdf.js';
import { createContractLayoutPdf } from './contract-pdf-layout.js';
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

const FREQUENCY_LABELS = new Map<string, string>([
  ['WEEKLY', 'SEMANAL'],
  ['BIWEEKLY', 'QUINCENAL'],
  ['MONTHLY', 'MENSUAL']
]);

/**
 * Texto de `{{frequency}}` en el contrato. Solo se usa al emitir: `renderedText`
 * queda guardado en el snapshot, así que los contratos ya emitidos no cambian, y
 * `loan.frequency` conserva el valor interno.
 */
export function contractFrequencyLabel(frequency: string): string {
  return FREQUENCY_LABELS.get(frequency) ?? frequency;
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
  if (snapshot.pdfLayoutVersion === 3) {
    return createContractLayoutPdf({
      title,
      brand: String(snapshot.company['name'] ?? 'AlgoCrédito'),
      contractVersion: snapshot.contractVersion,
      generatedAt: snapshot.generatedAt,
      operationalDate: snapshot.operationalDate,
      renderedText: snapshot.renderedText,
      schedule: snapshot.schedule
    });
  }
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
  // Las versiones anteriores siguen reconstruyéndose con su renderizador
  // original: cambiarlo invalidaría la huella de los contratos ya emitidos.
  return snapshot.pdfLayoutVersion === 2
    ? createModernPdf(title, lines, String(snapshot.company['name'] ?? 'AlgoCrédito'))
    : createTextPdf(title, lines);
}
