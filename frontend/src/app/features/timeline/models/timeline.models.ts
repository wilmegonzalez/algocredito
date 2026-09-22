/**
 * Un suceso del expediente.
 *
 * Lo reúne el backend desde la tabla que lo registró; aquí no se compone
 * nada ni se guarda una copia.
 */
export interface TimelineEntry {
  id: string;
  kind: string;
  occurredAt: string;
  title: string;
  detail: string | null;
  amount: number | null;
  currency: string | null;
  actorName: string | null;
  route: string | null;
  /** Un pago anulado o un desembolso revertido: se marca, no se oculta. */
  reverted: boolean;
}

export interface EntityTimeline {
  entityKind: 'CLIENT' | 'LOAN';
  entityId: string;
  entries: TimelineEntry[];
  /** Hay más historia que la traída. */
  truncated: boolean;
}
