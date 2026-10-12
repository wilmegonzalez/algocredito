import { AppDatePipe } from '../../../shared/format/format.pipes';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, inject, OnInit, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import {
  LucideArrowLeft as ArrowLeft,
  LucideCalculator as Calculator,
  LucideCircleCheck as CircleCheck,
  LucideDownload as Download,
  LucideLock as Lock,
  LucideReceiptText as ReceiptText,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent, type StatusTone } from '../../../shared/ui/status-badge.component';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { formatMoney } from '../../../shared/utils/currency';
import { REASON_MIN_LENGTH, reasonTooShortMessage } from '../../../shared/utils/reason';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { EmployeesApiService } from '../data-access/employees-api.service';
import type { Employee } from '../models/employees.models';
import type {
  PayrollConcept, PayrollItem, PayrollLine, PayrollPeriodDetail
} from '../models/payroll.models';
import { payrollStatusLabel } from '../domain/employees-page.logic';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';

interface PayrollBonusEntry {
  key: number;
  employeeId: string;
  employeeName: string;
  conceptId: string;
  code: string;
  label: string;
  amount: number | null;
}

/**
 * Un período de nómina y su avance.
 *
 * Las acciones disponibles las decide **el servidor** (`allowed`), no esta
 * pantalla. Si el estado se calculara aquí, bastaría con recargar en el
 * momento justo para ver un botón de «Cerrar» sobre algo que no está
 * aprobado, y el servidor tendría que rechazarlo con un error feo.
 */
