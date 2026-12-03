import { ProductPartyEligibilityComponent } from '../components/product-party-eligibility.component';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import {
  LucideLandmark as Landmark,
  LucidePencil as Pencil,
  LucidePlus as Plus,
  LucideX as X
} from '@lucide/angular';
import { finalize } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import type { LoanFrequency, LoanProduct } from '../models/loans.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { formatMoney } from '../../../shared/utils/currency';
import { LoansApiService } from '../data-access/loans-api.service';
import {
  LOAN_PRODUCT_DEACTIVATION_REASON,
  LOAN_PRODUCT_CHARGE_CATEGORIES,
  LOAN_PRODUCT_FREQUENCIES,
  createEmptyLoanProductForm,
  createLoanProductForm,
  loanProductApiErrorMessage,
  loanProductChargesValidationError,
  loanProductFormValidationError,
  loanProductFrequenciesAfterToggle,
  loanProductFrequencyLabel,
  loanProductPayload,
  loanProductRateRangeError,
  loanProductsAfterDeactivate,
  loanProductsAfterSave,
} from '../domain/loan-products-page.logic';
import type { LoanProductForm } from '../domain/loan-products-page.types';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  standalone: true,
  imports: [ProductPartyEligibilityComponent, UnsavedChangesDirective, PageHeaderComponent, CommonModule, FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './loan-products.page.html',
  styleUrl: './loan-products.page.scss'
})
export class LoanProductsPage implements OnInit {
  private readonly loansApi = inject(LoansApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly unsaved = inject(UnsavedChangesService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly cdr = inject(ChangeDetectorRef);

  /** Tipos de cargo, con el nombre que se lee y el código que se guarda. */
  readonly chargeKinds = [
    { value: 'FIXED' as const, label: 'Monto fijo' },
    { value: 'PERCENT' as const, label: 'Porcentaje del capital' }
  ];

  /** Clases de cargo (140): cada una se contabiliza según la política de la empresa. */
  readonly chargeCategories = LOAN_PRODUCT_CHARGE_CATEGORIES;

  addCharge(): void {
    this.model.charges = [
      ...this.model.charges, { name: '', kind: 'FIXED', value: 0, category: 'OTHER' }
    ];
  }

  removeCharge(index: number): void {
    this.model.charges = this.model.charges.filter((_, i) => i !== index);
  }

  addGuarantee(): void {
    this.model.guarantees = [
      ...this.model.guarantees, { code: '', label: '', minimum: 1 }
    ];
  }

  removeGuarantee(index: number): void {
    this.model.guarantees = this.model.guarantees.filter((_, i) => i !== index);
  }

  addDocument(): void {
    this.model.documents = [
      ...this.model.documents, { code: '', label: '', minimum: 1 }
    ];
  }

  removeDocument(index: number): void {
    this.model.documents = this.model.documents.filter((_, i) => i !== index);
  }
  readonly icons = { Landmark, Pencil, Plus, X };
  readonly frequencies = LOAN_PRODUCT_FREQUENCIES;
  products: LoanProduct[] = [];
  loading = true;
  error = '';
  formError = '';
  saving = false;
  showForm = false;
  editing: LoanProduct | null = null;
  model: LoanProductForm = createEmptyLoanProductForm();

  get canManage(): boolean {
    return this.session.hasPermission('loan-products.manage');
  }

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading = true;
    this.loansApi.loanProducts(true).pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (products) => { this.products = products; },
      error: (error) => {
        this.error = loanProductApiErrorMessage(
          error,
          'No pudimos cargar productos.'
        );
      }
    });
  }

  openCreate(): void {
    this.editing = null;
    this.model = createEmptyLoanProductForm();
    this.formError = '';
    this.showForm = true;
  }

  openEdit(product: LoanProduct): void {
    this.editing = product;
    this.model = createLoanProductForm(product);
    this.formError = '';
    this.showForm = true;
  }

  close(): void {
    if (!this.saving) this.showForm = false;
  }

  toggleFrequency(value: LoanFrequency, checked: boolean): void {
    this.model.allowedFrequencies = loanProductFrequenciesAfterToggle(
      this.model.allowedFrequencies,
      value,
      checked
    );
  }

  get rateRangeError(): string {
    return loanProductRateRangeError(this.model);
  }

  save(form: NgForm): void {
    const validationError = loanProductFormValidationError(
      form.invalid,
      this.model,
      this.saving
    );
    if (validationError) {
      form.control.markAllAsTouched();
      this.formError = validationError;
      return;
    }
    // El rango se comprueba aquí para explicar el problema junto al campo.
    // El backend lo rechaza igual: esto solo ahorra el viaje.
    const rangeError = loanProductRateRangeError(this.model);
    if (rangeError) {
      this.formError = rangeError;
      return;
    }
    const charges = this.model.charges
      .filter((charge) => charge.name.trim())
      .map((charge) => ({
        name: charge.name.trim(),
        kind: charge.kind,
        value: Number(charge.value),
        category: charge.category ?? 'OTHER'
      }));
    const chargesError = loanProductChargesValidationError(charges);
    if (chargesError) {
      this.formError = chargesError;
      return;
    }
    const body = loanProductPayload(this.model, this.editing, charges);
    this.saving = true;
    const request = this.editing
      ? this.loansApi.updateLoanProduct(this.editing.id, body)
      : this.loansApi.createLoanProduct(body);
    request.pipe(finalize(() => {
      this.saving = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (product) => {
        this.products = loanProductsAfterSave(
          this.products,
          product,
          this.editing
        );
        this.showForm = false;
        this.unsaved.markAllSaved();
        this.toast.success('Producto guardado. Préstamos históricos no cambian.');
      },
      error: (error) => {
        this.formError = loanProductApiErrorMessage(
          error,
          'No pudimos guardar producto.'
        );
      }
    });
  }

  async deactivate(product: LoanProduct): Promise<void> {
    const confirmed = await this.confirmation.ask({
      title: 'Desactivar producto',
      message: `${product.name} dejará de aparecer en préstamos nuevos.`,
      detail: 'Préstamos existentes conservarán snapshot original.',
      confirmLabel: 'Desactivar',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.loansApi.deactivateLoanProduct(
      product.id,
      LOAN_PRODUCT_DEACTIVATION_REASON
    ).subscribe({
      next: () => {
        this.products = loanProductsAfterDeactivate(
          this.products,
          product.id
        );
        this.toast.success('Producto desactivado.');
      },
      error: (error) => this.toast.error(
        loanProductApiErrorMessage(
          error,
          'No pudimos desactivar producto.'
        )
      )
    });
  }

  frequencyLabel(value: string): string {
    return loanProductFrequencyLabel(value);
  }

  money(value: number): string {
    return formatMoney(value, this.session.session()?.organization.currency ?? 'DOP');
  }

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) this.close();
  }
}
