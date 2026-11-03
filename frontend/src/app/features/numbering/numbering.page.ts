import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LucideArrowDownLeft as ArrowDownLeft, LucideArrowUpRight as ArrowUpRight, LucideCalendarDays as CalendarDays, LucideCheck as Check, LucideFileText as FileText, LucideHash as Hash, LucideInfo as Info, LucideLandmark as Landmark, LucideReceipt as Receipt, LucideShieldCheck as ShieldCheck, LucideUsers as Users, LucideWallet as Wallet } from '@lucide/angular';
import { IconComponent } from '../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../shared/utils/ui-error';
import { UnsavedChangesService } from '../../shared/services/unsaved-changes.service';
import { NumberingApi, type NumberingCatalog, type NumberingFormat, type NumberingCommand } from './numbering-api.service';
@Component({ standalone: true, imports: [FormsModule, PageHeaderComponent, IconComponent], templateUrl: './numbering.page.html', styleUrl: './numbering.page.scss' })
export class NumberingPage implements OnInit {
  private readonly api = inject(NumberingApi);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  private readonly unsaved = inject(UnsavedChangesService);
  private readonly token = Symbol('numbering');
  data: NumberingCatalog | null = null;
  draft: NumberingFormat | null = null;
  loading = false; busy = false; error = ''; message = ''; preview = '';
  previewPending = false;
  nextSequence = '';
  private previewGeneration = 0;
  get tokens(){return ['{YYYY}', '{YY}', '{MM}', '{DD}', '{SEQ:6}',...(this.draft?.module==='MEMBERS'?['{BRANCH}']:[])];}
  readonly icons = { Check, Hash, Info, ShieldCheck };
  readonly moduleIcons = { MEMBERS: Users, LOANS: Landmark, CONTRACTS: FileText, RECEIPTS: Receipt, EMPLOYEES: Users, PAYROLL: CalendarDays, CASH_INCOME: ArrowDownLeft, CASH_EGRESS: ArrowUpRight,
    ACCOUNT_SAVINGS: Wallet, ACCOUNT_BALANCE: Wallet, ACCOUNT_CURRENT: Wallet, ACCOUNT_TERM: Wallet, ACCOUNT_INTERNAL: Wallet, ACCOUNT_VOUCHER: Receipt, ACCOUNT_STMT: FileText };
  get examples() {
    const prefix = this.draft ? { MEMBERS: 'SOC', LOANS: 'PRE', CONTRACTS: 'CON', RECEIPTS: 'REC', EMPLOYEES: 'EMP', PAYROLL: 'NOM', CASH_INCOME: 'CJ', CASH_EGRESS: 'EG',
      ACCOUNT_SAVINGS: 'AHO', ACCOUNT_BALANCE: 'SAF', ACCOUNT_CURRENT: 'CTE', ACCOUNT_TERM: 'DPF', ACCOUNT_INTERNAL: 'INT', ACCOUNT_VOUCHER: 'MOV', ACCOUNT_STMT: 'EDC' }[this.draft.module] : 'DOC';
    return [`${prefix}-{YYYY}-{SEQ:6}`, `${prefix}-{YYYY}-{SEQ:7}`, `${prefix}-{YYYY}{MM}-{SEQ:6}`, `${prefix}-{SEQ:10}`];
  }
  get dirty() { const current = this.data?.items.find(i => i.module === this.draft?.module); return !!current && (current.template !== this.draft?.template || current.reset !== this.draft?.reset || this.nextSequence !== ''); }
  ngOnInit() {
    this.unsaved.register(this.token, () => this.dirty);
    this.destroy.onDestroy(() => this.unsaved.unregister(this.token));
    this.load();
  }
  load() {
    this.loading = true; this.error = '';
    this.api.list().pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => { this.data = data; }, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar las numeraciones.') });
  }
  async edit(item: NumberingFormat) {
    if (this.busy || (this.dirty && !await this.unsaved.confirmDiscard())) return;
    this.previewGeneration++; this.previewPending = false;
    this.draft = { ...item }; this.nextSequence = ''; this.preview = item.nextNumber; this.error = ''; this.message = ''; this.unsaved.refresh(); this.cdr.markForCheck();
  }
  changed() { this.previewGeneration++; this.previewPending = false; this.preview = ''; this.message = ''; this.error = ''; this.unsaved.refresh(); }
  command(): NumberingCommand {
    if (!this.draft) throw new Error('Selecciona una numeración.');
    const { module, template, reset, revision } = this.draft;
    return { module, template, reset, revision,
      ...(this.nextSequence !== '' ? {nextSequence: this.nextSequence, sequenceDate: this.data!.date} : {}) };
  }
  check() {
    if (!this.draft || this.busy) return;
    const generation = ++this.previewGeneration;
    this.previewPending = true; this.error = '';
    this.api.preview(this.command()).pipe(finalize(() => { if (generation === this.previewGeneration) this.previewPending = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => { if (generation === this.previewGeneration) this.preview = data.nextNumber; }, error: e => { if (generation === this.previewGeneration) this.error = apiErrorMessage(e, 'Revisa el formato.'); } });
  }
  save() {
    if (!this.draft || !this.preview || this.busy || !this.dirty) return;
    this.busy = true; this.error = '';
    this.api.save(this.command()).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: result => {
        if (!this.draft || !this.data) return;
        this.draft.revision = result.revision;
        this.draft.warning = undefined;
        this.draft.nextNumber = this.preview;
        if (this.nextSequence) this.draft.nextSequence = this.nextSequence;
        this.data.items = this.data.items.map(i => i.module === this.draft!.module ? { ...this.draft! } : i);
        this.nextSequence = '';
        this.message = 'Formato guardado. Se aplicará a los nuevos registros.'; this.unsaved.refresh();
      }, error: e => this.error = apiErrorMessage(e, 'No pudimos guardar. Actualiza la página si otra persona cambió este formato.') });
  }
}
