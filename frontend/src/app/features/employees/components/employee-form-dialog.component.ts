import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { DraftStorageService } from '../../../shared/services/draft-storage.service';
import { FormDraftSession } from '../../../shared/services/form-draft';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { DraftBannerComponent } from '../../../shared/ui/draft-banner.component';
import { ValidationFocusDirective } from '../../../shared/ui/validation-focus.directive';
import { FormErrorSummaryComponent } from '../../../shared/ui/form-error-summary.component';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AmountInputDirective } from '../../../shared/ui/amount-input.directive';
import { InputMaskDirective } from '../../../shared/ui/input-mask.directive';
import { formatIdentityDocument } from '../../../shared/utils/input-mask';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { EmployeesApiService } from '../data-access/employees-api.service';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';
import type { Employee, EmployeeForm } from '../models/employees.models';
import {
  CONTRACT_TYPE_LABELS,
  PAY_FREQUENCY_LABELS,
  createEmptyEmployeeForm,
  employeeFormError,
  employeePayload,
  employeeToForm
} from '../domain/employees-page.logic';

/**
 * Alta y edición del expediente.
 *
 * En edición **el salario no aparece**: tiene su propia acción, su propio
 * permiso y exige motivo. Mezclarlo aquí haría que un cambio de teléfono y
 * una subida de sueldo quedaran registrados igual.
 */
@Component({
  selector: 'app-employee-form-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective, UnsavedChangesDirective, DraftBannerComponent, ValidationFocusDirective, FormErrorSummaryComponent, CommonModule, FormsModule, IconComponent, ModuleWriteAccessDirective, AmountInputDirective, InputMaskDirective],
  templateUrl: './employee-form-dialog.component.html'
})
export class EmployeeFormDialogComponent implements OnInit {
  private readonly api = inject(EmployeesApiService);
  private readonly session = inject(SessionService);
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() employee: Employee | null = null;
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly saved = new EventEmitter<string>();

  readonly icons = { X };
  readonly contractTypes = Object.entries(CONTRACT_TYPE_LABELS)
    .map(([value, label]) => ({ value, label }));
  readonly payFrequencies = Object.entries(PAY_FREQUENCY_LABELS)
    .map(([value, label]) => ({ value, label }));

  form: EmployeeForm = createEmptyEmployeeForm();
  saving = false;
  submitted = false;
  error = '';

  get editing(): boolean { return this.employee !== null; }
  get title(): string {
    return this.editing ? 'Editar empleado' : 'Nuevo empleado';
  }
  /** El sueldo solo se pide al dar de alta, y solo si puede verlo. */
  get showSalary(): boolean {
    return !this.editing && this.session.hasPermission('employees.salary.view');
  }
  get baseSalaryInvalid(): boolean {
    return this.form.baseSalary === null
      || !Number.isFinite(this.form.baseSalary)
      || this.form.baseSalary <= 0;
  }

  onBaseSalaryChange(): void {
    if (!this.baseSalaryInvalid && this.error === 'Ingresa un salario base mayor que cero.') {
      this.error = '';
    }
  }

  private readonly unsaved = inject(UnsavedChangesService);
  /** Solo el alta guarda borrador: editar parte de datos ya guardados. */
  private readonly draft = new FormDraftSession<EmployeeForm & Record<string, unknown>>(inject(DraftStorageService), 'employee');
  get recoveredDraftAge(): string { return this.editing ? '' : this.draft.recoveredAge; }

  ngOnInit(): void {
    const currency = this.session.session()?.organization.currency ?? 'DOP';
    this.form = this.employee
      ? employeeToForm(this.employee, currency)
      : this.draft.open(createEmptyEmployeeForm(currency) as EmployeeForm & Record<string, unknown>);
    this.form.documentNumber = formatIdentityDocument(this.form.documentNumber, this.form.documentType);
  }

  saveDraft(): void {
    if (!this.editing) this.draft.save(this.form as EmployeeForm & Record<string, unknown>);
  }

  discardDraft(): void {
    this.draft.discard();
    this.form = createEmptyEmployeeForm(this.session.session()?.organization.currency ?? 'DOP');
  }

  /** Con cambios se pregunta antes de cerrar; sin cambios, se cierra. */
  async requestClose(): Promise<void> {
    if (this.saving) return;
    if (await this.unsaved.confirmDiscard('los datos del empleado')) this.closed.emit();
  }

  save(): void {
    if (!this.session.canWriteModule('employees')) return;
    this.submitted = true;
    this.error = employeeFormError(this.form);
    if (this.error) return;
    if (this.showSalary && this.baseSalaryInvalid) {
      this.error = 'Ingresa un salario base mayor que cero.';
      return;
    }
    this.saving = true;
    const payload = employeePayload(this.form, this.editing ? 'edit' : 'create');
    // Formatear para mostrar no debe reescribir un documento histórico sin cambios.
    if (this.employee && this.form.documentType === this.employee.documentType
      && this.form.documentNumber === formatIdentityDocument(this.employee.documentNumber, this.employee.documentType)) {
      payload['documentNumber'] = this.employee.documentNumber ?? '';
    }
    const request = this.editing
      ? this.api.updateEmployee(this.employee!.id, payload)
      : this.api.createEmployee(payload);
    request.pipe(finalize(() => {
      this.saving = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        if (!this.editing) this.draft.completed();
        this.saved.emit(
          this.editing ? 'Expediente actualizado.' : 'Empleado registrado.'
        );
      },
      error: (error: unknown) => {
        this.error = apiErrorMessage(error, 'No pudimos guardar el expediente.');
      }
    });
  }

  backdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) void this.requestClose();
  }
}
