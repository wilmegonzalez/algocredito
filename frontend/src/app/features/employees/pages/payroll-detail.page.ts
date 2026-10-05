import { AppDatePipe } from '../../../shared/format/format.pipes';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute} from '@angular/router';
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
import type { PayrollItem, PayrollPeriodDetail } from '../models/payroll.models';
import { payrollStatusLabel } from '../domain/employees-page.logic';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';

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
    CommonModule, FormsModule, IconComponent, StatusBadgeComponent,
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

  private periodId = '';

  get currency(): string {
    return this.detail?.period.currency
      ?? this.session.session()?.organization.currency ?? 'DOP';
  }
  get canWrite(): boolean { return this.session.canWriteModule('payroll'); }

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
    this.api.payrollPeriod(this.periodId).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (detail) => { this.detail = detail; },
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
        this.toast.success(message);
      },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No pudimos completar la acción.'));
      }
    });
  }

  calculate(): void {
    this.run(
      'calculate',
      this.api.calculatePayroll(this.periodId),
      'Nómina calculada. Revísala antes de aprobar.'
    );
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
