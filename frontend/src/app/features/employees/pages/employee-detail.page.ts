import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute} from '@angular/router';
import { finalize, forkJoin, of } from 'rxjs';
import {
  LucideArrowLeft as ArrowLeft,
  LucideBanknote as Banknote,
  LucideFileText as FileText,
  LucideHandCoins as HandCoins,
  LucideHistory as History,
  LucidePencil as Pencil,
  LucideUpload as Upload,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AmountInputDirective } from '../../../shared/ui/amount-input.directive';
import { formatIdentityDocument } from '../../../shared/utils/input-mask';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { formatMoney } from '../../../shared/utils/currency';
import { REASON_MIN_LENGTH, reasonTooShortMessage } from '../../../shared/utils/reason';
import { EmployeesApiService } from '../data-access/employees-api.service';
import type {
  Employee,
  EmployeeAdvance,
  EmployeeDocument,
  EmployeeHistoryEntry
} from '../models/employees.models';
import {
  contractTone,
  contractTypeLabel,
  employeeStatusLabel,
  payFrequencyLabel
} from '../domain/employees-page.logic';
import { EmployeeFormDialogComponent } from '../components/employee-form-dialog.component';
import { ConfirmationService } from '../../../core/confirmation.service';

type Tab = 'FICHA' | 'HISTORIAL' | 'DOCUMENTOS' | 'ADELANTOS';

/** Etiquetas del historial: el código interno no dice nada a quien lo lee. */
const CHANGE_LABELS: Readonly<Record<string, string>> = {
  HIRED: 'Alta', POSITION: 'Cambio de cargo', SALARY: 'Cambio de salario',
  BRANCH: 'Cambio de sucursal', DEPARTMENT: 'Cambio de área',
  CONTRACT: 'Cambio de contrato', STATUS: 'Cambio de estado',
  TERMINATED: 'Baja', REHIRED: 'Reincorporación'
};

const DOCUMENT_TYPES = [
  { value: 'CONTRACT', label: 'Contrato' },
  { value: 'IDENTITY', label: 'Identificación' },
  { value: 'RESUME', label: 'Currículum' },
  { value: 'CERTIFICATE', label: 'Certificado' },
  { value: 'MEDICAL', label: 'Certificado médico' },
  { value: 'PERFORMANCE', label: 'Evaluación' },
  { value: 'TERMINATION', label: 'Documento de salida' },
  { value: 'OTHER', label: 'Otro' }
];

