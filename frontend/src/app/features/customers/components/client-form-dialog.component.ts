import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { ValidationFocusDirective } from '../../../shared/ui/validation-focus.directive';
import { FormErrorSummaryComponent } from '../../../shared/ui/form-error-summary.component';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { CommonModule } from '@angular/common';
import {
  Component,
  DestroyRef,
  EventEmitter,
  Input,
  Output,
  ViewChild,
  inject,
  type AfterViewInit,
  type OnChanges,
  type SimpleChanges
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { debounceTime } from 'rxjs';
import { FormsModule, NgForm } from '@angular/forms';
import {
  LucideChevronDown as ChevronDown,
  LucideChevronUp as ChevronUp,
  LucideX as X
} from '@lucide/angular';
import {
  detailsToggleLabel,
  filledOptionalCount,
  shouldExpandDetails
} from '../domain/client-form-sections';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { InputFilterDirective } from '../../../shared/ui/input-filter.directive';
import { InputMaskDirective } from '../../../shared/ui/input-mask.directive';
import type { ClientForm } from '../domain/clients-page.types';
import type { Client } from '../models/customers.models';

@Component({
  selector: 'app-client-form-dialog',
  standalone: true,
  imports: [UnsavedChangesDirective, ValidationFocusDirective, FormErrorSummaryComponent, ApiErrorComponent, 
    CommonModule,
    FormsModule,
    IconComponent,
    InputFilterDirective,
    InputMaskDirective,
    AccessibleDialogDirective
  ],
  templateUrl: './client-form-dialog.component.html',
  styleUrl: './client-form-dialog.component.scss'
})
export class ClientFormDialogComponent implements AfterViewInit, OnChanges {
  @Input({ required: true }) model!: ClientForm;
  @Input({ required: true }) editingClient: Client | null = null;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Input({ required: true }) requireClientDocument = false;
  @Input({ required: true }) requireClientEmail = false;
  @Input({ required: true }) requireClientAddress = false;
  /**
   * Antigüedad del borrador recuperado. Vacío cuando se empieza de cero.
   * Se dice explícitamente: recuperar trabajo sin avisar desconcierta.
   */
  @Input() showPersonalFields = true;
  @Input() recoveredDraftAge = '';
  /** Aviso de identificación ya registrada. No bloquea el envío. */
  @Input() documentWarning = '';
  @Input() checkingDocument = false;

  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  @Output() readonly documentTypeChanged = new EventEmitter<void>();
  @Output() readonly draftChanged = new EventEmitter<void>();
  @Output() readonly draftDiscarded = new EventEmitter<void>();
  @Output() readonly documentBlurred = new EventEmitter<void>();

  readonly icons = { X, ChevronDown, ChevronUp };

  /**
   * Bloque de información adicional desplegado.
   *
   * Empieza plegado en un alta nueva y vacía; se abre solo al editar o al
   * recuperar un borrador que ya traía datos, porque esconder lo escrito
   * es la forma más rápida de perderlo sin querer.
   */
  detailsExpanded = false;

  private readonly destroyRef = inject(DestroyRef);
  @ViewChild('clientForm') private clientForm?: NgForm;

  /**
   * Avisa de cada cambio para que la pantalla guarde el borrador.
   *
   * Se escucha `valueChanges` del formulario y no `ngModelChange` en la
   * etiqueta `<form>`: eso último es una salida de la directiva `ngModel`,
   * no un evento del DOM, y puesta en el formulario no se emite nunca —el
   * autoguardado no llegaba a ejecutarse ni una vez.
   *
   * La espera agrupa las actualizaciones del borrador en memoria sin
   * retrasar de forma perceptible la red de seguridad.
   */
  ngAfterViewInit(): void {
    this.clientForm?.valueChanges
      ?.pipe(debounceTime(500), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.draftChanged.emit());
  }

  ngOnChanges(changes: SimpleChanges): void {
    const expand = shouldExpandDetails({
      model: this.model ?? {},
      editing: Boolean(this.editingClient),
      requirements: { requireClientAddress: this.requireClientAddress }
    });
    if (changes['model'] || changes['editingClient']) {
      // Formulario nuevo: se recalcula desde cero, incluido el plegado.
      this.detailsExpanded = expand;
      return;
    }
    // En cualquier otro cambio solo se abre, nunca se cierra: cerrar lo que
    // la persona acaba de abrir es desconcertante.
    if (expand) this.detailsExpanded = true;
  }

  get detailsToggleLabel(): string {
    return detailsToggleLabel({
      expanded: this.detailsExpanded,
      filledCount: filledOptionalCount(this.model ?? {}, {
        requireClientAddress: this.requireClientAddress
      })
    });
  }

  /**
   * Cambia entre persona y empresa en un alta nueva. El documento cambia de
   * tipo (cédula o RNC), así que se vacía para no arrastrar un número ajeno.
   */
  selectPartyType(partyType: ClientForm['partyType']): void {
    if (this.editingClient || this.model.partyType === partyType) return;
    this.model.partyType = partyType;
    this.model.documentType = partyType === 'COMPANY' ? 'RNC' : 'CEDULA';
    this.model.documentNumber = '';
    this.model.issuingCountry = '';
    this.documentTypeChanged.emit();
  }

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.closed.emit();
    }
  }
}
