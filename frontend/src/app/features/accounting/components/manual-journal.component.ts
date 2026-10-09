import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucidePlus as Plus, LucideTrash2 as Trash2, LucideX as X } from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import { IconComponent } from '../../../shared/ui/icon.component';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { accountingPostableOptions } from '../domain/accounting-page.logic';
import {
  manualEntryStatusLabel,
  manualLinesProblem,
  manualLinesTotals,
  newManualLine,
  type ManualLineDraft
} from '../domain/accounting-ledger.logic';
import type { ManualEntry, ManualReversalRequest } from '../models/accounting.models';

/**
 * Asientos manuales y saldos de apertura (139). Una persona prepara el
 * borrador; otra lo asienta (la base lo exige también). Asentado no se edita:
 * se corrige con su reverso. Un saldo de apertura es partida doble sobre
 * cuentas de balance: no hay campo de saldo que escribir.
 */
@Component({
  selector: 'app-manual-journal',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, StatusBadgeComponent, MoneyPipe, ModuleWriteAccessDirective],
  templateUrl: './manual-journal.component.html',
  styleUrls: ['../pages/accounting.page.scss', '../pages/accounting-dialogs.scss', './manual-journal.component.scss']
})
export class ManualJournalComponent implements OnInit {
  private readonly api = inject(AccountingApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly operationalContext = inject(OperationalContextService);
  readonly overview = inject(AccountingOverviewFacade);

  readonly icons = { Plus, Trash2, X };
  readonly statusLabel = manualEntryStatusLabel;

  readonly entries = signal<ManualEntry[]>([]);
  /** Reversiones pendientes, por asiento: las decide otra persona (148). */
  readonly pendingReversals = signal<Map<string, ManualReversalRequest>>(new Map());
  readonly statusFilter = signal<'' | 'DRAFT' | 'POSTED' | 'CANCELED'>('');
  readonly loading = signal(false);
  readonly error = signal('');
  readonly saving = signal(false);

  readonly editing = signal<ManualEntry | null>(null);
  readonly dialogOpen = signal(false);
  readonly dialogError = signal('');
  form = { entryType: 'MANUAL' as 'MANUAL' | 'OPENING_BALANCE', branchId: '', accountingDate: '', description: '' };
  readonly lines = signal<ManualLineDraft[]>([newManualLine(), newManualLine()]);
  readonly totals = computed(() => manualLinesTotals(this.lines()));
  private idempotencyKey = crypto.randomUUID();

  get userId(): string | undefined {
    return this.session.session()?.user.id;
  }

  private may(permission: string): boolean {
    return this.overview.isOwner || this.session.hasRolePermission(permission);
  }

  get canCreate(): boolean {
    return this.overview.canWriteAccounting && this.may('accounting.journal.create');
  }

  get canPost(): boolean {
    return this.overview.canWriteAccounting && this.may('accounting.journal.post');
  }

  /** Opciones de cuenta: hojas activas; en apertura, solo de balance. */
  get accountOptions() {
    const options = accountingPostableOptions(this.overview.accounts);
    return this.form.entryType === 'OPENING_BALANCE'
      ? options.filter((account) => ['ASSET', 'LIABILITY', 'EQUITY'].includes(account.accountClass ?? account.accountType))
      : options.filter((account) => !account.controlledBy);
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.error.set('');
    this.loadPendingReversals();
    this.api.manualEntries({ status: this.statusFilter() || undefined }).subscribe({
      next: (rows) => { this.entries.set(rows); this.loading.set(false); },
      error: (error: unknown) => {
        this.error.set(apiErrorMessage(error, 'No fue posible cargar los asientos manuales.'));
        this.loading.set(false);
      }
    });
  }

  /** Solicitudes pendientes de reverso; sin ellas la tabla sigue funcionando. */
  private loadPendingReversals(): void {
    this.api.manualReversalRequests('PENDING').subscribe({
      next: (rows) => this.pendingReversals.set(new Map(rows.map((row) => [row.manualEntryId, row]))),
      error: () => this.pendingReversals.set(new Map())
    });
  }

  pendingReversal(entry: ManualEntry): ManualReversalRequest | undefined {
    return this.pendingReversals().get(entry.id);
  }

  isMaker(entry: ManualEntry): boolean {
    return entry.createdByUserId === this.userId;
  }

  openCreate(entryType: 'MANUAL' | 'OPENING_BALANCE'): void {
    if (!this.canCreate) return;
    this.editing.set(null);
    this.idempotencyKey = crypto.randomUUID();
    this.form = {
      entryType,
      branchId: this.overview.branches[0]?.id ?? '',
      accountingDate: this.operationalContext.operationalDate(),
      description: ''
    };
    this.lines.set([newManualLine(), newManualLine()]);
    this.dialogError.set('');
    this.dialogOpen.set(true);
  }

  openEdit(entry: ManualEntry): void {
    if (!this.canCreate || !this.isMaker(entry) || entry.status !== 'DRAFT') return;
    this.api.manualEntry(entry.id).subscribe({
      next: (detail) => {
        this.editing.set(detail);
        this.form = {
          entryType: detail.entryType, branchId: detail.branchId,
          accountingDate: detail.accountingDate, description: detail.description
        };
        this.lines.set((detail.lines ?? []).map((line) => ({
          accountId: line.accountId,
          debit: Number(line.debit) > 0 ? line.debit : '',
          credit: Number(line.credit) > 0 ? line.credit : '',
          description: line.description ?? ''
        })));
        this.dialogError.set('');
        this.dialogOpen.set(true);
      },
      error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No fue posible abrir el borrador.'))
    });
  }

  closeDialog(): void {
    this.dialogOpen.set(false);
  }

  addLine(): void {
    this.lines.set([...this.lines(), newManualLine()]);
  }

  removeLine(index: number): void {
    if (this.lines().length <= 2) return;
    this.lines.set(this.lines().filter((_, position) => position !== index));
  }

  updateLine(index: number, field: keyof ManualLineDraft, value: string): void {
    this.lines.set(this.lines().map((line, position) => {
      if (position !== index) return line;
      const next = { ...line, [field]: value };
      // Una línea lleva débito o crédito: escribir uno limpia el otro.
      if (field === 'debit' && value) next.credit = '';
      if (field === 'credit' && value) next.debit = '';
      return next;
    }));
  }

  submit(): void {
    const problem = manualLinesProblem(this.lines());
    if (problem) { this.dialogError.set(problem); return; }
    const body = {
      branchId: this.form.branchId,
      accountingDate: this.form.accountingDate,
      description: this.form.description,
      lines: this.lines().map((line) => ({
        accountId: line.accountId, debit: line.debit || '0', credit: line.credit || '0',
        description: line.description || undefined
      }))
    };
    const editing = this.editing();
    this.saving.set(true);
    const request = editing
      ? this.api.updateManualEntry(editing.id, { ...body, expectedVersion: editing.version })
      : this.api.createManualEntry({ ...body, entryType: this.form.entryType }, this.idempotencyKey);
    request.subscribe({
      next: () => {
        this.saving.set(false);
        this.dialogOpen.set(false);
        this.toast.success(editing ? 'Borrador actualizado.' : 'Borrador guardado. Otra persona lo asienta.');
        this.load();
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.dialogError.set(apiErrorMessage(error, 'No fue posible guardar el borrador.'));
      }
    });
  }

  async post(entry: ManualEntry): Promise<void> {
    if (!this.canPost || this.isMaker(entry)) return;
    const confirmed = await this.confirmation.ask({
      title: 'Asentar asiento manual',
      message: `${entry.description} · débitos ${entry.totalDebit} / créditos ${entry.totalCredit}.`,
      detail: 'Asentado queda en el diario y no se edita: una corrección es su reverso.',
      confirmLabel: 'Asentar'
    });
    if (!confirmed) return;
    this.api.postManualEntry(entry.id).subscribe({
      next: (result) => { this.toast.success(`Asentado con el número ${result.entryNumber}.`); this.load(); },
      error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No fue posible asentar el asiento.'))
    });
  }

  async cancel(entry: ManualEntry): Promise<void> {
    const reason = await this.confirmation.askReason({
      title: 'Anular borrador', message: 'El borrador queda anulado con su motivo; no se borra.',
      confirmLabel: 'Anular', tone: 'danger',
      reason: { label: 'Motivo de la anulación', minLength: 3, maxLength: 500 }
    });
    if (!reason) return;
    this.api.cancelManualEntry(entry.id, reason).subscribe({
      next: () => { this.toast.success('Borrador anulado.'); this.load(); },
      error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No fue posible anular el borrador.'))
    });
  }

  /**
   * Pedir el reverso no lo ejecuta: queda pendiente hasta que otra persona lo
   * apruebe. Entonces se crea el asiento con las líneas invertidas.
   */
  async reverse(entry: ManualEntry): Promise<void> {
    if (!this.canPost) return;
    const reason = await this.confirmation.askReason({
      title: `Solicitar reversión del asiento Nº ${entry.entryNumber}`,
      message: 'La reversión la aprueba otra persona. Al aprobarse se crea un asiento con las líneas invertidas, enlazado al original; el original no cambia.',
      confirmLabel: 'Solicitar reversión', tone: 'danger',
      reason: { label: 'Motivo del reverso', minLength: 3, maxLength: 500 }
    });
    if (!reason) return;
    this.api.requestManualReversal(entry.id, reason).subscribe({
      next: () => { this.toast.success('Reversión solicitada: la aprueba otra persona.'); this.load(); },
      error: (error: unknown) => {
        // Se recarga primero: `load` limpia el aviso, que debe quedar a la vista.
        this.load();
        this.error.set(apiErrorMessage(error, 'No fue posible solicitar la reversión.'));
      }
    });
  }

  async approveReversal(entry: ManualEntry, request: ManualReversalRequest): Promise<void> {
    if (!this.canPost || !request.canDecide) return;
    const confirmed = await this.confirmation.ask({
      title: `Aprobar reversión del asiento Nº ${entry.entryNumber}`,
      message: `Solicitada por ${request.requestedBy}: ${request.reason}`,
      detail: 'Se crea ahora el asiento con las líneas invertidas, enlazado al original.',
      confirmLabel: 'Aprobar y reversar', tone: 'danger'
    });
    if (!confirmed) return;
    this.api.approveManualReversal(request.id).subscribe({
      next: () => { this.toast.success('Reversión aprobada: asiento reversado.'); this.load(); },
      error: (error: unknown) => {
        // Se recarga primero: `load` limpia el aviso, que debe quedar a la vista.
        this.load();
        this.error.set(apiErrorMessage(error, 'No fue posible aprobar la reversión.'));
      }
    });
  }

  async rejectReversal(entry: ManualEntry, request: ManualReversalRequest): Promise<void> {
    if (!this.canPost || !request.canDecide) return;
    const reason = await this.confirmation.askReason({
      title: `Rechazar reversión del asiento Nº ${entry.entryNumber}`,
      message: `Solicitada por ${request.requestedBy}: ${request.reason}. El asiento no cambia.`,
      confirmLabel: 'Rechazar reversión',
      reason: { label: 'Motivo del rechazo', minLength: 3, maxLength: 500 }
    });
    if (!reason) return;
    this.api.rejectManualReversal(request.id, reason).subscribe({
      next: () => { this.toast.success('Reversión rechazada.'); this.load(); },
      error: (error: unknown) => {
        // Se recarga primero: `load` limpia el aviso, que debe quedar a la vista.
        this.load();
        this.error.set(apiErrorMessage(error, 'No fue posible rechazar la reversión.'));
      }
    });
  }
}