@Component({
  standalone: true,
  imports: [EmptyStateComponent, AppDatePipe, PageHeaderComponent, 
    CommonModule, FormsModule, IconComponent, StatusBadgeComponent,
    EmployeeFormDialogComponent, AmountInputDirective
  ],
  templateUrl: './employee-detail.page.html',
  styleUrl: './employee-detail.page.scss'
})
export class EmployeeDetailPage implements OnInit {
  private readonly api = inject(EmployeesApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly route = inject(ActivatedRoute);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly icons = {
    ArrowLeft, Banknote, FileText, HandCoins, History, Pencil, Upload, X
  };
  readonly documentTypes = DOCUMENT_TYPES;
  readonly reasonMin = REASON_MIN_LENGTH;

  employee: Employee | null = null;
  history: EmployeeHistoryEntry[] = [];
  documents: EmployeeDocument[] = [];
  advances: EmployeeAdvance[] = [];
  tab: Tab = 'FICHA';
  loading = true;
  loadError = '';
  showEdit = false;

  /* Cambio de salario */
  showSalary = false;
  salaryForm = { baseSalary: null as number | null, effectiveOn: '', reason: '' };
  salaryError = '';

  /* Baja y reincorporación */
  showTermination = false;
  terminationForm = { terminatedOn: '', reason: '' };
  terminationError = '';

  /* Documentos */
  documentForm = { documentType: 'CONTRACT', title: '' };
  selectedFile: File | null = null;
  uploading = false;
  documentError = '';

  /* Adelantos */
  showAdvance = false;
  advanceForm = {
    grantedOn: '', amount: null as number | null, installments: 1, reason: ''
  };
  advanceError = '';

  working = false;
  private employeeId = '';

  get canEdit(): boolean { return this.session.hasPermission('employees.edit'); }
  get canSeeSalary(): boolean {
    return this.session.hasPermission('employees.salary.view');
  }
  get canManageSalary(): boolean {
    return this.session.hasPermission('employees.salary.manage');
  }
  get canTerminate(): boolean {
    return this.session.hasPermission('employees.terminate');
  }
  get canSeeDocuments(): boolean {
    return this.session.hasPermission('employees.documents.view');
  }
  get canUpload(): boolean {
    return this.session.hasPermission('employees.documents.upload');
  }
  get canManageAdvances(): boolean {
    return this.session.hasPermission('employees.advances.manage');
  }
  get currency(): string {
    return this.employee?.currency
      ?? this.session.session()?.organization.currency ?? 'DOP';
  }
  get documentNumber(): string {
    return formatIdentityDocument(this.employee?.documentNumber, this.employee?.documentType ?? '') || '—';
  }

  ngOnInit(): void {
    this.employeeId = this.route.snapshot.paramMap.get('id') ?? '';
    this.load();
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    /*
     * Las cuatro fuentes se piden juntas, pero **solo las que esta persona
     * puede ver**: pedir documentos sin permiso devolvería 403 y dejaría la
     * pantalla entera en error por una pestaña que ni se iba a mostrar.
     */
    forkJoin({
      employee: this.api.employee(this.employeeId),
      history: this.api.history(this.employeeId),
      documents: this.canSeeDocuments
        ? this.api.documents(this.employeeId) : of([] as EmployeeDocument[]),
      advances: this.canManageAdvances
        ? this.api.advances(this.employeeId) : of([] as EmployeeAdvance[])
    }).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (data) => {
        this.employee = data.employee;
        this.history = data.history;
        this.documents = data.documents;
        this.advances = data.advances;
      },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar el expediente.');
      }
    });
  }

  setTab(tab: Tab): void { this.tab = tab; }

  onSaved(message: string): void {
    this.showEdit = false;
    this.toast.success(message);
    this.load();
  }

  openSalary(): void {
    this.salaryForm = {
      baseSalary: this.employee?.baseSalary ?? null,
      effectiveOn: '', reason: ''
    };
    this.salaryError = '';
    this.showSalary = true;
  }

  saveSalary(): void {
    if (this.salaryForm.baseSalary === null || this.salaryForm.baseSalary < 0) {
      this.salaryError = 'Indica el nuevo salario.';
      return;
    }
    if (!this.salaryForm.effectiveOn) {
      this.salaryError = 'Indica desde cuándo aplica.';
      return;
    }
    if (this.salaryForm.reason.trim().length < this.reasonMin) {
      this.salaryError = reasonTooShortMessage();
      return;
    }
    this.working = true;
    this.api.changeSalary(this.employeeId, {
      baseSalary: this.salaryForm.baseSalary,
      currency: this.currency,
      effectiveOn: this.salaryForm.effectiveOn,
      reason: this.salaryForm.reason.trim()
    }).pipe(finalize(() => { this.working = false; })).subscribe({
      next: () => {
        this.showSalary = false;
        // Las nóminas ya cerradas no se mueven: guardan su propia copia.
        this.toast.success('Salario actualizado. Las nóminas cerradas no cambian.');
        this.load();
      },
      error: (error: unknown) => {
        this.salaryError = apiErrorMessage(error, 'No pudimos cambiar el salario.');
      }
    });
  }

  openTermination(): void {
    this.terminationForm = { terminatedOn: '', reason: '' };
    this.terminationError = '';
    this.showTermination = true;
  }

  terminate(): void {
    if (!this.terminationForm.terminatedOn) {
      this.terminationError = 'Indica la fecha de salida.';
      return;
    }
    if (this.terminationForm.reason.trim().length < this.reasonMin) {
      this.terminationError = reasonTooShortMessage();
      return;
    }
    this.working = true;
    this.api.terminate(this.employeeId, {
      terminatedOn: this.terminationForm.terminatedOn,
      reason: this.terminationForm.reason.trim()
    }).pipe(finalize(() => { this.working = false; })).subscribe({
      next: () => {
        this.showTermination = false;
        this.toast.success('Baja registrada. El expediente se conserva.');
        this.load();
      },
      error: (error: unknown) => {
        this.terminationError = apiErrorMessage(error, 'No pudimos registrar la baja.');
      }
    });
  }

  async reactivate(): Promise<void> {
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar reactivación',
      message: 'El empleado vuelve a estar activo.',
      detail: 'Volverá a entrar en las nóminas que se calculen a partir de '
        + 'ahora.',
      confirmLabel: 'Reactivar'
    });
    if (!confirmado) return;
    this.working = true;
    this.api.reactivate(this.employeeId, { reason: 'Reincorporación.' })
      .pipe(finalize(() => { this.working = false; }))
      .subscribe({
        next: () => {
          this.toast.success('Empleado reincorporado.');
          this.load();
        },
        error: (error: unknown) => {
          this.toast.error(apiErrorMessage(error, 'No pudimos reincorporarlo.'));
        }
      });
  }

  pickFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.selectedFile = input.files?.[0] ?? null;
    // El nombre del archivo es un título de partida razonable.
    if (this.selectedFile && !this.documentForm.title) {
      this.documentForm.title = this.selectedFile.name.replace(/\.[^.]+$/, '');
    }
  }

  upload(): void {
    if (!this.selectedFile) {
      this.documentError = 'Elige un archivo.';
      return;
    }
    if (this.documentForm.title.trim().length < 3) {
      this.documentError = 'Ponle un título al documento.';
      return;
    }
    this.documentError = '';
    this.uploading = true;
    this.api.uploadDocument(this.employeeId, this.selectedFile, {
      documentType: this.documentForm.documentType,
      title: this.documentForm.title.trim()
    }).pipe(finalize(() => {
      this.uploading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.selectedFile = null;
        this.documentForm = { documentType: 'CONTRACT', title: '' };
        this.toast.success('Documento guardado.');
        this.load();
      },
      error: (error: unknown) => {
        this.documentError = apiErrorMessage(error, 'No pudimos subir el documento.');
      }
    });
  }

  openAdvance(): void {
    this.advanceForm = {
      grantedOn: '', amount: null, installments: 1, reason: ''
    };
    this.advanceError = '';
    this.showAdvance = true;
  }

  async grantAdvance(): Promise<void> {
    if (!this.advanceForm.grantedOn) {
      this.advanceError = 'Indica la fecha del adelanto.';
      return;
    }
    if (!this.advanceForm.amount || this.advanceForm.amount <= 0) {
      this.advanceError = 'Indica el importe.';
      return;
    }
    if (this.advanceForm.reason.trim().length < this.reasonMin) {
      this.advanceError = reasonTooShortMessage();
      return;
    }
    /*
     * Un adelanto entrega dinero hoy y lo descuenta de nóminas futuras. No es
     * un borrador: en cuanto se registra, la nómina lo va a cobrar.
     */
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar adelanto',
      message: `Se entregarán ${this.money(this.advanceForm.amount)} `
        + `a descontar en ${this.advanceForm.installments} `
        + `nómina${this.advanceForm.installments === 1 ? '' : 's'}.`,
      detail: 'Queda registrado y se descuenta automáticamente al cerrar cada '
        + 'nómina.',
      confirmLabel: 'Registrar adelanto'
    });
    if (!confirmado) return;
    this.working = true;
    this.api.grantAdvance({
      employeeId: this.employeeId,
      grantedOn: this.advanceForm.grantedOn,
      amount: this.advanceForm.amount,
      currency: this.currency,
      installments: this.advanceForm.installments,
      reason: this.advanceForm.reason.trim()
    }).pipe(finalize(() => { this.working = false; })).subscribe({
      next: () => {
        this.showAdvance = false;
        this.toast.success('Adelanto registrado. Se descontará por nómina.');
        this.load();
      },
      error: (error: unknown) => {
        this.advanceError = apiErrorMessage(error, 'No pudimos registrar el adelanto.');
      }
    });
  }

  changeLabel(value: string): string { return CHANGE_LABELS[value] ?? value; }
  statusLabel(value: string): string { return employeeStatusLabel(value); }
  contractLabel(value: string): string { return contractTypeLabel(value); }
  frequencyLabel(value: string | undefined): string {
    return value ? payFrequencyLabel(value) : '—';
  }
  documentTypeLabel(value: string): string {
    return DOCUMENT_TYPES.find((item) => item.value === value)?.label ?? value;
  }
  money(amount: number | undefined | null): string {
    return formatMoney(amount ?? 0, this.currency, 2);
  }
  contractBadge(): 'DANGER' | 'WARNING' | 'NEUTRAL' {
    return contractTone(this.employee?.contractDaysRemaining ?? null);
  }
  /** Tamaño legible: «2,4 MB» dice más que «2517312». */
  fileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
}