@Component({
  standalone: true,
  imports: [AppDatePipe, PageHeaderComponent, 
    CommonModule, FormsModule, RouterLink, IconComponent, StatusBadgeComponent,
    ModuleWriteAccessDirective
  ],
  templateUrl: './payroll-detail.page.html',
  styleUrl: './payroll-detail.page.scss'
})
export class PayrollDetailPage implements OnInit {
  private readonly api = inject(EmployeesApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly browserFiles = inject(BrowserFileService);

  readonly icons = {
    ArrowLeft, Calculator, CircleCheck, Download, Lock, ReceiptText, X
  };
  downloading = '';
  readonly reasonMin = REASON_MIN_LENGTH;

  detail: PayrollPeriodDetail | null = null;
  loading = true;
  loadError = '';
  working = '';
  expanded = new Set<string>();
  showCancel = false;
  cancelReason = '';
  cancelError = '';
  showBonusEditor = false;
  bonusConcepts: PayrollConcept[] = [];
  bonusConceptsLoading = false;
  bonusConceptsLoaded = false;
  bonusEntries: PayrollBonusEntry[] = [];
  bonusError = '';
  employeeSearch = '';
  employeeSearchResults: Employee[] = [];
  employeeSearchLoading = false;
  employeeSearchError = '';
  private bonusEntrySequence = 0;
  private bonusEditorInitialized = false;

  @ViewChild('cancelReasonInput') private cancelReasonInput?: ElementRef<HTMLTextAreaElement>;

  private periodId = '';

  get currency(): string {
    return this.detail?.period.currency
      ?? this.session.session()?.organization.currency ?? 'DOP';
  }
  get canWrite(): boolean { return this.session.canWriteModule('payroll'); }
  get manualEarningConcepts(): PayrollConcept[] {
    return this.bonusConcepts.filter(
      (concept) => concept.kind === 'EARNING' && concept.calculation === 'MANUAL'
    );
  }
  get activeManualEarningConcepts(): PayrollConcept[] {
    return this.manualEarningConcepts.filter((concept) => concept.isActive);
  }

  frequencyLabel(value: string): string {
    return ({ MONTHLY: 'Mensual', BIWEEKLY: 'Quincenal',
      FORTNIGHTLY: 'Catorcenal', WEEKLY: 'Semanal' } as Record<string, string>)[value] ?? value;
  }

  statusTone(value: string): StatusTone {
    return ({ CALCULATED: 'INFO', IN_REVIEW: 'WARNING', APPROVED: 'POSITIVE',
      CLOSED: 'POSITIVE', CANCELED: 'NEGATIVE' } as Record<string, StatusTone>)[value] ?? 'NEUTRAL';
  }

  ngOnInit(): void {
    this.periodId = this.route.snapshot.paramMap.get('id') ?? '';
    this.load();
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.bonusEditorInitialized = false;
    this.api.payrollPeriod(this.periodId).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (detail) => {
        this.detail = detail;
        this.syncBonusEntriesFromDetail();
      },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar la nómina.');
      }
    });
  }

  private run(
    action: string,
    request: ReturnType<EmployeesApiService['calculatePayroll']>,
    message: string
  ): void {
    if (!this.canWrite) return;
    this.working = action;
    request.pipe(
      finalize(() => {
        this.working = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (detail) => {
        this.detail = detail;
        if (action === 'calculate') {
          this.showBonusEditor = false;
          this.syncBonusEntriesFromDetail();
        }
        this.toast.success(message);
      },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No pudimos completar la acción.'));
      }
    });
  }

  calculate(): void {
    const calculationBody = this.calculationBody();
    if (!calculationBody) return;
    this.run(
      'calculate',
      this.api.calculatePayroll(this.periodId, calculationBody),
      'Nómina calculada. Revísala antes de aprobar.'
    );
  }

  openBonusEditor(): void {
    if (!this.canWrite || !this.detail?.allowed.calculate) return;
    this.showBonusEditor = true;
    this.bonusError = '';
    if (!this.bonusConceptsLoaded && !this.bonusConceptsLoading) {
      this.bonusConceptsLoading = true;
      this.api.concepts().pipe(finalize(() => {
        this.bonusConceptsLoading = false;
        this.cdr.detectChanges();
      })).subscribe({
        next: (concepts) => {
          this.bonusConcepts = concepts.filter(
            (concept) => concept.kind === 'EARNING' && concept.calculation === 'MANUAL'
          );
          this.bonusConceptsLoaded = true;
        },
        error: (error: unknown) => {
          this.bonusError = apiErrorMessage(error, 'No pudimos cargar los conceptos de ingreso.');
        }
      });
    }
  }

  searchBonusEmployees(): void {
    const query = this.employeeSearch.trim();
    if (query.length < 2 || !this.detail) {
      this.employeeSearchError = 'Escribe al menos dos caracteres para buscar.';
      this.employeeSearchResults = [];
      return;
    }
    this.employeeSearchLoading = true;
    this.employeeSearchError = '';
    this.api.employees({
      q: query,
      status: 'ACTIVE',
      branchId: this.detail.period.branchId ?? undefined,
      page: 1,
      limit: 100
    }).pipe(finalize(() => {
      this.employeeSearchLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (page) => {
        this.employeeSearchResults = page.items.filter((employee) =>
          employee.hiredOn <= (this.detail?.period.endsOn ?? '')
          && (!employee.currency || employee.currency === this.detail?.period.currency)
        );
        if (!this.employeeSearchResults.length) {
          this.employeeSearchError = 'No hay empleados activos de esta nómina con esa búsqueda.';
        }
      },
      error: (error: unknown) => {
        this.employeeSearchError = apiErrorMessage(error, 'No pudimos buscar empleados.');
      }
    });
  }

  addBonusForEmployee(employee: Employee): void {
    this.bonusEntries = [...this.bonusEntries, {
      key: ++this.bonusEntrySequence,
      employeeId: employee.id,
      employeeName: employee.fullName,
      conceptId: '', code: '', label: '', amount: null
    }];
    this.bonusError = '';
  }

  setBonusConcept(key: number, conceptId: string): void {
    const concept = this.bonusConcepts.find((candidate) => candidate.id === conceptId);
    this.bonusEntries = this.bonusEntries.map((entry) => entry.key === key
      ? {
          ...entry,
          conceptId,
          code: concept?.code ?? '',
          label: concept?.name ?? ''
        }
      : entry);
    this.bonusError = '';
  }

  removeBonusEntry(key: number): void {
    this.bonusEntries = this.bonusEntries.filter((entry) => entry.key !== key);
    this.bonusError = '';
  }

  private syncBonusEntriesFromDetail(): void {
    if (!this.detail || this.bonusEditorInitialized) return;
    this.bonusEntries = this.detail.items.flatMap((item) =>
      (item.lines ?? [])
        .filter((line) => line.kind === 'EARNING' && line.source === 'MANUAL' && line.conceptId)
        .map((line) => ({
          key: ++this.bonusEntrySequence,
          employeeId: item.employeeId,
          employeeName: this.employeeName(item),
          conceptId: line.conceptId as string,
          code: line.code,
          label: line.label,
          amount: line.amount
        }))
    );
    this.bonusEditorInitialized = true;
  }

  private calculationBody(): Record<string, unknown> | null {
    if (!this.detail) return {};
    const invalid = this.bonusEntries.some((entry) =>
      !entry.conceptId || !Number.isFinite(Number(entry.amount))
      || Number(entry.amount) <= 0
      || Math.abs(Number(entry.amount) * 100 - Math.round(Number(entry.amount) * 100)) > 1e-7
    );
    if (invalid) {
      this.bonusError = 'Completa el concepto y un importe válido para cada ingreso.';
      this.showBonusEditor = true;
      return null;
    }

    const adjustments = new Map<string, {
      employeeId: string;
      manualLines: Array<Record<string, unknown>>;
    }>();
    const append = (employeeId: string, line: Record<string, unknown>) => {
      const adjustment = adjustments.get(employeeId) ?? { employeeId, manualLines: [] };
      adjustment.manualLines.push(line);
      adjustments.set(employeeId, adjustment);
    };
    // Preserve the other manual adjustments already present in a calculated
    // payroll; configured bonus rows below replace their previous snapshots.
    for (const item of this.detail.items) {
      for (const line of item.lines ?? []) {
        if (line.source !== 'MANUAL') continue;
        if (line.kind === 'EARNING' && line.conceptId) continue;
        append(item.employeeId, {
          code: line.code, label: line.label, kind: line.kind, amount: line.amount,
          ...(line.conceptId ? { conceptId: line.conceptId } : {})
        });
      }
    }
    for (const entry of this.bonusEntries) {
      append(entry.employeeId, {
        conceptId: entry.conceptId,
        code: entry.code,
        label: entry.label,
        kind: 'EARNING',
        amount: entry.amount
      });
    }
    return adjustments.size ? { adjustments: [...adjustments.values()] } : {};
  }

  review(): void {
    this.run('review', this.api.reviewPayroll(this.periodId), 'Enviada a revisión.');
  }

  /*
   * Aprobar es el paso que autoriza el pago. Después solo queda cerrar, y
   * cerrar ya no se edita: conviene detenerse aquí, no allí.
   */
  async approve(): Promise<void> {
    if (!this.canWrite) return;
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar aprobación de la nómina',
      message: 'La nómina queda aprobada y lista para cerrarse.',
      detail: 'Después de aprobar solo se puede cerrar o anular: dejará de '
        + 'admitir recálculo.',
      confirmLabel: 'Aprobar nómina'
    });
    if (!confirmado) return;
    this.run('approve', this.api.approvePayroll(this.periodId), 'Nómina aprobada.');
  }

  /**
   * Cerrar es definitivo y por eso se confirma.
   *
   * A partir de aquí la nómina no se edita nunca más: corregirla exige
   * anularla y crear otra. Es la misma regla que con un pago confirmado.
   */
  async close(): Promise<void> {
    if (!this.canWrite) return;
    const confirmed = await this.confirmation.ask({
      title: 'Cerrar la nómina',
      message:
        'Al cerrarla, sus cifras quedan fijas. Si después cambia un sueldo, '
        + 'este período no se mueve. Para corregirlo habrá que anularlo y '
        + 'crear otro. Cerrar no registra el pago de la nómina.',
      confirmLabel: 'Cerrar nómina'
    });
    if (!confirmed) return;
    this.run('close', this.api.closePayroll(this.periodId), 'Nómina cerrada.');
  }

  async cancel(): Promise<void> {
    if (!this.canWrite) return;
    if (this.cancelReason.trim().length < this.reasonMin) {
      this.cancelError = reasonTooShortMessage();
      return;
    }
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar anulación de la nómina',
      message: 'La nómina quedará anulada y no se podrá reactivar.',
      detail: 'Corregirla exige crear otra: la anulada permanece en el '
        + 'historial tal como está.',
      confirmLabel: 'Anular nómina',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.cancelError = '';
    this.working = 'cancel';
    this.api.cancelPayroll(this.periodId, { reason: this.cancelReason.trim() })
      .pipe(finalize(() => {
        this.working = '';
        this.cdr.detectChanges();
      }))
      .subscribe({
        next: (detail) => {
          this.detail = detail;
          this.showCancel = false;
          this.cancelReason = '';
          this.toast.success('Nómina anulada. Queda el registro de por qué.');
        },
        error: (error: unknown) => {
          this.cancelError = apiErrorMessage(error, 'No pudimos anular la nómina.');
        }
      });
  }

  openCancelDialog(): void {
    this.cancelReason = '';
    this.cancelError = '';
    this.showCancel = true;
    // Renderizar el diálogo antes de enfocar su campo obligatorio.
    this.cdr.detectChanges();
    this.cancelReasonInput?.nativeElement.focus();
  }

  /** El Excel trae el período completo, no los renglones de la pantalla. */
  exportXlsx(): void {
    this.downloading = 'xlsx';
    this.api.exportPayroll(this.periodId).pipe(
      finalize(() => {
        this.downloading = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (blob) => {
        this.browserFiles.download(
          blob, `nomina-${this.detail?.period.code ?? 'periodo'}.xlsx`
        );
      },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No pudimos exportar la nómina.'));
      }
    });
  }

  downloadPayslip(item: PayrollItem): void {
    this.downloading = item.id;
    this.api.payslipPdf(this.periodId, item.id).pipe(
      finalize(() => {
        this.downloading = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (blob) => {
        this.browserFiles.download(
          blob, `volante-${this.employeeCode(item) || item.id}.pdf`
        );
      },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No pudimos generar el volante.'));
      }
    });
  }

  toggle(itemId: string): void {
    if (this.expanded.has(itemId)) this.expanded.delete(itemId);
    else this.expanded.add(itemId);
  }

  isExpanded(itemId: string): boolean { return this.expanded.has(itemId); }

  earnings(item: PayrollItem) {
    return (item.lines ?? []).filter((line) => line.kind === 'EARNING');
  }
  deductions(item: PayrollItem) {
    return (item.lines ?? []).filter((line) => line.kind === 'DEDUCTION');
  }

  basisDescription(line: PayrollLine): string {
    const basis = line.basisSnapshot;
    if (!basis) return '';
    const included = basis.includedEarnings
      .filter((earning) => Number(earning.amount) !== 0)
      .map((earning) => `${earning.label}: ${this.money(Number(earning.amount))}`)
      .join(' + ') || 'sin ingresos incluidos';
    const excluded = basis.excludedDeductions
      .filter((deduction) => Number(deduction.amount) !== 0)
      .map((deduction) => `${deduction.label}: ${this.money(Number(deduction.amount))}`)
      .join(' + ');
    return `Base ${this.money(Number(basis.baseAfterCap))}: ${included}`
      + (excluded ? `; deducciones restadas: ${excluded}` : '');
  }

  /** Datos del empleado **tal como estaban al calcular**, no los de hoy. */
  employeeName(item: PayrollItem): string {
    return item.employeeSnapshot?.fullName ?? 'Empleado';
  }
  employeeCode(item: PayrollItem): string {
    return item.employeeSnapshot?.employeeCode ?? '';
  }
  position(item: PayrollItem): string {
    return item.employeeSnapshot?.position ?? '';
  }

  statusLabel(value: string): string { return payrollStatusLabel(value); }
  money(amount: number): string {
    return formatMoney(amount, this.currency, 2);
  }
}
