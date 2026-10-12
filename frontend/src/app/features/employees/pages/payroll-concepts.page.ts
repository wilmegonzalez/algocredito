import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import {
  LucidePlus as Plus,
  LucideSettings2 as Settings2,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { formatMoney } from '../../../shared/utils/currency';
import { EmployeesApiService } from '../data-access/employees-api.service';
import {
  CALCULATION_LABELS,
  bracketsAfterAdd,
  bracketsAfterRemove,
  bracketsWarnings,
  conceptFormFrom,
  conceptPayload,
  conceptValidationError,
  createEmptyConceptForm,
  createInitialBrackets,
  previewScaleForMonthlySalary,
  suggestedFixedFor,
  usesBaseCap,
  usesBrackets
} from '../domain/payroll-brackets.logic';
import type { ScalePreview } from '../domain/payroll-brackets.logic';
import type {
  PayrollCalculation,
  PayrollConcept,
  PayrollConceptForm
} from '../models/payroll.models';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';

/**
 * Conceptos de nómina.
 *
 * **El sistema no trae ninguna tasa fiscal escrita.** Ni TSS, ni AFP, ni ISR.
 * La razón no es pereza: esas tasas cambian por ley, difieren por tipo de
 * contrato y no son las mismas fuera del país. Un número cableado se
 * convierte en un error silencioso el día que cambia.
 *
 * Aquí la empresa define sus conceptos y el sistema aporta el mecanismo.
 */
/**
 * Cuánto puede desviarse el importe fijo del acumulado antes de avisar.
 *
 * Un peso de diferencia es el redondeo de una tabla oficial. Más que eso
 * suele ser un dígito de menos al teclear.
 */
const TOLERANCIA_IMPORTE_FIJO = 1;

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, PageHeaderComponent, ModuleWriteAccessDirective],
  templateUrl: './payroll-concepts.page.html',
  styleUrl: './payroll-concepts.page.scss'
})
export class PayrollConceptsPage implements OnInit {
  private readonly api = inject(EmployeesApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly icons = { Plus, Settings2, X };
  readonly calculations = Object.entries(CALCULATION_LABELS)
    .map(([value, label]) => ({ value, label }));

  concepts: PayrollConcept[] = [];
  loading = true;
  loadError = '';
  showForm = false;
  editing: PayrollConcept | null = null;
  form: PayrollConceptForm = this.emptyForm();
  formError = '';
  saving = false;

  get canManage(): boolean {
    return this.session.hasPermission('payroll.concepts.manage');
  }
  get mayManage(): boolean {
    return this.session.hasRolePermission('payroll.concepts.manage');
  }
  get currency(): string {
    return this.session.session()?.organization.currency ?? 'DOP';
  }
  get earnings(): PayrollConcept[] {
    return this.concepts.filter((concept) => concept.kind === 'EARNING');
  }
  get deductions(): PayrollConcept[] {
    return this.concepts.filter((concept) => concept.kind === 'DEDUCTION');
  }
  get baseEarningOptions(): Array<{ code: string; name: string; isActive: boolean }> {
    return [
      { code: 'BASE_SALARY', name: 'Salario ordinario', isActive: true },
      ...this.earnings.map((concept) => ({
        code: concept.code,
        name: concept.name,
        isActive: concept.isActive
      }))
    ];
  }

  ngOnInit(): void { this.load(); }

  private emptyForm(): PayrollConceptForm {
    return createEmptyConceptForm();
  }

  /** true cuando el concepto se calcula con una escala por tramos. */
  get isScale(): boolean { return usesBrackets(this.form.calculation); }
  /** true cuando tiene sentido un techo de cotización sobre la base. */
  get hasBaseCap(): boolean { return usesBaseCap(this.form.calculation); }
  get bracketWarnings(): string[] {
    return this.isScale ? bracketsWarnings(this.form.brackets) : [];
  }

  /**
   * Al elegir «escala por tramos» se propone el primero, que arranca en cero.
   * Al salir de ella los tramos se conservan por si vuelve: perderlos por
   * tocar un desplegable obligaría a reescribir cuatro filas.
   */
  onCalculationChange(): void {
    if (this.isScale && this.form.brackets.length === 0) {
      this.form.brackets = createInitialBrackets();
    }
    if (this.form.calculation === 'MANUAL') this.form.appliesByDefault = false;
    this.formError = '';
  }

  onKindChange(): void {
    if (this.form.kind !== 'DEDUCTION') this.form.customBaseEnabled = false;
    this.formError = '';
  }

  toggleBaseEarning(code: string, checked: boolean): void {
    const selected = new Set(this.form.baseIncludeEarningCodes);
    if (checked) selected.add(code);
    else selected.delete(code);
    this.form.baseIncludeEarningCodes = [...selected];
  }

  addBracket(): void {
    this.form.brackets = bracketsAfterAdd(this.form.brackets);
  }

  removeBracket(indice: number): void {
    this.form.brackets = bracketsAfterRemove(this.form.brackets, indice);
  }

  /**
   * Aviso cuando el importe fijo no encaja con el tramo anterior.
   *
   * Antes esto era un botón que decía «Usar 31216.35» y lo escribía en el
   * campo. Era un mal consejo: las tablas oficiales publican importes
   * redondeados —la del ISR dominicano dice 31,216.00 y 79,776.00— y el botón
   * empujaba a sustituir la cifra de la ley por una calculada. Ahora solo
   * avisa, y solo cuando la diferencia es lo bastante grande como para ser un
   * error de tecleo y no un redondeo del legislador.
   */
  fixedMismatch(indice: number): string {
    const sugerido = suggestedFixedFor(this.form.brackets, indice);
    const actual = Number(this.form.brackets[indice]?.fixed ?? 0);
    if (sugerido === null) return '';
    const diferencia = Math.abs(sugerido - actual);
    if (diferencia <= TOLERANCIA_IMPORTE_FIJO) return '';
    return `Encadenando los tramos anteriores daría ${this.money(sugerido)}. `
      + 'Si tu tabla oficial dice otra cosa, manda la tabla.';
  }

  /**
   * Comprobación de la escala sobre un sueldo mensual.
   *
   * Se pide el sueldo del mes y no «una base» porque es como se piensa un
   * sueldo. Con la escala anual, quien escribía 110,000 leía «Retendría
   * RD$ 0.00 por año»: cierto para 110,000 al año, y engañoso para quien
   * hablaba de su sueldo mensual.
   */
  previewBase: number | null = null;
  get preview(): ScalePreview {
    if (!this.isScale) {
      return {
        base: 0, amount: 0, monthlyAmount: 0, bracket: null, exemptPortion: 0
      };
    }
    return previewScaleForMonthlySalary(
      this.form.brackets, this.form.bracketPeriod, Number(this.previewBase ?? 0)
    );
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.api.concepts().pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (concepts) => { this.concepts = concepts; },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar los conceptos.');
      }
    });
  }

  openCreate(): void {
    if (!this.canManage) return;
    this.editing = null;
    this.form = this.emptyForm();
    this.formError = '';
    this.showForm = true;
  }

  openEdit(concept: PayrollConcept): void {
    if (!this.canManage) return;
    this.editing = concept;
    this.form = conceptFormFrom(concept);
    this.formError = '';
    this.showForm = true;
  }

  /**
   * Deja de aplicar un concepto, o vuelve a aplicarlo.
   *
   * No existe «Eliminar» y no es un olvido. Las nóminas ya calculadas guardan
   * una copia del concepto tal como estaba; borrarlo dejaría una retención
   * pasada sin nada que la explique. Desactivarlo deja de aplicarlo de aquí en
   * adelante y conserva el historial intacto.
   *
   * Sirve además para el caso contrario: si mañana se deroga un impuesto, se
   * desactiva y las nóminas viejas siguen cuadrando.
   */
  async toggleActive(concept: PayrollConcept): Promise<void> {
    if (!this.canManage) return;
    const desactivando = concept.isActive;
    const confirmado = await this.confirmation.ask({
      title: desactivando ? 'Desactivar el concepto' : 'Reactivar el concepto',
      message: desactivando
        ? `${concept.name} dejará de aplicarse en las próximas nóminas. `
          + 'Las ya calculadas no cambian: guardan su copia.'
        : `${concept.name} volverá a aplicarse en las próximas nóminas.`,
      confirmLabel: desactivando ? 'Desactivar' : 'Reactivar'
    });
    if (!confirmado) return;
    this.saving = true;
    this.api.updateConcept(concept.id, { isActive: !concept.isActive })
      .pipe(finalize(() => { this.saving = false; }))
      .subscribe({
        next: () => {
          this.toast.success(
            desactivando ? 'Concepto desactivado.' : 'Concepto reactivado.'
          );
          this.load();
        },
        error: (error: unknown) => {
          this.toast.error(
            apiErrorMessage(error, 'No pudimos cambiar el estado del concepto.')
          );
        }
      });
  }

  save(): void {
    if (!this.canManage) return;
    this.formError = this.validate();
    if (this.formError) return;
    this.saving = true;
    const payload = conceptPayload(this.form);
    const request = this.editing
      ? this.api.updateConcept(this.editing.id, payload)
      : this.api.createConcept(payload);
    request.pipe(finalize(() => { this.saving = false; })).subscribe({
      next: () => {
        this.showForm = false;
        this.toast.success(
          this.editing ? 'Concepto actualizado.' : 'Concepto creado.'
        );
        this.load();
      },
      error: (error: unknown) => {
        this.formError = apiErrorMessage(error, 'No pudimos guardar el concepto.');
      }
    });
  }

  /** El servidor valida lo mismo; esto evita ir y volver por nada. */
  private validate(): string {
    return conceptValidationError(this.form);
  }

  /**
   * Siembra los conceptos de un país.
   *
   * Los que ya existen con el mismo código no se tocan: si la empresa ya
   * ajustó su ISR, volver a aplicar la plantilla no puede revertírselo.
   */
  async applyPreset(): Promise<void> {
    if (!this.canManage) return;
    if (this.saving) return;
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar plantilla de conceptos',
      message: 'Se aplicará la plantilla sobre los conceptos de nómina.',
      detail: 'Afecta a cómo se calculan las próximas nóminas de toda la '
        + 'empresa.',
      confirmLabel: 'Aplicar plantilla',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.saving = true;
    this.api.applyConceptPreset('DO').pipe(
      finalize(() => { this.saving = false; this.cdr.detectChanges(); })
    ).subscribe({
      next: (resultado) => {
        this.toast.success(
          resultado.created.length
            ? `Se agregaron ${resultado.created.join(', ')}. `
              + 'Confirma las cifras con la DGII y la TSS antes de liquidar.'
            : 'Los conceptos de la plantilla ya existían; no se cambió ninguno.'
        );
        this.load();
      },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(error, 'No pudimos aplicar la plantilla.');
      }
    });
  }

  backdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.showForm = false;
  }

  calculationLabel(value: string): string {
    return CALCULATION_LABELS[value as PayrollCalculation] ?? value;
  }

  money(value: number): string {
    return formatMoney(value, this.currency, 2);
  }

  /** El valor se lee distinto según el mecanismo: 5 % no es RD$ 5. */
  valueLabel(concept: PayrollConcept): string {
    if (concept.calculation === 'PERCENT_OF_BASE'
      || concept.calculation === 'PERCENT_OF_GROSS') {
      return `${concept.value} %`;
    }
    if (concept.calculation === 'MANUAL') return 'Variable';
    if (concept.calculation === 'PROGRESSIVE_SCALE') {
      const tramos = concept.brackets?.length ?? 0;
      return tramos === 1 ? 'Un tramo' : `${tramos} tramos`;
    }
    return formatMoney(concept.value, this.currency, 2);
  }

  capLabel(concept: PayrollConcept): string {
    return concept.capAmount === null
      ? '—' : formatMoney(concept.capAmount, this.currency, 2);
  }
}
