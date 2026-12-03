import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, Input, OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import {
  LucideDownload as Download, LucideFileText as FileText, LucideInfo as Info, LucidePrinter as Printer,
  LucideShieldCheck as ShieldCheck
} from '@lucide/angular';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  STATEMENT_KIND_LABELS, STATEMENT_NATURE_LABELS, formatCalendarDate, formatMoneyText, newIdempotencyKey
} from '../accounts.labels';
import type { IssuedStatement, MovementDirection, StatementItem, StatementNature, StatementView } from '../accounts.models';

type Generation = { state: 'idle' } | { state: 'generating' } | { state: 'done'; statement: IssuedStatement } | { state: 'error'; message: string };

/**
 * Estados de cuenta (168): consulta del subledger por período con la fecha de
 * la empresa, emisión de un documento formal numerado y reimpresión verificada.
 * El servidor calcula saldos, totales y saldo posterior; aquí solo se presentan
 * textos decimales. Sirve al personal autorizado y al titular con vínculo
 * confirmado (`self`), con las mismas rutas que el backend expone.
 */
@Component({
  selector: 'app-account-statements',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent],
  templateUrl: './account-statements.component.html',
  styleUrl: './account-statements.component.scss'
})
export class AccountStatementsComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly toast = inject(ToastService);
  private readonly session = inject(SessionService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input({ required: true }) accountId!: string;
  @Input() currency = '';
  @Input() canIssue = false;
  /** Titular con vínculo confirmado: rutas /me/accounts. */
  @Input() self = false;
  readonly icons = { Download, FileText, Info, Printer, ShieldCheck };
  readonly money = formatMoneyText;
  readonly date = formatCalendarDate;
  readonly kindLabels = STATEMENT_KIND_LABELS;
  readonly natures = Object.entries(STATEMENT_NATURE_LABELS) as Array<[StatementNature, string]>;
  readonly pageSize = 25;
  filters: { from: string; to: string; direction: MovementDirection | ''; nature: StatementNature | ''; page: number } =
    { from: '', to: '', direction: '', nature: '', page: 1 };
  view: StatementView | null = null;
  issued: IssuedStatement[] = [];
  issuedTotal = 0;
  loading = false;
  error = '';
  denied = '';
  generation: Generation = { state: 'idle' };
  busyDocument = '';
  private issueKey = newIdempotencyKey();
  private issueKeyFor = '';

  get lastPage() { return this.view ? Math.max(1, Math.ceil(this.view.total / this.view.pageSize)) : 1; }
  get periodInvalid() { return !!this.filters.from && !!this.filters.to && this.filters.from > this.filters.to; }
  get filtered() { return !!this.filters.direction || !!this.filters.nature; }

  ngOnChanges() {
    this.filters = { from: '', to: '', direction: '', nature: '', page: 1 };
    this.generation = { state: 'idle' };
    this.consult();
    this.loadIssued();
  }

  consult(page = 1) {
    if (this.periodInvalid) return;
    this.filters.page = page;
    this.loading = true; this.error = '';
    this.api.statement(this.accountId, { from: this.filters.from, to: this.filters.to, direction: this.filters.direction,
      nature: this.filters.nature, page, pageSize: this.pageSize }, this.self)
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: view => {
          this.view = view;
          // El servidor propone el período con la fecha de la empresa; la pantalla lo adopta.
          this.filters.from = view.period.from; this.filters.to = view.period.to;
          this.denied = '';
        },
        error: e => {
          if (e?.status === 403 || e?.status === 404) {
            this.view = null;
            this.denied = e?.status === 403 ? apiErrorMessage(e, 'No tienes permiso para consultar estados de cuenta.')
              : 'Esta cuenta no está disponible para tu consulta.';
          } else this.error = apiErrorMessage(e, 'No pudimos consultar el estado de cuenta.');
        }
      });
  }

  page(delta: number) { this.consult(Math.min(this.lastPage, Math.max(1, this.filters.page + delta))); }

  loadIssued() {
    this.api.issuedStatements(this.accountId, 1, this.self).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => { this.issued = page.items; this.issuedTotal = page.total; }, error: () => { this.issued = []; this.issuedTotal = 0; } });
  }

  /** Emite el período consultado completo (sin filtros). La clave se conserva al reintentar el mismo período. */
  generate() {
    const view = this.view;
    if (!view || this.generation.state === 'generating') return;
    const period = `${view.period.from}|${view.period.to}`;
    if (this.issueKeyFor !== period) { this.issueKey = newIdempotencyKey(); this.issueKeyFor = period; }
    this.generation = { state: 'generating' };
    this.api.issueStatement(this.accountId, view.period.from, view.period.to, this.issueKey, this.self)
      .pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: statement => {
          this.generation = { state: 'done', statement };
          this.issueKeyFor = '';
          this.toast.success(`Estado de cuenta ${statement.statementNumber} generado.`);
          this.loadIssued();
        },
        error: e => this.generation = { state: 'error', message: apiErrorMessage(e, 'No pudimos generar el estado de cuenta.') }
      });
  }

  download(statement: IssuedStatement) { this.fetch(statement, 'attachment'); }
  print(statement: IssuedStatement) { this.fetch(statement, 'inline'); }

  get canExportData() {
    return !this.self && this.session?.hasPermission('reports.view') === true && this.session.hasPermission('reports.export');
  }

  downloadData(statement: IssuedStatement, format: 'csv' | 'xlsx') {
    if (!this.canExportData || this.busyDocument) return;
    this.busyDocument = statement.id;
    this.api.statementData(statement.id, format)
      .pipe(finalize(() => { this.busyDocument = ''; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: blob => this.save(blob, statement.statementNumber, format),
        error: error => this.toast.error(apiErrorMessage(error, 'No pudimos descargar los datos emitidos.'))
      });
  }

  private fetch(statement: IssuedStatement, disposition: 'attachment' | 'inline') {
    if (this.busyDocument) return;
    this.busyDocument = statement.id;
    this.api.statementPdf(this.accountId, statement.id, disposition, this.self)
      .pipe(finalize(() => { this.busyDocument = ''; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: blob => disposition === 'attachment' ? this.save(blob, statement.statementNumber) : this.printBlob(blob),
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos obtener el documento.'))
      });
  }

  private save(blob: Blob, number: string, extension = 'pdf') {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = `${number}.${extension}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  /** Imprime el mismo PDF verificado; si el navegador no permite imprimir el marco, lo abre en otra pestaña. */
  private printBlob(blob: Blob) {
    const url = URL.createObjectURL(blob);
    const frame = document.createElement('iframe');
    frame.style.position = 'fixed'; frame.style.width = '0'; frame.style.height = '0'; frame.style.border = '0';
    frame.setAttribute('aria-hidden', 'true');
    frame.onload = () => {
      try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(url, '_blank', 'noopener'); }
      setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 60_000);
    };
    frame.src = url;
    document.body.appendChild(frame);
  }

  /** 173: «01/09/2026 a 30/09/2026» desde la referencia `AAAA-MM-DD/AAAA-MM-DD`. */
  periodText(value: string): string { return value.split('/').map(part => this.date(part)).join(' a '); }

  detail(item: StatementItem): string {
    if (item.original) return `Revierte ${item.original.voucher ?? 'movimiento'} del ${this.date(item.original.operationalDate)}`;
    if (item.reversedBy) return `Reversado por ${item.reversedBy.voucher ?? 'compensación'} del ${this.date(item.reversedBy.operationalDate)}`;
    return item.recordedAt ? `Registrado ${this.date(item.recordedAt)} ${item.recordedAt.slice(11, 16)}` : '';
  }
}
