import type { DraftStorageService } from './draft-storage.service';
import { draftAgeLabel } from './draft-storage.logic';

/**
 * Borrador de un formulario largo, con el ciclo completo en un solo objeto.
 *
 *   const draft = new FormDraftSession<LoanForm>(this.drafts, 'loan');
 *   this.model = draft.open(this.newLoanForm());   // recupera si hay
 *   draft.save(this.model);                         // en cada cambio
 *   draft.discard(); / draft.completed();           // al descartar / al guardar
 *
 * Solo se guarda en el navegador y solo mientras es **borrador**: al
 * confirmar se retira, porque un borrador que sobreviva a su propio envío es
 * lo que produce duplicados. Las operaciones finales (desembolsos, cierres,
 * pagos) no pasan por aquí.
 */
export class FormDraftSession<T extends Record<string, unknown>> {
  private draftId = '';
  /** «hace 5 minutos» cuando se recuperó algo; vacío si se empezó de cero. */
  recoveredAge = '';

  constructor(
    private readonly storage: DraftStorageService,
    private readonly kind: string,
    private readonly options: { ignoreFields?: readonly string[] } = {}
  ) {}

  /** Abre el formulario: devuelve lo recuperado sobre el vacío, o el vacío. */
  open(empty: T): T {
    this.recoveredAge = '';
    const stored = this.storage.restore<T>(this.kind);
    if (stored) {
      this.draftId = stored.draftId;
      this.recoveredAge = draftAgeLabel(stored.savedAt);
      return { ...empty, ...stored.value };
    }
    this.draftId = this.storage.createId();
    return empty;
  }

  save(value: T): void {
    if (!this.draftId) return;
    this.storage.save(this.kind, this.draftId, { ...value }, this.options);
  }

  /** La persona prefiere empezar de cero. */
  discard(): void {
    this.storage.discard(this.kind, this.draftId);
    this.draftId = this.storage.createId();
    this.recoveredAge = '';
  }

  /** Se confirmó: el borrador ya no existe. */
  completed(): void {
    this.storage.discard(this.kind, this.draftId);
    this.draftId = '';
    this.recoveredAge = '';
  }
}
